import { spawn } from "bun";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const PORT = 3194;
const TMP = mkdtempSync(join(tmpdir(), "meditrace-logpriv-"));
const DB_PATH = join(TMP, "meditrace.db");
const SENTINEL = "SYNTHETIC_PATIENT_SECRET_74291";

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

try {
  await wait();
  const patient = await login("patient@meditrace.in", "Patient@123");
  check("login ok", patient.status === 200);

  // submit report containing sentinel
  await fetch(`http://127.0.0.1:${PORT}/api/v1/voice/report`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": patient.token, "Cookie": patient.cookie },
    body: JSON.stringify({ language: "en", transcript: SENTINEL, edited_transcript: SENTINEL, ai_status: "not_requested" }),
  });

  // attempt structuring (Gemini unavailable) with sentinel
  await fetch(`http://127.0.0.1:${PORT}/api/v1/voice/structure-report`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": patient.token, "Cookie": patient.cookie },
    body: JSON.stringify({ language: "en", transcript: SENTINEL }),
  });

  // allow logs to flush
  await Bun.sleep(500);

  check("sentinel not in logs", !log.includes(SENTINEL), log.includes(SENTINEL) ? "LEAKED" : "");
  check("no transcript field logged", !log.toLowerCase().includes("transcript"));
} catch (e) {
  fail++; failures.push(String(e));
  console.log("ERROR:", e);
} finally {
  try { proc.kill(); } catch {}
  await Bun.sleep(200);
}
console.log("");
console.log(`RESULT: ${pass} passed, ${fail} failed`);
if (failures.length) { console.log("FAILURES:"); failures.forEach((f) => console.log(" - " + f)); }
process.exit(fail ? 1 : 0);