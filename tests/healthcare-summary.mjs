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

  // Restore care-sharing consent for lifecycle tests (p1 withdrew in seed data).
  await api(patient, "PATCH", "/api/v1/privacy/consent", { type: "care_sharing", granted: true });

  // Seed a summary row directly for lifecycle tests.
  const now = new Date().toISOString();
  const content = { patient_overview: { identity: "Test Patient", record_id: "1", total_visits: 0 }, visit_timeline: [], medical_history: {}, medications: {}, investigations: {}, sources: [], missing_information: [], conflicting_information: [], disclaimer: "AI-generated content." };
  const db = new Database(DB_PATH);
  db.prepare(`INSERT INTO patient_summaries (patient_id, version, content_json, generated_at, generated_by, source_record_ids, source_document_ids, source_hash, status, stale, created_at) VALUES (?, 1, ?, ?, NULL, '[]', '[]', 'hash', 'unverified', 0, ?)`).run(patientId, JSON.stringify(content), now, now);
  db.close();

  const latest2 = await api(patient, "GET", `/api/v1/patients/${patientId}/summaries/latest`);
  check("seeded summary retrievable", latest2.status === 200, `status=${latest2.status}`);
  const summaryId = latest2.json.summary?.id;

  // admin verification must be rejected
  const adminVerify = await api(admin, "POST", `/api/v1/patients/${patientId}/summaries/${summaryId}/verify`);
  check("admin cannot verify summary", adminVerify.status === 403, `status=${adminVerify.status}`);

  // reviewer verification must be rejected
  const reviewerVerify = await api(reviewer, "POST", `/api/v1/patients/${patientId}/summaries/${summaryId}/verify`);
  check("reviewer cannot verify summary", reviewerVerify.status === 403, `status=${reviewerVerify.status}`);

  // patient verification must be rejected
  const patientVerify = await api(patient, "POST", `/api/v1/patients/${patientId}/summaries/${summaryId}/verify`);
  check("patient cannot verify summary", patientVerify.status === 403, `status=${patientVerify.status}`);

  // unassigned doctor verification must be rejected
  const unassignedVerify = await api(unassigned, "POST", `/api/v1/patients/${patientId}/summaries/${summaryId}/verify`);
  check("unassigned doctor cannot verify summary", unassignedVerify.status === 403, `status=${unassignedVerify.status}`);

  // treating doctor verification succeeds
  const doctorVerify = await api(dr1, "POST", `/api/v1/patients/${patientId}/summaries/${summaryId}/verify`);
  check("treating doctor can verify summary", doctorVerify.status === 200, `status=${doctorVerify.status}`);

  const latest3 = await api(patient, "GET", `/api/v1/patients/${patientId}/summaries/latest`);
  check("summary marked verified", latest3.json.summary?.status === "verified");

  // verify record stores doctor identity
  const dbv = new Database(DB_PATH);
  const vrow = dbv.query("SELECT verified_by FROM patient_summaries WHERE id = ?").get(summaryId);
  dbv.close();
  check("verification stores doctor identity", typeof vrow?.verified_by === "number" && vrow.verified_by > 0, `verified_by=${vrow?.verified_by}`);

  // stale via consent revocation
  const withdraw = await api(patient, "PATCH", "/api/v1/privacy/consent", { type: "care_sharing", granted: false });
  check("consent withdrawal ok", withdraw.status === 200, `status=${withdraw.status}`);
  const latest4 = await api(patient, "GET", `/api/v1/patients/${patientId}/summaries/latest`);
  check("summary marked stale after consent change", latest4.json.summary?.stale === true);

  // revoked consent prevents verification
  const verifyAfterRevoke = await api(dr1, "POST", `/api/v1/patients/${patientId}/summaries/${summaryId}/verify`);
  check("revoked consent prevents verification", verifyAfterRevoke.status === 403, `status=${verifyAfterRevoke.status}`);

  // restore consent
  await api(patient, "PATCH", "/api/v1/privacy/consent", { type: "care_sharing", granted: true });

  // PDF export as patient
  const pdfRes = await fetch(`http://127.0.0.1:${PORT}/api/v1/patients/${patientId}/summaries/${summaryId}/pdf`, { headers: { Cookie: patient.cookie } });
  check("patient pdf export ok", pdfRes.status === 200, `status=${pdfRes.status}`);

  // high-sensitivity doc not in summary data for patient
  const summaryData = await api(patient, "GET", `/api/v1/patients/${patientId}/summary`);
  const docs = summaryData.json.documents || [];
  check("patient summary data excludes high sensitivity", !docs.some((d) => String(d.sensitivity).toLowerCase() === "high"));

  // PDF source-reference formatting regression test.
  const contentWithSources = {
    patient_overview: { identity: "Test Patient", record_id: "1", total_visits: 0 },
    visit_timeline: [],
    medical_history: {},
    medications: {},
    investigations: {},
    sources: [
      { document_id: 1, document_name: "Lab report", page: 3, verification_status: "approved", evidence_type: "document", quotation: "HbA1c 7.2%" },
      { document_id: 2, document_name: "Consult note", page: null, verification_status: "pending", evidence_type: "document", quotation: "" },
    ],
    missing_information: [],
    conflicting_information: [],
    disclaimer: "AI-generated content.",
  };
  const db2 = new Database(DB_PATH);
  db2.prepare(`INSERT INTO patient_summaries (patient_id, version, content_json, generated_at, generated_by, source_record_ids, source_document_ids, source_hash, status, stale, created_at) VALUES (?, 2, ?, ?, NULL, '[]', '[]', 'hash2', 'unverified', 0, ?)`).run(patientId, JSON.stringify(contentWithSources), now, now);
  const pdfSummaryRow = db2.query("SELECT id FROM patient_summaries WHERE patient_id = ? ORDER BY version DESC LIMIT 1").get(patientId);
  db2.close();
  const pdfRes2 = await fetch(`http://127.0.0.1:${PORT}/api/v1/patients/${patientId}/summaries/${pdfSummaryRow.id}/pdf`, { headers: { Cookie: patient.cookie } });
  check("pdf export with sources ok", pdfRes2.status === 200, `status=${pdfRes2.status}`);
  const pdfBuf = await pdfRes2.arrayBuffer();
  const pdfText = new TextDecoder("latin1").decode(pdfBuf);
  check("pdf contains document name", pdfText.includes("Lab report"));
  check("pdf contains validated page number", pdfText.includes("Page: 3"));
  check("pdf does not fabricate page for missing", !pdfText.includes("Page: 3") || pdfText.includes("Page unavailable"));
  check("pdf contains unavailable for missing page", pdfText.includes("Page unavailable"));
  check("pdf status in own field", pdfText.includes("Status: approved") && pdfText.includes("Status: pending"));
  check("pdf no malformed p. status", !pdfText.includes("p. [approved]") && !pdfText.includes("p. [pending]"));

  // Version history regression tests.
  const vlist = await api(patient, "GET", `/api/v1/patients/${patientId}/summaries`);
  check("version list ok", vlist.status === 200, `status=${vlist.status}`);
  check("version list has multiple versions", (vlist.json.summaries || []).length >= 2);
  const versions = vlist.json.summaries || [];
  const oldVer = versions.find((v) => v.version === 1);
  check("old version retrievable", !!oldVer);
  // opening old version via list does not overwrite latest
  const latestAfter = await api(patient, "GET", `/api/v1/patients/${patientId}/summaries/latest`);
  check("latest unchanged after viewing old", latestAfter.json.summary?.version >= 2);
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
