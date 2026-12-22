/* Sensitivity enforcement regression tests.
 * Runs against a development-mode server with the seeded showcase data.
 * Run: bun tests/sensitivity.mjs
 */
import { spawn } from "bun";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const PORT = 3195;
const TMP = mkdtempSync(join(tmpdir(), "meditrace-sens-test-"));
const DB_PATH = join(TMP, "meditrace.db");

let pass = 0, fail = 0, failures = [];
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("  ok  " + name); }
  else { fail++; failures.push(name + (extra ? ` :: ${extra}` : "")); console.log("  FAIL " + name + (extra ? ` :: ${extra}` : "")); }
}

const baseEnv = {
  NODE_ENV: "development",
  PORT: String(PORT),
  HOST: "127.0.0.1",
  DATABASE_PATH: DB_PATH,
  DOCUMENT_ENCRYPTION_KEY: "a1".repeat(32),
  SEED_DEMO: "1",
  AUTH_RATE_MAX: "500",
  RATE_LIMIT_MAX: "5000",
};

const proc = spawn([process.execPath, "server.js"], { cwd: ROOT, env: { ...process.env, ...baseEnv }, stdout: "pipe", stderr: "pipe" });
let log = "";
(async () => { for await (const c of proc.stdout) log += new TextDecoder().decode(c); })();
(async () => { for await (const c of proc.stderr) log += new TextDecoder().decode(c); })();

async function wait() {
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/healthz`); if (r.ok) return true; } catch {}
    await Bun.sleep(100);
  }
  throw new Error("server not ready\n" + log.slice(-2000));
}

async function getCsrf() {
  const r = await fetch(`http://127.0.0.1:${PORT}/api/v1/auth/me`);
  const cookie = r.headers.get("set-cookie") || "";
  const m = cookie.match(/mt_csrf=([^;]+)/);
  return { cookie, token: m ? m[1] : "" };
}

async function login(email, password) {
  const csrf = await getCsrf();
  const r = await fetch(`http://127.0.0.1:${PORT}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf.token, "Cookie": csrf.cookie },
    body: JSON.stringify({ email, password }),
  });
  const setCookie = r.headers.get("set-cookie") || "";
  const cookie = setCookie ? (setCookie + "; " + csrf.cookie) : csrf.cookie;
  return { status: r.status, cookie, token: csrf.token, body: await r.json().catch(() => ({})) };
}

async function api(sess, method, path, body) {
  const opts = { method, headers: { "Cookie": sess.cookie, "X-CSRF-Token": sess.token } };
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, opts);
  const json = await r.json().catch(() => ({}));
  return { status: r.status, json };
}

try {
  await wait();

  const admin = await login("admin@meditrace.in", "Admin@123");
  const dr1 = await login("dr.mehta@meditrace.in", "Doctor@123");
  const dr2 = await login("dr.rao@meditrace.in", "Doctor@123");
  const reviewer = await login("reviewer@meditrace.in", "Reviewer@123");
  const patient = await login("patient@meditrace.in", "Patient@123");

  check("admin login ok", admin.status === 200);
  check("doctor1 login ok", dr1.status === 200);
  check("doctor2 login ok", dr2.status === 200);
  check("reviewer login ok", reviewer.status === 200);
  check("patient login ok", patient.status === 200);

  const created = await api(admin, "POST", "/api/v1/users", {
    name: "Unassigned Doctor",
    email: "unassigned@meditrace.in",
    password: "Doctor@123",
    role: "doctor",
    specialization: "General Medicine",
    phone: "+91 98450 77777",
  });
  check("admin created unassigned doctor", created.status === 201, `status=${created.status}`);
  const unassigned = await login("unassigned@meditrace.in", "Doctor@123");
  check("unassigned doctor login ok", unassigned.status === 200);

  const revList = await api(reviewer, "GET", "/api/v1/documents");
  const revHas23 = Array.isArray(revList.json.documents) && revList.json.documents.some(d => d.id === 23);
  check("reviewer list excludes restricted doc 23", !revHas23);

  const revDl = await api(reviewer, "GET", "/api/v1/documents/23/download?inline=1");
  check("reviewer download restricted doc 23 denied", revDl.status === 403);

  const dr1List = await api(dr1, "GET", "/api/v1/documents");
  const dr1Has23 = Array.isArray(dr1List.json.documents) && dr1List.json.documents.some(d => d.id === 23);
  check("assigned doctor1 list includes restricted doc 23", dr1Has23);
  const dr1Dl = await api(dr1, "GET", "/api/v1/documents/23/download?inline=1");
  check("assigned doctor1 download restricted doc 23 allowed", dr1Dl.status === 200);

  const dr2List = await api(dr2, "GET", "/api/v1/documents");
  const dr2Has23 = Array.isArray(dr2List.json.documents) && dr2List.json.documents.some(d => d.id === 23);
  check("assigned doctor2 list includes restricted doc 23", dr2Has23);
  const dr2Dl = await api(dr2, "GET", "/api/v1/documents/23/download?inline=1");
  check("assigned doctor2 download restricted doc 23 allowed", dr2Dl.status === 200);

  const unList = await api(unassigned, "GET", "/api/v1/documents");
  const unHas23 = Array.isArray(unList.json.documents) && unList.json.documents.some(d => d.id === 23);
  check("unassigned doctor list excludes restricted doc 23", !unHas23);
  const unDl = await api(unassigned, "GET", "/api/v1/documents/23/download?inline=1");
  check("unassigned doctor download restricted doc 23 denied", unDl.status === 403);

  const patDl = await api(patient, "GET", "/api/v1/documents/23/download?inline=1");
  check("patient download restricted doc 23 denied", patDl.status === 403);

  const revReview = await api(reviewer, "POST", "/api/v1/documents/23/review", { decision: "approved", notes: "ok" });
  check("reviewer review restricted doc 23 denied", revReview.status === 403);

  const tdb = new Database(DB_PATH);
  tdb.prepare("UPDATE consents SET granted = 0 WHERE patient_id = 5 AND consent_type = 'care_sharing'").run();
  const afterRevoke = await api(dr1, "GET", "/api/v1/documents/23/download?inline=1");
  check("doctor download restricted doc 23 denied after consent revocation", afterRevoke.status === 403);
  tdb.prepare("UPDATE consents SET granted = 1 WHERE patient_id = 5 AND consent_type = 'care_sharing'").run();
  tdb.close();

  const auditDb = new Database(DB_PATH);
  const auditRows = auditDb.query("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'document_access_denied'").get();
  auditDb.close();
  check("audit log records denied access events", auditRows.c > 0);

  const adminList = await api(admin, "GET", "/api/v1/documents");
  const adminHas23 = Array.isArray(adminList.json.documents) && adminList.json.documents.some(d => d.id === 23);
  check("admin list includes restricted doc 23 metadata", adminHas23);
  const adminDl = await api(admin, "GET", "/api/v1/documents/23/download?inline=1");
  check("admin download restricted doc 23 denied (existing control)", adminDl.status === 403);

} catch (err) {
  fail++;
  failures.push(String(err));
  console.log("  ERROR", err);
} finally {
  proc.kill();
  await proc.exited;
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (failures.length) {
  for (const f of failures) console.log("  - " + f);
}
process.exit(fail ? 1 : 0);
