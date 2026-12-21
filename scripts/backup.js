/* MediTrace backup: consistent SQLite snapshot + SHA-256 checksum + manifest.
 * Usage: bun scripts/backup.js
 * Environment: DATABASE_PATH, BACKUP_DIR, BACKUP_KEEP
 */
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const dbPath = resolve(process.env.DATABASE_PATH || join(root, "data", "meditrace.db"));
const backupDir = resolve(process.env.BACKUP_DIR || join(root, "backups"));
const keep = Math.max(1, Number(process.env.BACKUP_KEEP || 14));

function die(msg) {
  console.error("Backup failed: " + msg);
  process.exit(1);
}

if (!existsSync(dbPath)) die(`database not found at ${dbPath}`);

try {
  mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = join(backupDir, `meditrace-${stamp}.db`);

  // VACUUM INTO writes a consistent snapshot, including data in the WAL.
  const src = new Database(dbPath);
  src.exec("PRAGMA busy_timeout = 5000;");
  src.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  src.close();

  // Verify the snapshot before reporting success.
  const checkDb = new Database(target, { readonly: true });
  const integrity = checkDb.query("PRAGMA integrity_check").get();
  const integrityValue = integrity ? Object.values(integrity)[0] : "unknown";
  if (String(integrityValue).toLowerCase() !== "ok") {
    checkDb.close();
    die(`integrity check on new backup failed: ${integrityValue}`);
  }
  const tables = new Set(checkDb.query("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  for (const required of ["users", "patients", "records", "documents", "audit_logs", "schema_migrations"]) {
    if (!tables.has(required)) {
      checkDb.close();
      die(`backup is missing required table: ${required}`);
    }
  }
  const stats = {
    users: checkDb.query("SELECT COUNT(*) AS c FROM users").get().c,
    patients: checkDb.query("SELECT COUNT(*) AS c FROM patients").get().c,
    documents: checkDb.query("SELECT COUNT(*) AS c FROM documents").get().c,
    auditLogs: checkDb.query("SELECT COUNT(*) AS c FROM audit_logs").get().c,
    migrations: checkDb.query("SELECT COUNT(*) AS c FROM schema_migrations").get().c,
  };
  checkDb.close();

  const data = readFileSync(target);
  const digest = createHash("sha256").update(data).digest("hex");
  writeFileSync(target + ".sha256", `${digest}  ${basename(target)}\n`);
  const manifest = {
    createdAt: new Date().toISOString(),
    file: basename(target),
    bytes: data.length,
    sha256: digest,
    sourceDatabase: dbPath,
    counts: stats,
    note: "Documents are copied as stored. If DOCUMENT_ENCRYPTION_KEY is used, store the key separately; it is not in this backup.",
  };
  writeFileSync(target + ".json", JSON.stringify(manifest, null, 2) + "\n");

  // Rotate old backups, keeping the newest BACKUP_KEEP snapshots.
  const backups = readdirSync(backupDir)
    .filter((f) => /^meditrace-.*\.db$/.test(f))
    .sort();
  const remove = backups.slice(0, Math.max(0, backups.length - keep));
  for (const old of remove) {
    for (const suffix of ["", ".sha256", ".json"]) {
      const p = join(backupDir, old + suffix);
      if (existsSync(p)) unlinkSync(p);
    }
  }

  // Record the backup in the live audit log (best effort, hash-chained).
  try {
    const { logAudit, db: liveDb } = await import("../db.js");
    logAudit({
      user: null,
      action: "backup_created",
      entity: "system",
      details: `Backup created: ${basename(target)} (${data.length} bytes, sha256 ${digest.slice(0, 12)}…).`,
      ip: "backup-script",
    });
    liveDb.exec("PRAGMA wal_checkpoint(PASSIVE);");
    liveDb.close();
  } catch (err) {
    console.error("Warning: backup created, but audit logging failed: " + err.message);
  }

  console.log(JSON.stringify({ ok: true, backup: target, sha256: digest, bytes: data.length, counts: stats, rotated: remove.length }));
} catch (err) {
  die(err?.message || String(err));
}
