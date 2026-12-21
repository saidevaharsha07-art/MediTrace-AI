/* Worker used by tests/audit-retention.mjs to log audit events from a second
 * process at the same time as the test process. */
const count = Number(process.argv[2] || 10);
const tag = process.argv[3] || "worker";
const { db, logAudit } = await import("../../db.js");
for (let i = 0; i < count; i++) {
  logAudit({ user: null, action: "concurrent_event", entity: "system", details: `${tag}-${i}`, ip: "worker" });
}
db.close();
