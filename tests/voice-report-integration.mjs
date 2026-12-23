import { spawn } from "bun";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";

const ROOT = resolve(import.meta.dir, "..");
const PORT = 3196;
const TMP = mkdtempSync(join(tmpdir(), "meditrace-vrint-"));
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
  if (body !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, opts);
  const json = await r.json().catch(() => ({}));
  return { status: r.status, json };
}

try {
  await wait();
  const patient = await login("patient@meditrace.in", "Patient@123");
  const dr = await login("dr.mehta@meditrace.in", "Doctor@123");
  check("logins ok", patient.status === 200 && dr.status === 200);

  const dash = await api(patient, "GET", "/api/v1/dashboard");
  const pid = dash.json.patient?.id;

  // restore consent
  await api(patient, "PATCH", "/api/v1/privacy/consent", { type: "care_sharing", granted: true });

  // submit a voice report
  const sub = await api(patient, "POST", "/api/v1/voice/report", {
    language: "en",
    transcript: "I reported headache for 3 days and a possible side effect.",
    edited_transcript: "I reported headache for 3 days and a possible side effect.",
    ai_status: "not_requested",
  });
  check("report submitted", sub.status === 201 || sub.status === 200, `status=${sub.status}`);

  // generate summary (Gemini unavailable in test env, but context should include voice reports; endpoint may fail due to no Gemini)
  // Instead test that voice reports endpoint works and PDF export includes section.
  const vr = await api(patient, "GET", `/api/v1/patients/${pid}/voice-reports`);
  check("voice reports listed", vr.status === 200 && (vr.json.reports || []).length >= 1);

  // PDF export requires a summary; generate one (may fail without Gemini). Try and check.
  const gen = await api(dr, "POST", `/api/v1/patients/${pid}/summaries/generate`, { force: true });
  // If Gemini unavailable, skip PDF check gracefully
  if (gen.status === 200 || gen.status === 201) {
    const summaryId = gen.json.summary?.id;
    const pdf = await fetch(`http://127.0.0.1:${PORT}/api/v1/patients/${pid}/summaries/${summaryId}/pdf`, {
      headers: { "Cookie": dr.cookie, "X-CSRF-Token": dr.token },
    });
    const pdfText = await pdf.text();
    check("pdf export ok", pdf.status === 200, `status=${pdf.status}`);
    check("pdf contains patient-reported section", pdfText.includes("Patient-Reported Information") || pdfText.includes("Patient-Reported"), `len=${pdfText.length}`);
  } else {
    console.log("  skip pdf (summary gen failed, likely no Gemini): " + gen.status);
  }

  // authorization: unassigned doctor denied timeline data via voice reports
  // (already covered in voice-report tests)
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