/* Unit-level test for the audit hash chain and prefix retention purge.
 * Uses its own temporary database. Run: bun tests/audit-retention.mjs
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TMP = mkdtempSync(join(tmpdir(), "meditrace-audit-"));
process.env.DATABASE_PATH = join(TMP, "audit.db");
delete process.env.NODE_ENV;

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("  ok  " + name); }
  else { fail++; failures.push(name + (extra ? ` :: ${extra}` : "")); console.log("  FAIL " + name + (extra ? ` :: ${extra}` : "")); }
}

async function runWorker(tag, count) {
  const script = join(import.meta.dir, "helpers", "audit-worker.mjs");
  const proc = Bun.spawn([process.execPath, script, String(count), tag], {
    env: { ...process.env, DATABASE_PATH: process.env.DATABASE_PATH },
    stdout: "pipe",
    stderr: "pipe",
  });
  const code = await proc.exited;
  return code;
}

try {
  const mod = await import("../db.js");
  const { db, seedIfEmpty, logAudit, verifyAuditChain, purgeAuditPrefix, setSetting, getSetting } = mod;

  await seedIfEmpty();
  check("seeded audit rows form a valid hash chain", verifyAuditChain().ok === true && verifyAuditChain().checked >= 4);

  logAudit({ user: null, action: "test_event", entity: "system", details: "alpha", ip: "test" });
  logAudit({ user: null, action: "test_event", entity: "system", details: "beta", ip: "test" });
  check("new audit rows keep the chain valid", verifyAuditChain().ok === true);

  // Purge everything older than a future cutoff (whole table is a contiguous prefix).
  const future = new Date(Date.now() + 60000).toISOString();
  const before = db.query("SELECT COUNT(*) AS c FROM audit_logs").get().c;
  const purged = purgeAuditPrefix(future);
  check("prefix purge removed all old rows", purged.deleted === before && db.query("SELECT COUNT(*) AS c FROM audit_logs").get().c === 0);
  check("purge stored the new anchor hash", getSetting("audit_anchor_hash", "") === purged.anchor && purged.anchor.length === 64);

  logAudit({ user: null, action: "test_event", entity: "system", details: "after purge", ip: "test" });
  check("chain verifies again after purge and new event", verifyAuditChain().ok === true);

  // Two processes logging at the same time must not fork the chain.
  const [w1, w2] = await Promise.all([runWorker("w1", 25), runWorker("w2", 25)]);
  const concurrentCount = db.query("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'concurrent_event'").get().c;
  const afterConcurrent = verifyAuditChain();
  check("two processes writing audit rows keep one valid chain", w1 === 0 && w2 === 0 && concurrentCount === 50 && afterConcurrent.ok === true, `w1=${w1} w2=${w2} count=${concurrentCount} verify=${JSON.stringify(afterConcurrent)}`);

  // Tamper detection: changing a stored field must break verification.
  const row = db.query("SELECT id, details FROM audit_logs ORDER BY id DESC LIMIT 1").get();
  db.prepare("UPDATE audit_logs SET details = ? WHERE id = ?").run("tampered", row.id);
  const tampered = verifyAuditChain();
  check("tampered audit row is detected", tampered.ok === false && tampered.failedAtId === row.id);

  // A wrong anchor must also be detected.
  setSetting("audit_anchor_hash", "0".repeat(64));
  db.prepare("UPDATE audit_logs SET details = ? WHERE id = ?").run(row.details, row.id);
  check("wrong anchor breaks verification", verifyAuditChain().ok === false);

  // Restore the correct anchor; the chain should verify again.
  setSetting("audit_anchor_hash", purged.anchor);
  check("chain verifies again when the anchor is restored", verifyAuditChain().ok === true);

  // Removing the newest row must be detected by the stored chain head.
  db.prepare("DELETE FROM audit_logs WHERE id = ?").run(row.id);
  const tailCut = verifyAuditChain();
  check("deleting the newest audit row is detected", tailCut.ok === false && /head/i.test(tailCut.message || ""), JSON.stringify(tailCut));

  db.close();
} catch (err) {
  fail++;
  failures.push("Unhandled error: " + (err?.stack || err));
  console.log(err?.stack || err);
} finally {
  try { rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) {
  console.log("FAILURES:\n" + failures.join("\n"));
  process.exit(1);
}
