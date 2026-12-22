/* Healthcare Summary regression tests.
 * Runs against a development-mode server with seeded data.
 * Gemini is intentionally disabled for deterministic CI behavior.
 */
import { spawn } from "bun";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";

const ROOT = resolve(import.meta.dir, "..");
const PORT = 3199;
const TMP = mkdtempSync(join(tmpdir(), "meditrace-summary-test-"));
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
  MEDITRACE_DISABLE_DOTENV: "1",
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
  const reviewer = await login("reviewer@meditrace.in", "Reviewer@123");
  const patient = await login("patient@meditrace.in", "Patient@123");

  check("admin login ok", admin.status === 200);
  check("doctor login ok", dr1.status === 200);
  check("reviewer login ok", reviewer.status === 200);
  check("patient login ok", patient.status === 200);

  const dash = await api(patient, "GET", "/api/v1/dashboard");
  const patientId = dash.json.patient?.id || 1;

  // patient self access
  const patientLatest = await api(patient, "GET", `/api/v1/patients/${patientId}/summaries/latest`);
  check("patient no summary yet 404", patientLatest.status === 404);

  // reviewer denied
  const reviewerLatest = await api(reviewer, "GET", `/api/v1/patients/${patientId}/summaries/latest`);
  check("reviewer denied summary access", reviewerLatest.status === 403);

  // unassigned doctor denied (create)
  const unassignedResp = await api(admin, "POST", "/api/v1/users", {
    name: "Unassigned Doc", email: "unassigned2@meditrace.in", password: "Doctor@123",
    role: "doctor", specialization: "General Medicine", phone: "+91 98450 11111",
  });
  check("created unassigned doctor", unassignedResp.status === 201);
  const unassigned = await login("unassigned2@meditrace.in", "Doctor@123");
  const unassignedLatest = await api(unassigned, "GET", `/api/v1/patients/${patientId}/summaries/latest`);
  check("unassigned doctor denied summary access", unassignedLatest.status === 403);

  // Gemini disabled -> generation returns 502
  const gen = await api(patient, "POST", `/api/v1/patients/${patientId}/summaries/generate`, { force: true });
  check("generation fails gracefully without Gemini", gen.status === 502, `status=${gen.status}`);

  // PDF unauthorized
  const pdf = await fetch(`http://127.0.0.1:${PORT}/api/v1/patients/${patientId}/summaries/1/pdf`, { headers: { Cookie: reviewer.cookie } });
  check("reviewer pdf denied", pdf.status === 403 || pdf.status === 404, `status=${pdf.status}`);

  // admin can list summaries
  const list = await api(admin, "GET", `/api/v1/patients/${patientId}/summaries`);
  check("admin can list summaries", list.status === 200, `status=${list.status}`);

  // Seed a summary row directly for lifecycle tests.
  const now = new Date().toISOString();
  const content = { patient_overview: { identity: "Test Patient", record_id: "1", total_visits: 0 }, visit_timeline: [], medical_history: {}, medications: {}, investigations: {}, sources: [], missing_information: [], conflicting_information: [], disclaimer: "AI-generated content." };
  const db = new Database(DB_PATH);
  db.prepare(`INSERT INTO patient_summaries (patient_id, version, content_json, generated_at, generated_by, source_record_ids, source_document_ids, source_hash, status, stale, created_at) VALUES (?, 1, ?, ?, NULL, '[]', '[]', 'hash', 'unverified', 0, ?)`).run(patientId, JSON.stringify(content), now, now);
  db.close();

  const latest2 = await api(patient, "GET", `/api/v1/patients/${patientId}/summaries/latest`);
  check("seeded summary retrievable", latest2.status === 200, `status=${latest2.status}`);
  const summaryId = latest2.json.summary?.id;

  // clinician verification by admin
  const verify = await api(admin, "POST", `/api/v1/patients/${patientId}/summaries/${summaryId}/verify`);
  check("admin can verify summary", verify.status === 200, `status=${verify.status}`);

  const latest3 = await api(patient, "GET", `/api/v1/patients/${patientId}/summaries/latest`);
  check("summary marked verified", latest3.json.summary?.status === "verified");

  // stale via consent revocation
  const withdraw = await api(patient, "PATCH", "/api/v1/privacy/consent", { type: "care_sharing", granted: false });
  check("consent withdrawal ok", withdraw.status === 200, `status=${withdraw.status}`);
  const latest4 = await api(patient, "GET", `/api/v1/patients/${patientId}/summaries/latest`);
  check("summary marked stale after consent change", latest4.json.summary?.stale === true);

  // restore consent
  await api(patient, "PATCH", "/api/v1/privacy/consent", { type: "care_sharing", granted: true });

  // PDF export as patient
  const pdfRes = await fetch(`http://127.0.0.1:${PORT}/api/v1/patients/${patientId}/summaries/${summaryId}/pdf`, { headers: { Cookie: patient.cookie } });
  check("patient pdf export ok", pdfRes.status === 200, `status=${pdfRes.status}`);

  // high-sensitivity doc not in summary data for patient
  const summaryData = await api(patient, "GET", `/api/v1/patients/${patientId}/summary`);
  const docs = summaryData.json.documents || [];
  check("patient summary data excludes high sensitivity", !docs.some((d) => String(d.sensitivity).toLowerCase() === "high"));
} catch (e) {
  fail++; failures.push(String(e));
  console.log("ERROR:", e);
} finally {
  proc.kill();
  await Bun.sleep(300);
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  if (fail) {
    console.log("FAILURES:");
    for (const f of failures) console.log(" - " + f);
    process.exit(1);
  }
}
