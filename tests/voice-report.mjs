import { spawn } from "bun";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";

const ROOT = resolve(import.meta.dir, "..");
const PORT = 3197;
const TMP = mkdtempSync(join(tmpdir(), "meditrace-voicereport-test-"));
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
  GEMINI_API_KEY: "",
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
  check("logins ok", admin.status === 200 && dr1.status === 200 && reviewer.status === 200 && patient.status === 200);

  const dash = await api(patient, "GET", "/api/v1/dashboard");
  const patientId = dash.json.patient?.id || 1;

  // restore consent (p1 withdrew in seed)
  await api(patient, "PATCH", "/api/v1/privacy/consent", { type: "care_sharing", granted: true });

  // patient submits report
  const submit = await api(patient, "POST", "/api/v1/voice/report", {
    language: "en",
    transcript: "I have headache for 2 days.",
    edited_transcript: "I have headache for 2 days.",
    ai_status: "not_requested",
  });
  check("patient report submitted", submit.status === 201 || submit.status === 200, `status=${submit.status}`);
  const reportId = submit.json.id;

  // retrieve own reports
  const list = await api(patient, "GET", `/api/v1/patients/${patientId}/voice-reports`);
  check("patient retrieves own reports", list.status === 200 && (list.json.reports || []).length >= 1);

  // persistence check: report present with patient-reported label/provenance
  const row = (list.json.reports || []).find((r) => r.id === reportId);
  check("report persisted", !!row);
  check("report mode patient_report", row?.mode === "patient_report");
  check("report role patient", row?.role === "patient");
  check("report review pending", row?.review_status === "pending");

  // patient cannot access another patient's reports (use patientId+1)
  const other = await api(patient, "GET", `/api/v1/patients/${patientId + 1}/voice-reports`);
  check("patient blocked from other patient reports", other.status === 403, `status=${other.status}`);

  // reviewer denied
  const revList = await api(reviewer, "GET", `/api/v1/patients/${patientId}/voice-reports`);
  check("reviewer denied voice reports", revList.status === 403, `status=${revList.status}`);

  // admin can list (operational)
  const adminList = await api(admin, "GET", `/api/v1/patients/${patientId}/voice-reports`);
  check("admin can list voice reports", adminList.status === 200, `status=${adminList.status}`);

  // doctor assigned + consent can access
  const drList = await api(dr1, "GET", `/api/v1/patients/${patientId}/voice-reports`);
  check("assigned doctor can access reports", drList.status === 200, `status=${drList.status}`);

  // doctor can review
  const review = await api(dr1, "POST", `/api/v1/patients/${patientId}/voice-reports/${reportId}/review`, { review_notes: "Reviewed." });
  check("doctor can review report", review.status === 200, `status=${review.status}`);

  // original content preserved after review
  const list2 = await api(patient, "GET", `/api/v1/patients/${patientId}/voice-reports`);
  const row2 = (list2.json.reports || []).find((r) => r.id === reportId);
  check("original transcript preserved", row2?.transcript === "I have headache for 2 days.");
  check("review notes stored", row2?.review_notes === "Reviewed.");

  // consent revocation blocks doctor access
  await api(patient, "PATCH", "/api/v1/privacy/consent", { type: "care_sharing", granted: false });
  const drList2 = await api(dr1, "GET", `/api/v1/patients/${patientId}/voice-reports`);
  check("consent revocation blocks doctor", drList2.status === 403, `status=${drList2.status}`);

  // unassigned doctor rejected
  const unassignedResp = await api(admin, "POST", "/api/v1/users", { name: "Unassigned Doc2", email: "unassigned3@meditrace.in", password: "Doctor@123", role: "doctor", specialization: "General Medicine", phone: "+91 98450 11111" });
  if (unassignedResp.status === 201) {
    const unassigned = await login("unassigned3@meditrace.in", "Doctor@123");
    const ul = await api(unassigned, "GET", `/api/v1/patients/${patientId}/voice-reports`);
    check("unassigned doctor denied", ul.status === 403, `status=${ul.status}`);
  }

  // DB persistence check
  const db = new Database(DB_PATH);
  const cnt = db.query("SELECT COUNT(*) AS c FROM voice_notes WHERE mode='patient_report'").get().c;
  db.close();
  check("report in database", cnt >= 1);
} catch (e) {
  fail++; failures.push(String(e));
  console.log("ERROR:", e);
} finally {
  try { proc.kill(); } catch {}
}

console.log("");
console.log(`RESULT: ${pass} passed, ${fail} failed`);
if (failures.length) { console.log("FAILURES:"); failures.forEach((f) => console.log(" - " + f)); }
process.exit(fail ? 1 : 0);