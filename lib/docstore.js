/* Medical-document encryption at rest and integrity checks.
 *
 * Active key:    DOCUMENT_ENCRYPTION_KEY           (64 hex chars = 32 bytes)
 * Old key(s):    DOCUMENT_ENCRYPTION_KEY_PREVIOUS  (optional, comma-separated)
 *
 * New documents are encrypted with AES-256-GCM and stored as:
 *   "MTE2" | key id (8 hex chars) | iv (12) | tag (16) | ciphertext
 * Old blobs ("MTE1" | iv | tag | ciphertext) and plaintext rows (flag 0)
 * stay readable. The key id is derived from the key with SHA-256 and is not
 * secret. Keeping the previous key configured lets old documents be read
 * while it is rotated with scripts/rotate-key.js.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

function parseKey(raw, name) {
  const value = String(raw || "").trim();
  if (!value) return null;
  if (!/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(`${name} must be exactly 64 hex characters (32 bytes).`);
  }
  return Buffer.from(value, "hex");
}

const key = parseKey(process.env.DOCUMENT_ENCRYPTION_KEY, "DOCUMENT_ENCRYPTION_KEY");
const previousKeys = String(process.env.DOCUMENT_ENCRYPTION_KEY_PREVIOUS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .map((s) => parseKey(s, "DOCUMENT_ENCRYPTION_KEY_PREVIOUS"));

const MAGIC_V1 = Buffer.from("MTE1");
const MAGIC_V2 = Buffer.from("MTE2");
const KEY_ID_LEN = 8;
const IV_LEN = 12;
const TAG_LEN = 16;

const idOf = (k) => createHash("sha256").update(k).digest("hex").slice(0, KEY_ID_LEN);

export const encryptionEnabled = () => !!key;
export const hasPreviousKey = () => previousKeys.length > 0;
export const activeKeyId = () => (key ? idOf(key) : null);

export function checksum(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

export function encryptBuffer(buf) {
  if (!key) return { buf, encrypted: 0 };
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(buf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    buf: Buffer.concat([MAGIC_V2, Buffer.from(idOf(key), "latin1"), iv, tag, ciphertext]),
    encrypted: 1,
  };
}

function openGcm(k, iv, tag, ciphertext) {
  const decipher = createDecipheriv("aes-256-gcm", k, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function decryptBuffer(stored, encryptedFlag) {
  const buf = Buffer.from(stored);
  if (!encryptedFlag) return buf;
  if (!key && previousKeys.length === 0) {
    throw new Error("Document is encrypted but DOCUMENT_ENCRYPTION_KEY is not configured.");
  }

  // Current format, with a key id that selects the right key from the ring.
  if (buf.length >= MAGIC_V2.length + KEY_ID_LEN + IV_LEN + TAG_LEN && buf.subarray(0, 4).equals(MAGIC_V2)) {
    const kid = buf.subarray(4, 4 + KEY_ID_LEN).toString("latin1");
    const candidates = [key, ...previousKeys].filter(Boolean);
    const match = candidates.find((k) => idOf(k) === kid);
    if (!match) throw new Error("Encrypted document needs a key that is not configured (old key missing).");
    const iv = buf.subarray(4 + KEY_ID_LEN, 4 + KEY_ID_LEN + IV_LEN);
    const tag = buf.subarray(4 + KEY_ID_LEN + IV_LEN, 4 + KEY_ID_LEN + IV_LEN + TAG_LEN);
    const ciphertext = buf.subarray(4 + KEY_ID_LEN + IV_LEN + TAG_LEN);
    return openGcm(match, iv, tag, ciphertext);
  }

  // First format, without a key id: try the active key, then old keys.
  if (buf.length >= MAGIC_V1.length + IV_LEN + TAG_LEN && buf.subarray(0, 4).equals(MAGIC_V1)) {
    const iv = buf.subarray(4, 4 + IV_LEN);
    const tag = buf.subarray(4 + IV_LEN, 4 + IV_LEN + TAG_LEN);
    const ciphertext = buf.subarray(4 + IV_LEN + TAG_LEN);
    const candidates = [key, ...previousKeys].filter(Boolean);
    let lastErr = null;
    for (const k of candidates) {
      try {
        return openGcm(k, iv, tag, ciphertext);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error("Encrypted document could not be opened with the configured key.");
  }

  throw new Error("Encrypted document has an invalid format.");
}

/** Which key (or format) protects a stored row. Used by the rotation script. */
export function storedKeyInfo(stored, encryptedFlag) {
  const buf = Buffer.from(stored);
  if (!encryptedFlag) return { format: "plaintext", keyId: null };
  if (buf.length >= MAGIC_V2.length + KEY_ID_LEN && buf.subarray(0, 4).equals(MAGIC_V2)) {
    return { format: "MTE2", keyId: buf.subarray(4, 4 + KEY_ID_LEN).toString("latin1") };
  }
  if (buf.length >= MAGIC_V1.length && buf.subarray(0, 4).equals(MAGIC_V1)) {
    return { format: "MTE1", keyId: null };
  }
  return { format: "invalid", keyId: null };
}
