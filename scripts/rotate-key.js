/* MediTrace document key rotation / legacy encryption backfill.
 *
 * Stop the MediTrace server before running this script.
 *
 * Environment:
 *   DATABASE_PATH                     SQLite database file
 *   DOCUMENT_ENCRYPTION_KEY           NEW active key (64 hex chars)
 *   DOCUMENT_ENCRYPTION_KEY_PREVIOUS  OLD key(s), comma-separated (64 hex chars each)
 *
 * Usage: bun scripts/rotate-key.js [--dry-run]
 *
 * The script re-encrypts every document that is not protected by the active
 * key (old key id, old MTE1 format, or still plaintext). It checks the
 * plaintext SHA-256 before and after each re-encryption and aborts on any
 * mismatch. A backup should be taken first and DOCUMENT_ENCRYPTION_KEY_PREVIOUS
 * kept until the run succeeds and the documents are spot-checked.
 */
import { Database } from "bun:sqlite";
import { join, resolve } from "node:path";
import { activeKeyId, checksum, decryptBuffer, encryptBuffer, encryptionEnabled, storedKeyInfo } from "../lib/docstore.js";

const root = resolve(import.meta.dir, "..");
const dbPath = resolve(process.env.DATABASE_PATH || join(root, "data", "meditrace.db"));
const dryRun = process.argv.includes("--dry-run");

function die(msg) {
  console.error("Key rotation failed: " + msg);
  process.exit(1);
}

if (!encryptionEnabled()) die("DOCUMENT_ENCRYPTION_KEY (the new active key) is required.");
const targetKeyId = activeKeyId();

let db;
try {
  db = new Database(dbPath);
  db.exec("PRAGMA busy_timeout = 5000;");
  const rows = db.query("SELECT id, title, content, encrypted, sha256, size FROM documents ORDER BY id ASC").all();
  let rotated = 0;
  let alreadyCurrent = 0;
  const plan = [];
  for (const row of rows) {
    const info = storedKeyInfo(row.content, row.encrypted);
    const current = info.format === "MTE2" && info.keyId === targetKeyId;
    if (current) {
      alreadyCurrent++;
      continue;
    }
    plan.push(row);
  }

  const update = db.prepare("UPDATE documents SET content = ?, encrypted = 1, sha256 = ?, size = ? WHERE id = ?");
  for (const row of plan) {
    let plain;
    try {
      plain = decryptBuffer(row.content, row.encrypted);
    } catch (err) {
      die(`document #${row.id} cannot be opened with the configured keys: ${err.message}. Nothing further was changed.`);
    }
    const digest = checksum(plain);
    if (row.sha256 && row.sha256 !== digest) {
      die(`document #${row.id} failed its stored SHA-256 check before re-encryption. Nothing was changed for this row.`);
    }
    if (dryRun) {
      rotated++;
      continue;
    }
    const enc = encryptBuffer(plain);
    // Read the new blob back before saving it.
    const check = decryptBuffer(enc.buf, enc.encrypted);
    if (checksum(check) !== digest) die(`document #${row.id} failed verification after re-encryption.`);
    const tx = db.transaction(() => {
      update.run(enc.buf, digest, plain.length, row.id);
    });
    tx.immediate();
    rotated++;
  }

  db.exec("PRAGMA wal_checkpoint(PASSIVE);");
  db.close();
  db = null;

  if (rotated > 0 && !dryRun) {
    try {
      const { logAudit, db: liveDb } = await import("../db.js");
      logAudit({
        user: null,
        action: "documents_reencrypted",
        entity: "system",
        details: `Re-encrypted ${rotated} document(s) with the active document key.`,
        ip: "rotate-key-script",
      });
      liveDb.exec("PRAGMA wal_checkpoint(PASSIVE);");
      liveDb.close();
    } catch (err) {
      console.error("Warning: documents were re-encrypted, but audit logging failed: " + err.message);
    }
  }

  console.log(JSON.stringify({ ok: true, dryRun, total: rows.length, rotated, alreadyCurrent }));
} catch (err) {
  try {
    db?.close();
  } catch {
    /* ignore */
  }
  die(err?.message || String(err));
}
