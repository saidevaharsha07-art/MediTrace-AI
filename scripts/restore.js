/* MediTrace restore: verify a backup file and copy it into place.
 * Usage:
 *   bun scripts/restore.js <backup.db> [--to <database-path>] [--force]
 * Stop the MediTrace server before restoring in production.
 */
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);
const backupArg = args.find((a) => !a.startsWith("--"));
const toIdx = args.indexOf("--to");
const toArg = toIdx !== -1 ? args[toIdx + 1] : null;
const force = args.includes("--force");

function die(msg) {
  console.error("Restore failed: " + msg);
  process.exit(1);
}

if (!backupArg) die("usage: bun scripts/restore.js <backup.db> [--to <database-path>] [--force]");
const backupPath = resolve(backupArg);
const targetPath = resolve(toArg || process.env.DATABASE_PATH || join(root, "data", "meditrace.db"));

if (!existsSync(backupPath)) die(`backup file not found: ${backupPath}`);
if (existsSync(targetPath) && !force) die(`target database already exists: ${targetPath}. Re-run with --force to replace it.`);

// Verify checksum when a .sha256 file exists next to the backup.
const shaFile = backupPath + ".sha256";
if (existsSync(shaFile)) {
  const expected = readFileSync(shaFile, "utf8").trim().split(/\s+/)[0];
  const actual = createHash("sha256").update(readFileSync(backupPath)).digest("hex");
  if (expected !== actual) die("checksum mismatch: the backup file is damaged or was changed.");
}

// Verify database integrity and required tables before copying.
let stats;
try {
  const checkDb = new Database(backupPath, { readonly: true });
  const integrity = checkDb.query("PRAGMA integrity_check").get();
  const value = integrity ? Object.values(integrity)[0] : "unknown";
  if (String(value).toLowerCase() !== "ok") {
    checkDb.close();
    die(`integrity check failed: ${value}`);
  }
  const tables = new Set(checkDb.query("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  for (const required of ["users", "patients", "records", "documents", "audit_logs", "schema_migrations"]) {
    if (!tables.has(required)) {
      checkDb.close();
      die(`backup is missing required table: ${required}`);
    }
  }
  stats = {
    users: checkDb.query("SELECT COUNT(*) AS c FROM users").get().c,
    patients: checkDb.query("SELECT COUNT(*) AS c FROM patients").get().c,
    records: checkDb.query("SELECT COUNT(*) AS c FROM records").get().c,
    documents: checkDb.query("SELECT COUNT(*) AS c FROM documents").get().c,
    auditLogs: checkDb.query("SELECT COUNT(*) AS c FROM audit_logs").get().c,
  };
  checkDb.close();
} catch (err) {
  die("could not open backup database: " + (err?.message || err));
}

// Remove stale WAL/SHM files of the old database, then swap in the backup atomically.
for (const suffix of ["-wal", "-shm"]) {
  const side = targetPath + suffix;
  if (existsSync(side)) {
    try {
      unlinkSync(side);
    } catch {
      /* ignore */
    }
  }
}
const tmp = targetPath + ".restoring";
copyFileSync(backupPath, tmp);
renameSync(tmp, targetPath);

console.log(
  JSON.stringify({
    ok: true,
    restoredTo: targetPath,
    from: backupPath,
    counts: stats,
    nextSteps: [
      "Start the server: npm start (migrations run automatically).",
      "Sign in and check the audit log.",
      "Keep DOCUMENT_ENCRYPTION_KEY unchanged, otherwise encrypted documents cannot be opened.",
    ],
  })
);
