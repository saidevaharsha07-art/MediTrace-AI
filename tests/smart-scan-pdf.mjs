import { spawn } from "bun";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";

const ROOT = resolve(import.meta.dir, "..");
const PORT = 3195;
const TMP = mkdtempSync(join(tmpdir(), "meditrace-sspdf-"));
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

function makeValidPdf() {
  // minimal valid PDF
  const body = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n190\n%%EOF\n";
  return new TextEncoder().encode(body);
}

async function uploadWithPid(sess, pid, fileBlob, fileName) {
  const fd = new FormData();
  fd.append("patient_id", String(pid));
  fd.append("record_id", "");
  fd.append("title", "Scanned test doc");
  fd.append("doc_type", "Lab Report");
  fd.append("file", new File([fileBlob], fileName, { type: fileBlob.type || "application/pdf" }));
  const r = await fetch(`http://127.0.0.1:${PORT}/api/v1/documents`, {
    method: "POST",
    headers: { "Cookie": sess.cookie, "X-CSRF-Token": sess.token },
    body: fd,
  });
  const json = await r.json().catch(() => ({}));
  return { status: r.status, json };
}

try {
  await wait();
  const dr = await login("dr.mehta@meditrace.in", "Doctor@123");
  check("login ok", dr.status === 200);
  const pats = await fetch(`http://127.0.0.1:${PORT}/api/v1/patients`, { headers: { "Cookie": dr.cookie } });
  const patsJson = await pats.json();
  const patientId = patsJson.patients?.[0]?.id || 1;
  // patch upload to use patientId
  globalThis.__PID__ = patientId;

  // valid PDF upload
  const pdf = makeValidPdf();
  const ok = await uploadWithPid(dr, patientId, new Blob([pdf], { type: "application/pdf" }), "scan.pdf");
  check("valid pdf upload succeeds", ok.status === 201, `status=${ok.status}`);

  // corrupted PDF (bad magic)
  const bad = new TextEncoder().encode("NOTPDF garbage %%EOF");
  const badRes = await uploadWithPid(dr, patientId, new Blob([bad], { type: "application/pdf" }), "bad.pdf");
  check("corrupted pdf rejected", badRes.status >= 400, `status=${badRes.status}`);

  // PDF missing EOF
  const noEof = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n");
  const noEofRes = await uploadWithPid(dr, patientId, new Blob([noEof], { type: "application/pdf" }), "noeof.pdf");
  check("pdf without EOF rejected", noEofRes.status >= 400, `status=${noEofRes.status}`);

  // invalid mime type via client-declared but content png
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const pngRes = await uploadWithPid(dr, patientId, new Blob([pngBytes], { type: "image/png" }), "x.png");
  // png with only header may fail size but should be accepted as png if valid; our minimal is too short -> rejected
  check("tiny png rejected or accepted safely", pngRes.status === 201 || pngRes.status >= 400);

  // unauthorized: patient cannot upload
  const patient = await login("patient@meditrace.in", "Patient@123");
  const patientUpload = await uploadWithPid(patient, patientId, new Blob([pdf], { type: "application/pdf" }), "p.pdf");
  check("patient upload denied", patientUpload.status === 403, `status=${patientUpload.status}`);

  // CSRF enforcement: missing token
  const fd = new FormData();
  fd.append("patient_id", "1"); fd.append("title", "x"); fd.append("doc_type", "Lab Report");
  fd.append("file", new File([pdf], "x.pdf", { type: "application/pdf" }));
  const noCsrf = await fetch(`http://127.0.0.1:${PORT}/api/v1/documents`, {
    method: "POST", headers: { "Cookie": dr.cookie }, body: fd,
  });
  check("csrf enforced on upload", noCsrf.status === 403, `status=${noCsrf.status}`);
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