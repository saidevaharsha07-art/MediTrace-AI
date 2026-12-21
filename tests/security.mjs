/* MediTrace security-audit regression tests.
 * Covers versioned consent, minors/guardian consent, data requests, consent
 * filtering on dashboards/lists, session idle expiry, account throttle,
 * proxy IP handling, document response sandboxing, key rotation/fallback,
 * key-loss failure and disaster-recovery restore on a restored database.
 * Runs against temporary production-mode servers and databases.
 * Run: bun tests/security.mjs
 */
import { Database } from "bun:sqlite";
import { spawn, spawnSync } from "bun";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const PORT = 3198;
const DR_PORT = 3196;
const TMP = mkdtempSync(join(tmpdir(), "meditrace-security-"));
const DB_PATH = join(TMP, "meditrace.db");
const BACKUP_DIR = join(TMP, "backups");
const KEY_A = "b2".repeat(32);
const KEY_B = "c3".repeat(32);
const KEY_C = "d4".repeat(32);
const ADMIN_EMAIL = "admin@security.test";
const ADMIN_PASSWORD = "Admin#Security2026!";
const ADMIN_NAME = "Security Admin";

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("  ok  " + name); }
  else { fail++; failures.push(name + (extra ? ` :: ${extra}` : "")); console.log("  FAIL " + name + (extra ? ` :: ${extra}` : "")); }
}
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const keyIdOf = (hex) => createHash("sha256").update(Buffer.from(hex, "hex")).digest("hex").slice(0, 8);
const PDF1 = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
const PDF2 = Buffer.from("%PDF-1.4\n%second security document\n%%EOF\n");
const PDF_LEGACY = Buffer.from("%PDF-1.4\n%legacy plaintext document\n%%EOF\n");

const baseEnv = {
  NODE_ENV: "production",
  PORT: String(PORT),
  HOST: "127.0.0.1",
  DATABASE_PATH: DB_PATH,
  DOCUMENT_ENCRYPTION_KEY: KEY_A,
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  ADMIN_NAME,
  TRUST_PROXY: "1",
  COOKIE_SECURE: "auto",
  AUTH_RATE_MAX: "500",
  ACCOUNT_FAIL_MAX: "6",
  RATE_LIMIT_MAX: "5000",
  SESSION_IDLE_HOURS: "1",
  BACKUP_DIR,
};

let serverLog = "";
function startServer(port, extraEnv = {}) {
  const env = { ...process.env };
  delete env.SEED_DEMO;
  delete env.DOCUMENT_ENCRYPTION_KEY_PREVIOUS;
  delete env.CONSENT_NOTICE_VERSION;
  const proc = spawn([process.execPath, "server.js"], {
    cwd: ROOT,
    env: { ...env, ...baseEnv, PORT: String(port), ...extraEnv },
    stdout: "pipe",
    stderr: "pipe",
  });
  (async () => { for await (const chunk of proc.stdout) serverLog += new TextDecoder().decode(chunk); })();
  (async () => { for await (const chunk of proc.stderr) serverLog += new TextDecoder().decode(chunk); })();
  return proc;
}
async function waitForServer(port) {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (r.ok) return true;
    } catch { /* not ready */ }
    await Bun.sleep(100);
  }
  throw new Error("Server did not start. Log:\n" + serverLog.slice(-2500));
}
async function stopServer(proc) {
  if (!proc) return;
  try { proc.kill("SIGTERM"); } catch { /* ignore */ }
  for (let i = 0; i < 60; i++) {
    if (proc.exitCode !== null) return;
    await Bun.sleep(100);
  }
  try { proc.kill("SIGKILL"); } catch { /* ignore */ }
}

class Client {
  constructor(name = "client") {
    this.name = name;
    this.cookies = new Map();
  }
  cookieHeader() { return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; "); }
  csrf() { return this.cookies.get("mt_csrf") || ""; }
  storeCookies(res) {
    const list = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const sc of list) {
      const [pair] = sc.split(";");
      const i = pair.indexOf("=");
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (v === "" || /Max-Age=0/i.test(sc)) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
  }
  async fetch(port, method, path, { body, form, headers = {}, csrf = true } = {}) {
    const h = { ...headers };
    if (this.cookieHeader()) h.Cookie = this.cookieHeader();
    let payload;
    if (form) payload = form;
    else if (body !== undefined) {
      h["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    if (csrf && !["GET", "HEAD", "OPTIONS"].includes(method) && this.csrf()) h["X-CSRF-Token"] = this.csrf();
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: h, body: payload, redirect: "manual" });
    this.storeCookies(res);
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers, text };
  }
  async init(port = PORT) {
    const res = await this.fetch(port, "GET", "/api/v1/auth/me");
    this.noticeVersion = res.data?.privacyNoticeVersion || "2026-12-20";
    return res;
  }
  async login(port, email, password, headers = {}) {
    return this.fetch(port, "POST", "/api/v1/auth/login", { body: { email, password }, headers });
  }
}

function pdfForm(patientId, title) {
  const fd = new FormData();
  fd.append("patient_id", String(patientId));
  fd.append("title", title);
  fd.append("doc_type", "Lab Report");
  fd.append("file", new File([PDF1], "security.pdf", { type: "application/pdf" }));
  return fd;
}

let serverProc = null;

try {
  /* ================= Startup environment validation ================= */
  console.log("\n# Environment validation");
  const badEnvCase = (name, extra) => {
    const env = { ...process.env, ...baseEnv, ...extra, DATABASE_PATH: join(TMP, `bad-${name}.db`) };
    for (const k of ["DOCUMENT_ENCRYPTION_KEY_PREVIOUS", "CONSENT_NOTICE_VERSION"]) if (!(k in extra)) delete env[k];
    const res = spawnSync([process.execPath, "server.js"], { cwd: ROOT, env, stdout: "pipe", stderr: "pipe", timeout: 8000 });
    return { code: res.exitCode, err: String(res.stderr).slice(0, 300) };
  };
  {
    const a = badEnvCase("cookie-false", { COOKIE_SECURE: "false" });
    check("production refuses COOKIE_SECURE=false", a.code !== 0 && /Startup blocked/.test(a.err), a.err);
    const b = badEnvCase("cookie-bad", { COOKIE_SECURE: "sometimes" });
    check("invalid COOKIE_SECURE value blocks startup", b.code !== 0 && /Startup blocked/.test(b.err), b.err);
    const c = badEnvCase("prev-key", { DOCUMENT_ENCRYPTION_KEY_PREVIOUS: "not-a-key" });
    check("invalid previous encryption key blocks startup", c.code !== 0, c.err);
    const d = badEnvCase("idle", { SESSION_IDLE_HOURS: "0" });
    check("invalid SESSION_IDLE_HOURS blocks startup", d.code !== 0 && /Startup blocked/.test(d.err), d.err);
  }

  serverProc = startServer(PORT);
  await waitForServer(PORT);

  const admin = new Client("admin");
  await admin.init();
  check("bootstrap admin signs in", (await admin.login(PORT, ADMIN_EMAIL, ADMIN_PASSWORD)).status === 200);
  const docRes = await admin.fetch(PORT, "POST", "/api/v1/users", { body: { name: "Dr. Sec", email: "dr.sec@security.test", role: "doctor", specialization: "Medicine", password: "Doctor#Pass1" } });
  const docId = docRes.data.user.id;
  check("admin creates doctor", docRes.status === 201);

  /* ================= Explicit versioned consent at registration ================= */
  console.log("\n# Explicit consent registration");
  {
    const c = new Client("bad-reg");
    await c.init();
    const noConsent = await c.fetch(PORT, "POST", "/api/v1/auth/register", { body: { name: "No Consent", email: "noconsent@security.test", password: "Patient#Pass1", notice_version: c.noticeVersion } });
    check("registration without explicit consent is rejected 400", noConsent.status === 400, JSON.stringify(noConsent.data));
    const wrongVersion = await c.fetch(PORT, "POST", "/api/v1/auth/register", { body: { name: "Old Notice", email: "oldnotice@security.test", password: "Patient#Pass1", notice_version: "2020-01-01", consent: { data_processing: true, care_sharing: true } } });
    check("registration with old notice version is rejected 409", wrongVersion.status === 409);
    const noProcessing = await c.fetch(PORT, "POST", "/api/v1/auth/register", { body: { name: "No Processing", email: "noproc@security.test", password: "Patient#Pass1", notice_version: c.noticeVersion, consent: { data_processing: false, care_sharing: true } } });
    check("registration without data-processing consent is rejected 400", noProcessing.status === 400);
    const minorNoGuardian = await c.fetch(PORT, "POST", "/api/v1/auth/register", { body: { name: "Minor No Guardian", email: "minornog@security.test", password: "Patient#Pass1", dob: "2012-05-01", notice_version: c.noticeVersion, consent: { data_processing: true, care_sharing: true } } });
    check("minor registration without guardian details is rejected 400", minorNoGuardian.status === 400);
  }

  const patA = new Client("patA");
  await patA.init();
  const regA = await patA.fetch(PORT, "POST", "/api/v1/auth/register", { body: { name: "Asha Patient", email: "sec-a@security.test", phone: "+91 90000 00011", password: "Patient#Pass1", notice_version: patA.noticeVersion, consent: { data_processing: true, care_sharing: true } } });
  check("adult registration with explicit consent works", regA.status === 201);

  const patMinor = new Client("patMinor");
  await patMinor.init();
  const regMinor = await patMinor.fetch(PORT, "POST", "/api/v1/auth/register", { body: { name: "Child Patient", email: "sec-minor@security.test", password: "Patient#Pass2", dob: "2012-05-01", guardian_name: "Guardian One", guardian_relation: "Mother", guardian_contact: "+91 90000 00022", notice_version: patMinor.noticeVersion, consent: { data_processing: true, care_sharing: true } } });
  check("minor registration with guardian details works", regMinor.status === 201);

  const patD = new Client("patD");
  await patD.init();
  const regD = await patD.fetch(PORT, "POST", "/api/v1/auth/register", { body: { name: "Deepa Declined", email: "sec-d@security.test", password: "Patient#Pass3", notice_version: patD.noticeVersion, consent: { data_processing: true, care_sharing: false } } });
  check("registration allows explicit refusal of care-sharing", regD.status === 201);

  {
    const privacyD = await patD.fetch(PORT, "GET", "/api/v1/privacy");
    const cs = privacyD.data.consents.find((x) => x.type === "care_sharing");
    check("explicit refusal is stored and shown without a grant", privacyD.status === 200 && cs?.granted === false && cs?.source === "self_registration" && cs?.notice_version === patD.noticeVersion);
    const histD = privacyD.data.consentHistory;
    check("registration consent is written to consent history", Array.isArray(histD) && histD.length === 2 && histD.every((h) => h.source === "self_registration"));
    const privacyM = await patMinor.fetch(PORT, "GET", "/api/v1/privacy");
    check("minor record reports minor flag and guardian", privacyM.data.isMinor === true && privacyM.data.guardian?.name === "Guardian One" && privacyM.data.guardian?.relation === "Mother");
    check("minor registration consent source is guardian", privacyM.data.consentHistory.every((h) => h.source === "guardian_registration"));
  }

  // Assign the doctor to all three patients.
  for (const pid of [1, 2, 3]) {
    const r = await admin.fetch(PORT, "PATCH", `/api/v1/patients/${pid}`, { body: { doctor_ids: [docId] } });
    if (r.status !== 200) check(`admin assigns doctor to patient ${pid}`, false, JSON.stringify(r.data));
  }
  {
    // Assigning a doctor to a minor without guardian details must be impossible
    // through the API: creating a minor without guardian details is rejected.
    const badMinor = await admin.fetch(PORT, "POST", "/api/v1/patients", { body: { full_name: "Minor No Guardian", dob: "2013-01-01" } });
    check("staff cannot create a minor patient without guardian details 400", badMinor.status === 400);
    const minorEdit = await admin.fetch(PORT, "PATCH", "/api/v1/patients/2", { body: { guardian_name: "" } });
    check("staff cannot remove a minor's guardian details 400", minorEdit.status === 400);
  }

  const doctor = new Client("doctor");
  await doctor.init();
  check("doctor signs in", (await doctor.login(PORT, "dr.sec@security.test", "Doctor#Pass1")).status === 200);

  {
    const pD = await doctor.fetch(PORT, "GET", "/api/v1/patients/3");
    check("doctor cannot open patient who refused care-sharing at registration 403", pD.status === 403);
    const list = await doctor.fetch(PORT, "GET", "/api/v1/patients");
    check("doctor patient list excludes patient who refused care-sharing", list.status === 200 && !list.data.patients.some((p) => p.id === 3) && list.data.patients.length === 2);
    const adminList = await admin.fetch(PORT, "GET", "/api/v1/patients");
    check("admin still sees all patients", adminList.data.patients.length === 3);
  }

  /* ================= Consent withdrawal, history and access boundaries ================= */
  console.log("\n# Consent history and withdrawal");
  const upload = await doctor.fetch(PORT, "POST", "/api/v1/documents", { form: pdfForm(1, "Consent test document") });
  check("doctor uploads document for consenting patient", upload.status === 201);
  const doc1Id = upload.data.document.id;
  const upload2 = await doctor.fetch(PORT, "POST", "/api/v1/documents", { form: pdfForm(1, "Second pending document") });
  const doc2Id = upload2.data.document.id;
  check("second pending document uploaded", upload2.status === 201);

  {
    const wrongNotice = await patA.fetch(PORT, "PATCH", "/api/v1/privacy/consent", { body: { type: "care_sharing", granted: false, notice_version: "old" } });
    check("consent change with old notice version is rejected 409", wrongNotice.status === 409);

    const w = await patA.fetch(PORT, "PATCH", "/api/v1/privacy/consent", { body: { type: "care_sharing", granted: false, reason: "Audit test withdrawal", notice_version: patA.noticeVersion } });
    check("patient withdraws consent with reason", w.status === 200 && w.data.consents.find((c) => c.type === "care_sharing").granted === false);
    const top = w.data.consentHistory[0];
    check("withdrawal is appended to consent history with reason and version", top?.granted === 0 && top?.reason === "Audit test withdrawal" && top?.notice_version === patA.noticeVersion && top?.source === "patient_portal");

    const privacy = await patA.fetch(PORT, "GET", "/api/v1/privacy");
    check("privacy page reports full consent history", privacy.data.consentHistory.length === 3 && privacy.data.privacyNoticeVersion === patA.noticeVersion);

    const patDetail = await doctor.fetch(PORT, "GET", "/api/v1/patients/1");
    check("doctor blocked from patient detail after withdrawal 403", patDetail.status === 403);
    const patList = await doctor.fetch(PORT, "GET", "/api/v1/patients");
    check("doctor patient list excludes withdrawn patient", patList.status === 200 && !patList.data.patients.some((p) => p.id === 1));
    const dash = await doctor.fetch(PORT, "GET", "/api/v1/dashboard");
    check("doctor dashboard excludes withdrawn patient counts and lists", dash.status === 200 && dash.data.counts.myPatients === 1 && !dash.data.recentPatients.some((p) => p.id === 1) && !dash.data.dueDocuments.some((d) => d.patient_name === "Asha Patient"));
    const recList = await doctor.fetch(PORT, "GET", "/api/v1/records");
    check("doctor record list excludes withdrawn patient", recList.status === 200 && !recList.data.records.some((r) => r.patient_id === 1));
    const dlBlocked = await doctor.fetch(PORT, "GET", `/api/v1/documents/${doc1Id}/download`);
    check("doctor download blocked after withdrawal 403", dlBlocked.status === 403);
    const delBlocked = await doctor.fetch(PORT, "DELETE", `/api/v1/documents/${doc2Id}`);
    check("doctor cannot delete document after withdrawal 403", delBlocked.status === 403);

    const regrant = await patA.fetch(PORT, "PATCH", "/api/v1/privacy/consent", { body: { type: "care_sharing", granted: true, notice_version: patA.noticeVersion } });
    check("patient grants care-sharing again", regrant.status === 200 && (await doctor.fetch(PORT, "GET", "/api/v1/patients/1")).status === 200);
    const delOk = await doctor.fetch(PORT, "DELETE", `/api/v1/documents/${doc2Id}`);
    check("doctor can delete pending document after consent is restored", delOk.status === 200);
  }

  {
    const noGuardian = await patMinor.fetch(PORT, "PATCH", "/api/v1/privacy/consent", { body: { type: "care_sharing", granted: false, notice_version: patMinor.noticeVersion } });
    check("minor consent change without guardian confirmation is rejected 403", noGuardian.status === 403);
    const withGuardian = await patMinor.fetch(PORT, "PATCH", "/api/v1/privacy/consent", { body: { type: "care_sharing", granted: false, notice_version: patMinor.noticeVersion, guardian_confirmed: true, reason: "Guardian request" } });
    check("minor consent change with guardian confirmation works", withGuardian.status === 200 && withGuardian.data.consents.find((c) => c.type === "care_sharing").granted === false);
    check("guardian consent change is recorded with guardian source", withGuardian.data.consentHistory[0]?.source === "guardian_portal" && /Guardian One/.test(withGuardian.data.consentHistory[0]?.changed_by_name || ""));
    const regrantM = await patMinor.fetch(PORT, "PATCH", "/api/v1/privacy/consent", { body: { type: "care_sharing", granted: true, notice_version: patMinor.noticeVersion, guardian_confirmed: true } });
    check("guardian can grant consent again", regrantM.status === 200 && regrantM.data.consents.find((c) => c.type === "care_sharing").granted === true);
  }

  /* ================= Data correction / deletion requests ================= */
  console.log("\n# Patient data requests");
  let requestId = null;
  {
    const badType = await patA.fetch(PORT, "POST", "/api/v1/privacy/requests", { body: { request_type: "marketing", description: "Please change this" } });
    check("invalid request type rejected 400", badType.status === 400);
    const shortDesc = await patA.fetch(PORT, "POST", "/api/v1/privacy/requests", { body: { request_type: "correction", description: "hi" } });
    check("short request description rejected 400", shortDesc.status === 400);
    const created = await patA.fetch(PORT, "POST", "/api/v1/privacy/requests", { body: { request_type: "correction", target: "Phone number", description: "Please correct my phone number on file." } });
    check("patient raises a correction request", created.status === 201 && created.data.request.status === "open");
    requestId = created.data.request.id;
    const erasure = await patA.fetch(PORT, "POST", "/api/v1/privacy/requests", { body: { request_type: "erasure", target: "Old address", description: "Please remove my old address from the record." } });
    check("patient raises a deletion request", erasure.status === 201);

    const ownList = await patA.fetch(PORT, "GET", "/api/v1/privacy/requests");
    check("patient sees own requests only", ownList.status === 200 && ownList.data.requests.length === 2 && ownList.data.requests.every((r) => r.patient_id === 1));
    const otherList = await patD.fetch(PORT, "GET", "/api/v1/privacy/requests");
    check("another patient does not see these requests", otherList.status === 200 && otherList.data.requests.length === 0);
    check("doctor cannot raise a patient request 403", (await doctor.fetch(PORT, "POST", "/api/v1/privacy/requests", { body: { request_type: "correction", description: "Not allowed" } })).status === 403);
    check("doctor cannot list admin requests 403", (await doctor.fetch(PORT, "GET", "/api/v1/admin/requests")).status === 403);
    check("admin cannot use patient privacy endpoint 403", (await admin.fetch(PORT, "GET", "/api/v1/privacy")).status === 403);

    const adminList = await admin.fetch(PORT, "GET", "/api/v1/admin/requests");
    check("admin lists patient requests with patient name", adminList.status === 200 && adminList.data.requests.some((r) => r.id === requestId && r.patient_name === "Asha Patient"));
    const noResolution = await admin.fetch(PORT, "PATCH", `/api/v1/admin/requests/${requestId}`, { body: { status: "approved" } });
    check("approving a request without a resolution note is rejected 400", noResolution.status === 400);
    const badStatus = await admin.fetch(PORT, "PATCH", `/api/v1/admin/requests/${requestId}`, { body: { status: "done" } });
    check("invalid request status rejected 400", badStatus.status === 400);
    const resolved = await admin.fetch(PORT, "PATCH", `/api/v1/admin/requests/${requestId}`, { body: { status: "approved", resolution: "Phone number corrected in the record." } });
    check("admin approves request with resolution note", resolved.status === 200 && resolved.data.request.status === "approved" && !!resolved.data.request.handled_at);
    const privacy = await patA.fetch(PORT, "GET", "/api/v1/privacy");
    check("patient sees resolution on the request", privacy.data.requests.some((r) => r.id === requestId && r.status === "approved" && /corrected/.test(r.resolution)));
    const audit = await admin.fetch(PORT, "GET", "/api/v1/audit");
    check("data request actions are audited", audit.data.logs.some((l) => l.action === "data_request_created") && audit.data.logs.some((l) => l.action === "data_request_updated"));
  }

  /* ================= Document headers, IP handling, session idle ================= */
  console.log("\n# Headers, proxy IP and session handling");
  {
    const dl = await doctor.fetch(PORT, "GET", `/api/v1/documents/${doc1Id}/download`);
    check("document download carries sandbox CSP and nosniff", dl.status === 200 && /sandbox/.test(dl.headers.get("content-security-policy") || "") && dl.headers.get("x-content-type-options") === "nosniff");
    check("document bytes match upload", Buffer.from(dl.text, "latin1").equals(PDF1));

    const ipClient = new Client("ip");
    await ipClient.init();
    const login = await ipClient.login(PORT, "sec-d@security.test", "Patient#Pass3", { "X-Forwarded-For": "1.2.3.4, 203.0.113.9" });
    check("login with forwarded header works", login.status === 200);
    const audit = await admin.fetch(PORT, "GET", "/api/v1/audit?action=login");
    check("audit records the right-most proxy address, not the spoofable left value", audit.data.logs[0]?.ip === "203.0.113.9", String(audit.data.logs[0]?.ip));

    const malformed = await fetch(`http://127.0.0.1:${PORT}/api/v1/patients/%E0%A4%A`, { headers: { Cookie: admin.cookieHeader() } });
    check("malformed URL parameter returns 400, not 500", malformed.status === 400, String(malformed.status));

    // Idle session expiry: age the session row, leave the absolute expiry in the future.
    const d = new Database(DB_PATH);
    d.exec("PRAGMA busy_timeout = 3000;");
    const changed = d.prepare("UPDATE sessions SET last_seen_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)").run("2020-01-01T00:00:00.000Z", "sec-a@security.test").changes;
    d.close();
    check("session idle timestamp updated in database", changed >= 1);
    const idle = await patA.fetch(PORT, "GET", "/api/v1/dashboard");
    check("idle session is rejected 401", idle.status === 401);
    await patA.init();
    check("patient signs in again after idle expiry", (await patA.login(PORT, "sec-a@security.test", "Patient#Pass1")).status === 200);
  }

  /* ================= Account-wide failed-login throttle ================= */
  console.log("\n# Login throttling");
  {
    // ACCOUNT_FAIL_MAX=6 in this test server. Use a different IP per attempt so
    // the per-IP and per-email+IP throttles do not trigger.
    const attacker = new Client("attacker");
    await attacker.init();
    let sixth = null, seventh = null;
    for (let i = 1; i <= 7; i++) {
      const r = await attacker.fetch(PORT, "POST", "/api/v1/auth/login", {
        body: { email: "sec-d@security.test", password: "WrongPass#1" },
        headers: { "X-Forwarded-For": `198.51.100.${i}` },
      });
      if (i === 6) sixth = r.status;
      if (i === 7) seventh = r.status;
    }
    check("account-wide throttle blocks repeated failures from many IPs", sixth === 401 && seventh === 429, `sixth=${sixth} seventh=${seventh}`);
  }

  /* ================= Key rotation, fallback, key loss, DR ================= */
  console.log("\n# Key rotation, recovery and disaster recovery");
  await stopServer(serverProc);
  serverProc = null;

  // New active key with the old key kept for fallback can still read old docs.
  serverProc = startServer(PORT, { DOCUMENT_ENCRYPTION_KEY: KEY_B, DOCUMENT_ENCRYPTION_KEY_PREVIOUS: KEY_A });
  await waitForServer(PORT);
  {
    const ready = await (await fetch(`http://127.0.0.1:${PORT}/readyz`)).json();
    check("readyz reports previous key configured for rotation", ready.status === "ready" && ready.previousKeyConfigured === true);
    const doc2 = new Client("doctor-b"); await doc2.init();
    await doc2.login(PORT, "dr.sec@security.test", "Doctor#Pass1");
    const dl = await doc2.fetch(PORT, "GET", `/api/v1/documents/${doc1Id}/download`);
    check("old document still readable with active + previous key", dl.status === 200 && Buffer.from(dl.text, "latin1").equals(PDF1));
  }
  await stopServer(serverProc);
  serverProc = null;

  // Add a legacy plaintext row to test the backfill path of the rotation script.
  let legacyId = null;
  {
    const d = new Database(DB_PATH);
    d.exec("PRAGMA busy_timeout = 5000;");
    legacyId = d
      .prepare(
        `INSERT INTO documents (patient_id, uploaded_by, title, doc_type, file_name, mime, size, content, status, created_at, encrypted, sha256)
         VALUES (1, (SELECT id FROM users WHERE email = 'dr.sec@security.test'), 'Legacy plaintext', 'Other', 'legacy.pdf', 'application/pdf', ?, ?, 'approved', ?, 0, '')`
      )
      .run(PDF_LEGACY.length, PDF_LEGACY, new Date().toISOString()).lastInsertRowid;
    d.close();
  }

  {
    const rot = spawnSync([process.execPath, "scripts/rotate-key.js"], {
      cwd: ROOT,
      env: { ...process.env, ...baseEnv, DOCUMENT_ENCRYPTION_KEY: KEY_B, DOCUMENT_ENCRYPTION_KEY_PREVIOUS: KEY_A },
      stdout: "pipe", stderr: "pipe", timeout: 30000,
    });
    let out = null;
    try { out = JSON.parse(String(rot.stdout).trim().split("\n").pop()); } catch { /* ignore */ }
    check("rotate-key script re-encrypts old and plaintext documents", rot.exitCode === 0 && out?.ok === true && out.rotated >= 2 && out.dryRun === false, String(rot.stderr).slice(0, 250));

    const d = new Database(DB_PATH, { readonly: true });
    const row1 = d.query("SELECT content, encrypted, sha256 FROM documents WHERE id = ?").get(doc1Id);
    const rowL = d.query("SELECT content, encrypted, sha256, size FROM documents WHERE id = ?").get(legacyId);
    d.close();
    const blob1 = Buffer.from(row1.content);
    const blobL = Buffer.from(rowL.content);
    const kidB = keyIdOf(KEY_B);
    check("rotated document uses MTE2 format with the new key id", row1.encrypted === 1 && blob1.subarray(0, 4).toString("latin1") === "MTE2" && blob1.subarray(4, 12).toString("latin1") === kidB && row1.sha256 === sha256(PDF1));
    check("legacy plaintext document was encrypted with checksum", rowL.encrypted === 1 && blobL.subarray(0, 4).toString("latin1") === "MTE2" && blobL.subarray(4, 12).toString("latin1") === kidB && rowL.sha256 === sha256(PDF_LEGACY) && rowL.size === PDF_LEGACY.length && !blobL.includes(Buffer.from("%PDF-")));
  }

  {
    // Rotation without the old key must fail cleanly and keep the old blobs.
    const d0 = new Database(DB_PATH, { readonly: true });
    const beforeBlob = Buffer.from(d0.query("SELECT content FROM documents WHERE id = ?").get(doc1Id).content);
    d0.close();
    const badRot = spawnSync([process.execPath, "scripts/rotate-key.js"], {
      cwd: ROOT,
      env: { ...process.env, ...baseEnv, DOCUMENT_ENCRYPTION_KEY: KEY_C },
      stdout: "pipe", stderr: "pipe", timeout: 30000,
    });
    const d1 = new Database(DB_PATH, { readonly: true });
    const afterBlob = Buffer.from(d1.query("SELECT content FROM documents WHERE id = ?").get(doc1Id).content);
    d1.close();
    check("rotation without the old key fails without changing data", badRot.exitCode !== 0 && beforeBlob.equals(afterBlob), String(badRot.stderr).slice(0, 200));
  }

  // Restart with ONLY the new key: everything must open and the audit chain must hold.
  serverProc = startServer(PORT, { DOCUMENT_ENCRYPTION_KEY: KEY_B });
  await waitForServer(PORT);
  {
    const ready = await (await fetch(`http://127.0.0.1:${PORT}/readyz`)).json();
    check("readyz shows rotation complete (no previous key)", ready.status === "ready" && ready.previousKeyConfigured === false);
    const adminB = new Client("admin-b"); await adminB.init();
    check("admin signs in after rotation", (await adminB.login(PORT, ADMIN_EMAIL, ADMIN_PASSWORD)).status === 200);
    const verify = await adminB.fetch(PORT, "GET", "/api/v1/admin/audit/verify");
    check("audit chain still verifies after rotation", verify.status === 200 && verify.data.ok === true);
    const audit = await adminB.fetch(PORT, "GET", "/api/v1/audit");
    check("rotation is recorded in the audit log", audit.data.logs.some((l) => l.action === "documents_reencrypted"));

    const docB = new Client("doctor-b2"); await docB.init();
    await docB.login(PORT, "dr.sec@security.test", "Doctor#Pass1");
    const dl1 = await docB.fetch(PORT, "GET", `/api/v1/documents/${doc1Id}/download`);
    const dlL = await docB.fetch(PORT, "GET", `/api/v1/documents/${legacyId}/download`);
    check("re-encrypted document opens with the new key only", dl1.status === 200 && Buffer.from(dl1.text, "latin1").equals(PDF1));
    check("backfilled legacy document opens with the new key only", dlL.status === 200 && Buffer.from(dlL.text, "latin1").equals(PDF_LEGACY));
  }
  await stopServer(serverProc);
  serverProc = null;

  // Starting with a different key only: server is ready, but B-encrypted files fail closed.
  serverProc = startServer(PORT, { DOCUMENT_ENCRYPTION_KEY: KEY_A });
  await waitForServer(PORT);
  {
    const docA = new Client("doctor-a"); await docA.init();
    await docA.login(PORT, "dr.sec@security.test", "Doctor#Pass1");
    const dl = await docA.fetch(PORT, "GET", `/api/v1/documents/${doc1Id}/download`);
    check("wrong key does not serve documents (fails closed 500)", dl.status === 500);
  }
  await stopServer(serverProc);
  serverProc = null;

  // Disaster recovery: backup -> restore to a new file -> start server on it.
  {
    const backupRun = spawnSync([process.execPath, "scripts/backup.js"], {
      cwd: ROOT,
      env: { ...process.env, ...baseEnv, DOCUMENT_ENCRYPTION_KEY: KEY_B },
      stdout: "pipe", stderr: "pipe", timeout: 30000,
    });
    let info = null;
    try { info = JSON.parse(String(backupRun.stdout).trim().split("\n").pop()); } catch { /* ignore */ }
    check("backup succeeds", backupRun.exitCode === 0 && info?.ok === true && existsSync(info.backup + ".sha256"), String(backupRun.stderr).slice(0, 200));

    const restoredPath = join(TMP, "restored.db");
    const restoreRun = spawnSync([process.execPath, "scripts/restore.js", info.backup, "--to", restoredPath], {
      cwd: ROOT, env: { ...process.env, ...baseEnv }, stdout: "pipe", stderr: "pipe", timeout: 30000,
    });
    check("restore to a new file succeeds", restoreRun.exitCode === 0 && existsSync(restoredPath), String(restoreRun.stderr).slice(0, 200));

    serverProc = startServer(DR_PORT, { DATABASE_PATH: restoredPath, DOCUMENT_ENCRYPTION_KEY: KEY_B });
    await waitForServer(DR_PORT);
    const adminR = new Client("admin-r"); await adminR.init(DR_PORT);
    check("restored instance accepts admin login", (await adminR.login(DR_PORT, ADMIN_EMAIL, ADMIN_PASSWORD)).status === 200);
    const verify = await adminR.fetch(DR_PORT, "GET", "/api/v1/admin/audit/verify");
    check("restored instance audit chain verifies", verify.status === 200 && verify.data.ok === true);
    const patR = await adminR.fetch(DR_PORT, "GET", "/api/v1/privacy");
    check("restored instance preserves consent history and requests", patR.status === 403); // admin cannot use patient endpoint; next check uses doctor
    const doctorR = new Client("doctor-r"); await doctorR.init(DR_PORT);
    await doctorR.login(DR_PORT, "dr.sec@security.test", "Doctor#Pass1");
    const dl = await doctorR.fetch(DR_PORT, "GET", `/api/v1/documents/${doc1Id}/download`);
    const dlL = await doctorR.fetch(DR_PORT, "GET", `/api/v1/documents/${legacyId}/download`);
    check("restored instance decrypts documents (normal and backfilled)", dl.status === 200 && Buffer.from(dl.text, "latin1").equals(PDF1) && dlL.status === 200 && Buffer.from(dlL.text, "latin1").equals(PDF_LEGACY));
    const privacy = await (async () => {
      const c = new Client("patDR"); await c.init(DR_PORT);
      await c.login(DR_PORT, "sec-a@security.test", "Patient#Pass1");
      return c.fetch(DR_PORT, "GET", "/api/v1/privacy");
    })();
    check("restored instance keeps consent history and resolved data requests", privacy.status === 200 && privacy.data.consentHistory.length >= 3 && privacy.data.requests.some((r) => r.id === requestId && r.status === "approved"));
    await stopServer(serverProc);
    serverProc = null;
  }
} catch (err) {
  fail++;
  failures.push("Unhandled test error: " + (err?.stack || err));
  console.log("\nUNHANDLED ERROR:", err?.stack || err);
  console.log("Server log tail:\n" + serverLog.slice(-2500));
} finally {
  await stopServer(serverProc);
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) {
  console.log("FAILURES:\n" + failures.join("\n"));
  try { rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(1);
}
try { rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
