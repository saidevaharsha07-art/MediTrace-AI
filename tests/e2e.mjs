/* MediTrace end-to-end production test suite.
 * Runs against a dedicated production-mode server on a temporary database.
 * Run: bun tests/e2e.mjs
 */
import { Database } from "bun:sqlite";
import { spawn, spawnSync } from "bun";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const PORT = 3199;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = mkdtempSync(join(tmpdir(), "meditrace-e2e-"));
const DB_PATH = join(TMP, "meditrace.db");
const BACKUP_DIR = join(TMP, "backups");
const DOC_KEY = "a1".repeat(32);
const ADMIN_EMAIL = "admin@clinic.test";
const ADMIN_PASSWORD = "Admin#Prod2026!";
const ADMIN_NAME = "Clinic Admin";

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("  ok  " + name); }
  else { fail++; failures.push(name + (extra ? ` :: ${extra}` : "")); console.log("  FAIL " + name + (extra ? ` :: ${extra}` : "")); }
}

const baseEnv = {
  NODE_ENV: "production",
  PORT: String(PORT),
  HOST: "127.0.0.1",
  DATABASE_PATH: DB_PATH,
  DOCUMENT_ENCRYPTION_KEY: DOC_KEY,
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  ADMIN_NAME,
  TRUST_PROXY: "1",
  COOKIE_SECURE: "auto",
  AUTH_RATE_MAX: "200",
  RATE_LIMIT_MAX: "3000",
  BACKUP_DIR,
};

let serverProc = null;
let serverLog = "";
function startServer(extraEnv = {}) {
  const env = { ...process.env };
  delete env.SEED_DEMO;
  const proc = spawn([process.execPath, "server.js"], {
    cwd: ROOT,
    env: { ...env, ...baseEnv, ...extraEnv },
    stdout: "pipe",
    stderr: "pipe",
  });
  proc.stdout?.then?.((s) => {});
  (async () => { for await (const chunk of proc.stdout) serverLog += new TextDecoder().decode(chunk); })();
  (async () => { for await (const chunk of proc.stderr) serverLog += new TextDecoder().decode(chunk); })();
  return proc;
}
async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(BASE + "/healthz");
      if (r.ok) return true;
    } catch { /* not ready */ }
    await Bun.sleep(100);
  }
  throw new Error("Server did not start. Log:\n" + serverLog.slice(-2000));
}
async function stopServer(proc) {
  if (!proc) return;
  try { proc.kill("SIGTERM"); } catch { /* ignore */ }
  for (let i = 0; i < 50; i++) {
    if (proc.exitCode !== null) return;
    await Bun.sleep(100);
  }
  try { proc.kill("SIGKILL"); } catch { /* ignore */ }
}

class Client {
  constructor(name = "client") {
    this.name = name;
    this.cookies = new Map();
    this.lastSetCookies = [];
  }
  cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  csrf() { return this.cookies.get("mt_csrf") || ""; }
  storeCookies(res) {
    const list = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    this.lastSetCookies = list;
    for (const sc of list) {
      const [pair] = sc.split(";");
      const i = pair.indexOf("=");
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (v === "" || /Max-Age=0/i.test(sc)) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
    return list;
  }
  async fetch(method, path, { body, form, headers = {}, csrf = true, cookieOverride } = {}) {
    const h = { ...headers };
    if (cookieOverride !== undefined) { if (cookieOverride) h.Cookie = cookieOverride; }
    else if (this.cookieHeader()) h.Cookie = this.cookieHeader();
    let payload;
    if (form) payload = form;
    else if (body !== undefined) {
      h["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    if (csrf && !["GET", "HEAD", "OPTIONS"].includes(method) && this.csrf()) h["X-CSRF-Token"] = this.csrf();
    const res = await fetch(BASE + path, { method, headers: h, body: payload, redirect: "manual" });
    this.storeCookies(res);
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers, text, setCookies: this.lastSetCookies };
  }
  async login(email, password) {
    return this.fetch("POST", "/api/v1/auth/login", { body: { email, password } });
  }
  async init() {
    // Loads the CSRF cookie like a real browser does on page load.
    const res = await this.fetch("GET", "/api/v1/auth/me");
    this.noticeVersion = res.data?.privacyNoticeVersion || "2026-12-20";
    return res;
  }
}

function rawFetch(method, path, { headers = {} } = {}) {
  return fetch(BASE + path, { method, headers });
}
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
const pdfBytes2 = Buffer.from("%PDF-1.4\n%second test document\n%%EOF\n");

try {
  /* ================= Production startup and bootstrap ================= */
  console.log("\n# Production startup");
  // Missing encryption key must block production startup.
  {
    const badEnv = { ...baseEnv };
    delete badEnv.DOCUMENT_ENCRYPTION_KEY;
    const res = spawnSync([process.execPath, "server.js"], {
      cwd: ROOT,
      env: { ...process.env, ...badEnv, DATABASE_PATH: join(TMP, "nokey.db") },
      stdout: "pipe", stderr: "pipe", timeout: 8000,
    });
    check("production refuses to start without DOCUMENT_ENCRYPTION_KEY", res.exitCode !== 0, String(res.stderr).slice(0, 160));
  }
  // Missing admin bootstrap credentials on an empty DB must block startup.
  {
    const badEnv = { ...baseEnv, DATABASE_PATH: join(TMP, "noadmin.db"), DOCUMENT_ENCRYPTION_KEY: DOC_KEY };
    delete badEnv.ADMIN_PASSWORD;
    const res = spawnSync([process.execPath, "server.js"], {
      cwd: ROOT,
      env: { ...process.env, ...badEnv },
      stdout: "pipe", stderr: "pipe", timeout: 8000,
    });
    check("production refuses to start without ADMIN_PASSWORD on an empty DB", res.exitCode !== 0, String(res.stderr).slice(0, 160));
  }

  serverProc = startServer();
  await waitForServer();

  {
    const h = await rawFetch("GET", "/healthz");
    const hj = await h.json();
    check("GET /healthz ready", h.status === 200 && hj.status === "ok");
    const r = await rawFetch("GET", "/readyz");
    const rj = await r.json();
    check("GET /readyz reports db + encryption", r.status === 200 && rj.status === "ready" && rj.documentEncryption === "enabled");
    check("security headers present", h.headers.get("x-content-type-options") === "nosniff" && h.headers.get("x-frame-options") === "DENY" && !!h.headers.get("content-security-policy") && !!h.headers.get("x-request-id"));
    check("HSTS absent on plain HTTP", !h.headers.get("strict-transport-security"));
    const hs = await rawFetch("GET", "/healthz", { headers: { "X-Forwarded-Proto": "https" } });
    check("HSTS + Secure cookie when behind HTTPS proxy", hs.headers.get("strict-transport-security")?.includes("max-age=31536000") && /mt_csrf=[a-f0-9]+;.*Secure/.test(hs.headers.getSetCookie().join(";")));
  }
  check("production DB has only the bootstrap admin (no demo data)", (() => {
    const d = new Database(DB_PATH, { readonly: true });
    const c = d.query("SELECT COUNT(*) AS c FROM users").get().c;
    const role = d.query("SELECT role, email FROM users").get();
    d.close();
    return c === 1 && role.role === "admin" && role.email === ADMIN_EMAIL;
  })());

  /* ================= CSRF protection ================= */
  console.log("\n# CSRF protection");
  {
    const anon = new Client("anon");
    const me = await anon.init();
    check("GET /auth/me issued a CSRF cookie", !!anon.csrf() && me.data.user === null && me.data.demoMode === false);
    const noCsrf = await anon.fetch("POST", "/api/v1/auth/login", { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD }, csrf: false });
    check("login without CSRF token is rejected 403", noCsrf.status === 403);
    const badCsrf = await anon.fetch("POST", "/api/v1/auth/login", { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD }, csrf: false, headers: { "X-CSRF-Token": "0".repeat(64) } });
    check("login with wrong CSRF token is rejected 403", badCsrf.status === 403);
    const crossOrigin = await anon.fetch("POST", "/api/v1/auth/login", { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD }, headers: { Origin: "https://evil.example" } });
    check("cross-origin login is rejected 403", crossOrigin.status === 403);
    const crossSite = await anon.fetch("POST", "/api/v1/auth/login", { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD }, headers: { "Sec-Fetch-Site": "cross-site" } });
    check("cross-site fetch metadata login is rejected 403", crossSite.status === 403);
    const demoLogin = await anon.fetch("POST", "/api/v1/auth/login", { body: { email: "admin@meditrace.in", password: "Admin@123" } });
    check("demo account does not exist in production", demoLogin.status === 401);
  }

  /* ================= Authentication, roles, sessions ================= */
  console.log("\n# Authentication and roles");
  const admin = new Client("admin");
  await admin.init();
  const adminLogin = await admin.login(ADMIN_EMAIL, ADMIN_PASSWORD);
  check("bootstrap admin can sign in", adminLogin.status === 200 && adminLogin.data.user.role === "admin");
  check("session cookie is HttpOnly + SameSite=Lax", /mt_session=[a-f0-9]+;.*HttpOnly;.*SameSite=Lax/.test(adminLogin.setCookies.find((c) => c.startsWith("mt_session=")) || ""));

  const mk = async (name, email, role, specialization, password) => {
    const r = await admin.fetch("POST", "/api/v1/users", { body: { name, email, role, specialization: specialization || "", password } });
    return r;
  };
  const doc1Res = await mk("Dr. Asha Rao", "dr.asha@clinic.test", "doctor", "Cardiology", "Doctor#Pass1");
  const doc2Res = await mk("Dr. Vikram Sen", "dr.vikram@clinic.test", "doctor", "Neurology", "Doctor#Pass2");
  const revRes = await mk("Rina Shah", "reviewer@clinic.test", "reviewer", "", "Review#Pass1");
  check("admin creates doctor and reviewer accounts", doc1Res.status === 201 && doc2Res.status === 201 && revRes.status === 201);
  const doc1Id = doc1Res.data.user.id, doc2Id = doc2Res.data.user.id, revId = revRes.data.user.id;

  const patA = new Client("patientA");
  await patA.init();
  const regA = await patA.fetch("POST", "/api/v1/auth/register", { body: { name: "Meena Kapoor", email: "meena@clinic.test", phone: "+91 90000 00001", password: "Patient#Pass1", notice_version: patA.noticeVersion, consent: { data_processing: true, care_sharing: true } } });
  check("patient self-registration works", regA.status === 201 && regA.data.user.role === "patient");
  const patB = new Client("patientB");
  await patB.init();
  const regB = await patB.fetch("POST", "/api/v1/auth/register", { body: { name: "Ravi Menon", email: "ravi@clinic.test", phone: "+91 90000 00002", password: "Patient#Pass2", notice_version: patB.noticeVersion, consent: { data_processing: true, care_sharing: true } } });
  check("second patient self-registration works", regB.status === 201);

  // Link care team: admin assigns Dr. Asha to patient 1 (Meena).
  const assign = await admin.fetch("PATCH", "/api/v1/patients/1", { body: { doctor_ids: [doc1Id] } });
  check("admin assigns doctor to patient", assign.status === 200 && assign.data.patient.doctor_ids.includes(doc1Id));

  const doc1 = new Client("doc1"); await doc1.init();
  const doc2 = new Client("doc2"); await doc2.init();
  const rev = new Client("rev"); await rev.init();
  check("doctor 1 signs in", (await doc1.login("dr.asha@clinic.test", "Doctor#Pass1")).status === 200);
  check("doctor 2 signs in", (await doc2.login("dr.vikram@clinic.test", "Doctor#Pass2")).status === 200);
  check("reviewer signs in", (await rev.login("reviewer@clinic.test", "Review#Pass1")).status === 200);

  {
    const d = await admin.fetch("GET", "/api/v1/dashboard");
    check("admin dashboard uses real DB counts", d.data.counts.totalUsers === 6 && d.data.counts.patients === 2);
    const dd = await doc1.fetch("GET", "/api/v1/dashboard");
    check("doctor dashboard shows assigned patient only", dd.data.counts.myPatients === 1 && dd.data.recentPatients[0].full_name === "Meena Kapoor");
  }

  /* ================= Authorization / privacy boundaries ================= */
  console.log("\n# Authorization");
  {
    check("unauthenticated API request 401", (await rawFetch("GET", "/api/v1/patients")).status === 401);
    check("reviewer cannot list patients 403", (await rev.fetch("GET", "/api/v1/patients")).status === 403);
    check("reviewer cannot open patient record 403", (await rev.fetch("GET", "/api/v1/patients/1")).status === 403);
    check("patient cannot list users 403", (await patA.fetch("GET", "/api/v1/users")).status === 403);
    check("patient cannot read audit log 403", (await patA.fetch("GET", "/api/v1/audit")).status === 403);
    check("doctor cannot create users 403", (await doc1.fetch("POST", "/api/v1/users", { body: { name: "X", email: "x@x.test", role: "admin", password: "Password#123" } })).status === 403);
    check("doctor cannot read audit log 403", (await doc1.fetch("GET", "/api/v1/audit")).status === 403);
    check("patient A cannot open patient B record 403", (await patA.fetch("GET", "/api/v1/patients/2")).status === 403);
    const list = await patA.fetch("GET", "/api/v1/patients");
    check("patient directory returns only own record", list.data.patients.length === 1 && list.data.patients[0].id === 1);
    check("patient A cannot filter patient B records 403", (await patA.fetch("GET", "/api/v1/records?patient_id=2")).status === 403);
    check("unassigned doctor cannot open patient record 403", (await doc2.fetch("GET", "/api/v1/patients/1")).status === 403);
    check("unassigned doctor cannot create record 403", (await doc2.fetch("POST", "/api/v1/records", { body: { patient_id: 1, title: "Nope", visit_date: "2026-12-01" } })).status === 403);
    check("admin cannot create clinical records 403", (await admin.fetch("POST", "/api/v1/records", { body: { patient_id: 1, title: "Nope", visit_date: "2026-12-01" } })).status === 403);
    check("patient cannot create clinical records 403", (await patA.fetch("POST", "/api/v1/records", { body: { patient_id: 1, title: "Nope", visit_date: "2026-12-01" } })).status === 403);
    check("admin assigns doctor 2 to patient B", (await admin.fetch("PATCH", "/api/v1/patients/2", { body: { doctor_ids: [doc2Id] } })).status === 200);
    const recB = await doc2.fetch("POST", "/api/v1/records", { body: { patient_id: 2, title: "Patient B record", visit_date: "2026-12-10" } });
    const recBId = recB.data.record?.id;
    check("patient A cannot read patient B record by id 403", !!recBId && (await patA.fetch("GET", `/api/v1/records/${recBId}`)).status === 403);
  }

  /* ================= Records and document workflows ================= */
  console.log("\n# Records, documents, verification");
  let recordId = null;
  {
    const bad = await doc1.fetch("POST", "/api/v1/records", { body: { patient_id: 1, title: "X", visit_date: "2026-02-31" } });
    check("invalid calendar date rejected 400", bad.status === 400);
    const rec = await doc1.fetch("POST", "/api/v1/records", { body: { patient_id: 1, title: "Cardiology consult", visit_date: "2026-12-18", diagnosis: "Stable", notes: "Test record" } });
    check("assigned doctor creates record 201", rec.status === 201);
    recordId = rec.data.record.id;
    const edit = await doc1.fetch("PATCH", `/api/v1/records/${recordId}`, { body: { diagnosis: "Stable — updated" } });
    check("doctor edits own record 200", edit.status === 200 && edit.data.record.diagnosis === "Stable — updated");
    const patRec = await patA.fetch("GET", `/api/v1/records/${recordId}`);
    check("patient reads own record 200", patRec.status === 200 && patRec.data.record.title === "Cardiology consult");
    check("patient cannot edit record 403", (await patA.fetch("PATCH", `/api/v1/records/${recordId}`, { body: { title: "Hacked" } })).status === 403);
  }

  let docId = null;
  {
    // Invalid uploads.
    const fakeFd = new FormData();
    fakeFd.append("patient_id", "1"); fakeFd.append("title", "Fake PDF"); fakeFd.append("doc_type", "Lab Report");
    fakeFd.append("file", new File([Buffer.from("not really a pdf")], "fake.pdf", { type: "application/pdf" }));
    check("fake PDF content rejected 400", (await doc1.fetch("POST", "/api/v1/documents", { form: fakeFd })).status === 400);

    // Valid upload.
    const fd = new FormData();
    fd.append("patient_id", "1"); fd.append("record_id", String(recordId)); fd.append("title", "Encrypted lab report"); fd.append("doc_type", "Lab Report");
    fd.append("file", new File([pdfBytes], "report.pdf", { type: "application/pdf" }));
    const up = await doc1.fetch("POST", "/api/v1/documents", { form: fd });
    check("valid PDF upload 201 pending", up.status === 201 && up.data.document.status === "pending" && up.data.document.mime === "application/pdf");
    docId = up.data.document.id;

    // Verify encryption at rest in SQLite.
    const d = new Database(DB_PATH, { readonly: true });
    const row = d.query("SELECT content, encrypted, sha256, size FROM documents WHERE id = ?").get(docId);
    d.close();
    const stored = Buffer.from(row.content);
    check("document stored encrypted (flag + ciphertext)", row.encrypted === 1 && stored.subarray(0, 4).toString("latin1") === "MTE2" && !stored.includes(Buffer.from("%PDF-")) && !stored.includes(Buffer.from("second test")));
    check("plaintext checksum stored", row.sha256 === sha256(pdfBytes) && row.size === pdfBytes.length);

    // Download must decrypt byte-for-byte.
    const dl = await doc1.fetch("GET", `/api/v1/documents/${docId}/download`);
    check("doctor downloads own patient document byte-for-byte", dl.status === 200 && dl.text === pdfBytes.toString("utf8") && dl.headers.get("content-length") === String(pdfBytes.length));
    check("download headers safe", dl.headers.get("x-content-type-options") === "nosniff" && (dl.headers.get("content-disposition") || "").startsWith("attachment") && dl.headers.get("cache-control") === "no-store");
    const preview = await rev.fetch("GET", `/api/v1/documents/${docId}/download?inline=1`);
    check("reviewer inline preview serves decrypted PDF", preview.status === 200 && preview.text.startsWith("%PDF-1.4"));

    check("admin cannot download clinical files 403", (await admin.fetch("GET", `/api/v1/documents/${docId}/download`)).status === 403);
    check("unassigned doctor cannot download document 403", (await doc2.fetch("GET", `/api/v1/documents/${docId}/download`)).status === 403);
    check("patient B cannot download patient A document 403", (await patB.fetch("GET", `/api/v1/documents/${docId}/download`)).status === 403);
    const patDl = await patA.fetch("GET", `/api/v1/documents/${docId}/download`);
    check("patient A downloads own document", patDl.status === 200 && patDl.text === pdfBytes.toString("latin1"));

    // Review workflow.
    check("doctor cannot review document 403", (await doc1.fetch("POST", `/api/v1/documents/${docId}/review`, { body: { decision: "approved" } })).status === 403);
    check("reject without reason 400", (await rev.fetch("POST", `/api/v1/documents/${docId}/review`, { body: { decision: "rejected", notes: "" } })).status === 400);
    const approve = await rev.fetch("POST", `/api/v1/documents/${docId}/review`, { body: { decision: "approved", notes: "Checked." } });
    check("reviewer approves document", approve.status === 200 && approve.data.document.status === "approved");
    check("second review rejected 409", (await rev.fetch("POST", `/api/v1/documents/${docId}/review`, { body: { decision: "rejected", notes: "Again" } })).status === 409);
    check("approved document cannot be deleted by doctor 409", (await doc1.fetch("DELETE", `/api/v1/documents/${docId}`)).status === 409);

    // Tamper check: change stored ciphertext directly, download must fail integrity/decrypt check.
    const fd2 = new FormData();
    fd2.append("patient_id", "1"); fd2.append("title", "Second upload"); fd2.append("doc_type", "Imaging");
    fd2.append("file", new File([pdfBytes2], "second.pdf", { type: "application/pdf" }));
    const up2 = await doc1.fetch("POST", "/api/v1/documents", { form: fd2 });
    const doc2Id = up2.data.document.id;
    check("pending document can be removed by uploader", (await doc1.fetch("DELETE", `/api/v1/documents/${doc2Id}`)).status === 200);
    const d2 = new Database(DB_PATH);
    d2.exec("PRAGMA busy_timeout = 3000");
    const blob = Buffer.from(d2.query("SELECT content FROM documents WHERE id = ?").get(docId).content);
    blob[blob.length - 1] ^= 0xff;
    d2.prepare("UPDATE documents SET content = ? WHERE id = ?").run(blob, docId);
    d2.close();
    const tampered = await doc1.fetch("GET", `/api/v1/documents/${docId}/download`);
    check("tampered stored document is not served (500)", tampered.status === 500);
    // Restore valid ciphertext so later tests can use the document.
    const d3 = new Database(DB_PATH);
    d3.exec("PRAGMA busy_timeout = 3000");
    d3.prepare("UPDATE documents SET content = ? WHERE id = ?").run(stored, docId);
    d3.close();
    check("document readable again after restoring valid ciphertext", (await doc1.fetch("GET", `/api/v1/documents/${docId}/download`)).status === 200);
  }

  /* ================= Consent, access history, export ================= */
  console.log("\n# Consent and privacy");
  {
    check("assigned doctor opens patient record 200", (await doc1.fetch("GET", "/api/v1/patients/1")).status === 200);
    const before = await patA.fetch("GET", "/api/v1/privacy");
    check("patient privacy endpoint returns consents + access history", before.status === 200 && before.data.hasRecord && before.data.consents.length === 2);
    check("access history records doctor's view and downloads", before.data.accessEvents.some((e) => e.action === "viewed_record" && e.actor_role === "doctor") && before.data.accessEvents.some((e) => e.action === "accessed_document"));
    check("non-patient cannot open privacy endpoint 403", (await doc1.fetch("GET", "/api/v1/privacy")).status === 403);
    check("doctor cannot change patient consent 403", (await doc1.fetch("PATCH", "/api/v1/privacy/consent", { body: { type: "care_sharing", granted: false } })).status === 403);
    check("invalid consent type rejected 400", (await patA.fetch("PATCH", "/api/v1/privacy/consent", { body: { type: "marketing", granted: false } })).status === 400);

    const withdraw = await patA.fetch("PATCH", "/api/v1/privacy/consent", { body: { type: "care_sharing", granted: false } });
    check("patient withdraws care-sharing consent", withdraw.status === 200 && withdraw.data.consents.find((c) => c.type === "care_sharing").granted === false);
    check("doctor blocked from patient record after withdrawal 403", (await doc1.fetch("GET", "/api/v1/patients/1")).status === 403);
    const docPatListAfter = await doc1.fetch("GET", "/api/v1/patients");
    check("doctor patient list omits withdrawn patient", docPatListAfter.status === 200 && !docPatListAfter.data.patients.some((p) => p.id === 1));
    const docDashAfter = await doc1.fetch("GET", "/api/v1/dashboard");
    check("doctor dashboard omits withdrawn patient after consent withdrawal", docDashAfter.status === 200 && docDashAfter.data.counts.myPatients === 0 && !docDashAfter.data.recentPatients.some((p) => p.id === 1));
    check("doctor blocked from document after withdrawal 403", (await doc1.fetch("GET", `/api/v1/documents/${docId}/download`)).status === 403);
    check("doctor blocked from records list for withdrawal patient 403", (await doc1.fetch("GET", "/api/v1/records?patient_id=1")).status === 403);
    const listAfter = await doc1.fetch("GET", "/api/v1/records");
    check("doctor record list omits withdrawn patient",
      listAfter.status === 200 && !listAfter.data.records.some((r) => r.patient_id === 1));
    const docsAfter = await doc1.fetch("GET", "/api/v1/documents");
    check("doctor document list omits withdrawn patient", docsAfter.status === 200 && !docsAfter.data.documents.some((d) => d.patient_id === 1));
    check("doctor cannot create record for withdrawn patient 403", (await doc1.fetch("POST", "/api/v1/records", { body: { patient_id: 1, title: "Nope", visit_date: "2026-12-19" } })).status === 403);
    check("patient can still read own record while withdrawn", (await patA.fetch("GET", "/api/v1/patients/1")).status === 200);
    check("reviewer can still open documents for verification", (await rev.fetch("GET", `/api/v1/documents/${docId}/download`)).status === 200);

    const regrant = await patA.fetch("PATCH", "/api/v1/privacy/consent", { body: { type: "care_sharing", granted: true } });
    check("patient grants care-sharing consent again", regrant.status === 200 && (await doc1.fetch("GET", "/api/v1/patients/1")).status === 200);

    const exp = await patA.fetch("GET", "/api/v1/privacy/export");
    const exported = typeof exp.data === "string" ? exp.data : JSON.stringify(exp.data);
    check("patient exports own data as JSON attachment", exp.status === 200 && (exp.headers.get("content-disposition") || "").includes("attachment") && (() => { try { return JSON.parse(exported).patient.id === 1 && JSON.parse(exported).records.length >= 1 && !exported.includes("Ravi Menon"); } catch { return false; } })());
    check("doctor cannot export patient data 403", (await doc1.fetch("GET", "/api/v1/privacy/export")).status === 403);
  }

  /* ================= Audit chain, retention ================= */
  console.log("\n# Audit integrity and retention");
  {
    const audit = await admin.fetch("GET", "/api/v1/audit");
    check("audit log includes consent and access events", audit.data.logs.some((l) => l.action === "consent_updated") && audit.data.logs.some((l) => l.action === "data_exported") && audit.data.integrity.ok === true);
    const verify = await admin.fetch("GET", "/api/v1/admin/audit/verify");
    check("audit hash chain verifies", verify.status === 200 && verify.data.ok === true && verify.data.checked > 10);
    check("non-admin cannot verify audit chain 403", (await doc1.fetch("GET", "/api/v1/admin/audit/verify")).status === 403);

    const ret = await admin.fetch("GET", "/api/v1/admin/retention");
    check("admin reads retention policy", ret.status === 200 && ret.data.auditRetentionDays === 365);
    check("non-admin cannot read retention 403", (await doc1.fetch("GET", "/api/v1/admin/retention")).status === 403);
    check("invalid retention value rejected 400", (await admin.fetch("PATCH", "/api/v1/admin/retention", { body: { audit_retention_days: 1 } })).status === 400);
    const upd = await admin.fetch("PATCH", "/api/v1/admin/retention", { body: { audit_retention_days: 90, access_retention_days: 180 } });
    check("admin updates retention policy", upd.status === 200 && upd.data.auditRetentionDays === 90 && upd.data.accessRetentionDays === 180);
    const run = await admin.fetch("POST", "/api/v1/admin/retention/run");
    check("admin runs retention cleanup", run.status === 200 && typeof run.data.auditEventsDeleted === "number" && typeof run.data.expiredSessionsDeleted === "number");
    const audit2 = await admin.fetch("GET", "/api/v1/admin/audit/verify");
    check("audit chain still valid after cleanup", audit2.data.ok === true);
    check("non-admin cannot run retention cleanup 403", (await doc1.fetch("POST", "/api/v1/admin/retention/run")).status === 403);
  }

  /* ================= Sessions: expiry, rotation, suspension, password ================= */
  console.log("\n# Session and account security");
  {
    // Session rotation: signing in again from the same browser replaces the old session.
    const rotateBase = new Client("rotate-base");
    await rotateBase.init();
    const rb = await rotateBase.login("ravi@clinic.test", "Patient#Pass2");
    const oldCookie = rotateBase.cookieHeader();
    const same = new Client("same-browser");
    same.cookies = new Map(rotateBase.cookies);
    const rotate = await same.login("ravi@clinic.test", "Patient#Pass2");
    check("re-login from the same browser issues a new session", rb.status === 200 && rotate.status === 200);
    const reuse = await rawFetch("GET", "/api/v1/dashboard", { headers: { Cookie: oldCookie } });
    check("session cookie from before rotation is rejected 401", reuse.status === 401);
    check("new session after rotation works", (await same.fetch("GET", "/api/v1/dashboard")).status === 200);

    // Expiry: move the session's expires_at into the past in SQLite.
    const d = new Database(DB_PATH);
    d.exec("PRAGMA busy_timeout = 3000");
    const expired = d.prepare("UPDATE sessions SET expires_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)").run("2020-01-01T00:00:00.000Z", "meena@clinic.test").changes;
    d.close();
    check("expired session update applied", expired >= 1);
    const expiredCall = await patA.fetch("GET", "/api/v1/dashboard");
    check("expired session is rejected 401", expiredCall.status === 401);
    const reA = await patA.init();
    const relogA = await patA.login("meena@clinic.test", "Patient#Pass1");
    check("patient can sign in again after expiry", relogA.status === 200 && reA.status === 200);

    // Suspension.
    const patBId = (await admin.fetch("GET", "/api/v1/users?role=patient")).data.users.find((u) => u.email === "ravi@clinic.test").id;
    check("admin suspends patient", (await admin.fetch("PATCH", `/api/v1/users/${patBId}`, { body: { status: "suspended" } })).status === 200);
    check("suspended user's active session is invalid 401", (await same.fetch("GET", "/api/v1/dashboard")).status === 401);
    const blocked = new Client("blocked"); await blocked.init();
    check("suspended user cannot sign in 403", (await blocked.login("ravi@clinic.test", "Patient#Pass2")).status === 403);
    await admin.fetch("PATCH", `/api/v1/users/${patBId}`, { body: { status: "active" } });
    check("reactivated user can sign in", (await blocked.login("ravi@clinic.test", "Patient#Pass2")).status === 200);
    check("admin cannot suspend own account 400", (await admin.fetch("PATCH", "/api/v1/users/1", { body: { status: "suspended" } })).status === 400);
    check("admin cannot change own role 400", (await admin.fetch("PATCH", "/api/v1/users/1", { body: { role: "doctor" } })).status === 400);

    // Admin password reset revokes sessions.
    const rev2 = new Client("rev2"); await rev2.init();
    check("reviewer signs in on a second device", (await rev2.login("reviewer@clinic.test", "Review#Pass1")).status === 200);
    const reset = await admin.fetch("PATCH", `/api/v1/users/${revId}`, { body: { password: "Review#Pass2" } });
    check("admin resets reviewer password", reset.status === 200);
    check("reset revokes existing reviewer session 401", (await rev2.fetch("GET", "/api/v1/dashboard")).status === 401);
    const oldPw = new Client("oldpw"); await oldPw.init();
    check("old reviewer password no longer works 401", (await oldPw.login("reviewer@clinic.test", "Review#Pass1")).status === 401);
    check("new reviewer password works", (await oldPw.login("reviewer@clinic.test", "Review#Pass2")).status === 200);

    // Self-service password change.
    const doc1b = new Client("doc1b"); await doc1b.init();
    check("doctor signs in on second device", (await doc1b.login("dr.asha@clinic.test", "Doctor#Pass1")).status === 200);
    check("password change with wrong current password 400", (await doc1.fetch("POST", "/api/v1/auth/password", { body: { current_password: "wrong", new_password: "Doctor#Pass3" } })).status === 400);
    check("password change to same password 400", (await doc1.fetch("POST", "/api/v1/auth/password", { body: { current_password: "Doctor#Pass1", new_password: "Doctor#Pass1" } })).status === 400);
    const chg = await doc1.fetch("POST", "/api/v1/auth/password", { body: { current_password: "Doctor#Pass1", new_password: "Doctor#Pass3" } });
    check("doctor changes own password", chg.status === 200);
    check("current session survives password change", (await doc1.fetch("GET", "/api/v1/dashboard")).status === 200);
    check("other device session revoked after password change 401", (await doc1b.fetch("GET", "/api/v1/dashboard")).status === 401);

    // Logout.
    const lo = await blocked.fetch("POST", "/api/v1/auth/logout");
    check("logout clears the current session", lo.status === 200 && (await blocked.fetch("GET", "/api/v1/dashboard")).status === 401);

    // Logout without CSRF must fail.
    check("logout without CSRF token rejected 403", (await admin.fetch("POST", "/api/v1/auth/logout", { csrf: false })).status === 403);
  }

  /* ================= Input validation ================= */
  console.log("\n# Validation");
  {
    check("short name rejected 400", (await admin.fetch("POST", "/api/v1/patients", { body: { full_name: "A" } })).status === 400);
    check("future date of birth rejected 400", (await admin.fetch("POST", "/api/v1/patients", { body: { full_name: "Future Person", dob: "2099-01-01" } })).status === 400);
    check("invalid blood group rejected 400", (await admin.fetch("POST", "/api/v1/patients", { body: { full_name: "Valid Name", blood_group: "Z+" } })).status === 400);
    check("duplicate email rejected 409", (await admin.fetch("POST", "/api/v1/users", { body: { name: "Dup", email: ADMIN_EMAIL, role: "reviewer", password: "Password#123" } })).status === 409);
    check("short password rejected 400", (await admin.fetch("POST", "/api/v1/users", { body: { name: "Short", email: "short@clinic.test", role: "reviewer", password: "123" } })).status === 400);
    check("doctor role without specialization rejected 400", (await admin.fetch("POST", "/api/v1/users", { body: { name: "No Spec", email: "nospec@clinic.test", role: "doctor", password: "Password#123" } })).status === 400);
    check("malformed JSON body is handled without crash", (await admin.fetch("POST", "/api/v1/patients", { body: undefined, headers: { "Content-Type": "application/json" } })).status === 400);
    check("unknown API route returns 404 JSON", (await admin.fetch("GET", "/api/v1/unknown")).status === 404);
  }

  /* ================= Rate limiting ================= */
  console.log("\n# Rate limiting");
  {
    const attacker = new Client("attacker");
    await attacker.init();
    let last = null;
    for (let i = 0; i < 6; i++) {
      last = await attacker.login("target-" + i + "@clinic.test", "WrongPass#1");
      // Different emails per attempt isolate the per-email throttle, so test the same email twice below.
    }
    // Per email+IP failed-login throttle:
    let locked = null;
    for (let i = 0; i < 6; i++) locked = await attacker.login("same-target@clinic.test", "WrongPass#1");
    check("repeated failed logins for one account are throttled 429", locked.status === 429);

    // Per-IP auth rate limit (AUTH_RATE_MAX=200 in this test server).
    const spoofHeaders = { "X-Forwarded-For": "198.51.100.77" };
    const ipClient = new Client("ip");
    await ipClient.fetch("GET", "/api/v1/auth/me", { headers: spoofHeaders });
    let ipStatus = 0;
    for (let i = 0; i < 201; i++) {
      const r = await ipClient.fetch("POST", "/api/v1/auth/login", { body: { email: `spray-${i}@clinic.test`, password: "WrongPass#1" }, headers: spoofHeaders });
      ipStatus = r.status;
    }
    check("per-IP auth rate limit returns 429", ipStatus === 429);
    // Normal users are unaffected while the attacker IP is limited.
    const normal = new Client("normal"); await normal.init();
    check("normal login still works while another IP is limited", (await normal.login("dr.vikram@clinic.test", "Doctor#Pass2")).status === 200);
  }

  /* ================= Backup and restore ================= */
  console.log("\n# Backup and restore");
  {
    const backupRun = spawnSync([process.execPath, "scripts/backup.js"], {
      cwd: ROOT,
      env: { ...process.env, ...baseEnv },
      stdout: "pipe", stderr: "pipe", timeout: 20000,
    });
    let info = null;
    try { info = JSON.parse(String(backupRun.stdout).trim().split("\n").pop()); } catch { /* ignore */ }
    check("backup script succeeds and verifies snapshot", backupRun.exitCode === 0 && info?.ok === true && info.counts.users >= 6 && info.counts.documents >= 1, String(backupRun.stderr).slice(0, 200));
    check("backup checksum file exists", !!info && existsSync(info.backup + ".sha256") && existsSync(info.backup + ".json"));

    const restoredPath = join(TMP, "restored.db");
    const restoreRun = spawnSync([process.execPath, "scripts/restore.js", info.backup, "--to", restoredPath], {
      cwd: ROOT,
      env: { ...process.env, ...baseEnv },
      stdout: "pipe", stderr: "pipe", timeout: 20000,
    });
    let rinfo = null;
    try { rinfo = JSON.parse(String(restoreRun.stdout).trim().split("\n").pop()); } catch { /* ignore */ }
    check("restore script verifies checksum and restores", restoreRun.exitCode === 0 && rinfo?.ok === true, String(restoreRun.stderr).slice(0, 200));
    let restoredOk = false;
    try {
      const d = new Database(restoredPath, { readonly: true });
      const users = d.query("SELECT COUNT(*) AS c FROM users").get().c;
      const docRow = d.query("SELECT encrypted, content FROM documents WHERE id = ?").get(docId);
      const migrations = d.query("SELECT COUNT(*) AS c FROM schema_migrations").get().c;
      d.close();
      restoredOk = users >= 6 && docRow.encrypted === 1 && Buffer.from(docRow.content).subarray(0, 4).toString("latin1") === "MTE2" && migrations >= 3;
    } catch { restoredOk = false; }
    check("restored database contains users, migrations and encrypted documents", restoredOk);

    const again = spawnSync([process.execPath, "scripts/restore.js", info.backup, "--to", restoredPath], {
      cwd: ROOT, env: { ...process.env, ...baseEnv }, stdout: "pipe", stderr: "pipe", timeout: 20000,
    });
    check("restore refuses to overwrite without --force", again.exitCode !== 0);
    const forced = spawnSync([process.execPath, "scripts/restore.js", info.backup, "--to", restoredPath, "--force"], {
      cwd: ROOT, env: { ...process.env, ...baseEnv }, stdout: "pipe", stderr: "pipe", timeout: 20000,
    });
    check("restore with --force replaces the target", forced.exitCode === 0);

    // Damaged backup must be rejected.
    const badBackup = join(TMP, "damaged.db");
    const buf = readFileSync(info.backup);
    buf[100] ^= 0xff;
    writeFileSync(badBackup, buf);
    const damaged = spawnSync([process.execPath, "scripts/restore.js", badBackup, "--to", join(TMP, "damaged-target.db")], {
      cwd: ROOT, env: { ...process.env, ...baseEnv }, stdout: "pipe", stderr: "pipe", timeout: 20000,
    });
    check("restore rejects a damaged backup", damaged.exitCode !== 0);
  }

  /* ================= Restart persistence ================= */
  console.log("\n# Restart persistence");
  {
    const docRowBefore = (() => {
      const d = new Database(DB_PATH, { readonly: true });
      const row = d.query("SELECT sha256 FROM documents WHERE id = ?").get(docId);
      d.close();
      return row;
    })();
    await stopServer(serverProc);
    serverProc = startServer();
    await waitForServer();

    const admin2 = new Client("admin2"); await admin2.init();
    const login2 = await admin2.login(ADMIN_EMAIL, ADMIN_PASSWORD);
    check("server restarts with existing data (no reseed)", login2.status === 200);
    const patients = await admin2.fetch("GET", "/api/v1/patients");
    check("patients persist after restart", patients.data.patients.length >= 2);
    const audit = await admin2.fetch("GET", "/api/v1/admin/audit/verify");
    check("audit chain persists and verifies after restart", audit.data.ok === true);
    const d = new Database(DB_PATH, { readonly: true });
    const rowAfter = d.query("SELECT sha256 FROM documents WHERE id = ?").get(docId);
    d.close();
    check("encrypted document persists unchanged", rowAfter.sha256 === docRowBefore.sha256);
    const docClient = new Client("doctor-after"); await docClient.init();
    await docClient.login("dr.asha@clinic.test", "Doctor#Pass3");
    const dl = await docClient.fetch("GET", `/api/v1/documents/${docId}/download`);
    check("encrypted document decrypts after restart", dl.status === 200 && dl.text.startsWith("%PDF-1.4"));
  }

  /* ================= AI activity idempotency ================= */
  console.log("\n# AI activity idempotency");
  {
    const aiAdmin = new Client("ai-admin");
    await aiAdmin.init();
    const aiLogin = await aiAdmin.login(ADMIN_EMAIL, ADMIN_PASSWORD);
    check("admin can sign in for AI activity checks", aiLogin.status === 200);
    const payload = {
      feature: "document_intelligence",
      status: "success",
      model: "test-model",
      details: "mime=application/pdf",
      activity_key: "e2e-doc-analyze-key-1",
    };
    const first = await aiAdmin.fetch("POST", "/api/v1/ai/activity", { body: payload });
    const second = await aiAdmin.fetch("POST", "/api/v1/ai/activity", { body: payload });
    check("first AI activity write succeeds", first.status === 200 && first.data.ok === true && first.data.duplicate === false);
    check("duplicate AI activity write is ignored", second.status === 200 && second.data.duplicate === true);
    const list = await aiAdmin.fetch("GET", "/api/v1/ai/activity");
    const matching = (list.data.items || []).filter((r) => r.activity_key === "e2e-doc-analyze-key-1");
    check("duplicate request creates one AI activity row", matching.length === 1, `found ${matching.length}`);
    check("AI activity row keeps metadata only", matching[0]?.feature === "document_intelligence" && matching[0]?.details === "mime=application/pdf");
    const noKeyA = await aiAdmin.fetch("POST", "/api/v1/ai/activity", { body: { feature: "assistant", status: "success", model: "test-model", details: "no-key" } });
    const noKeyB = await aiAdmin.fetch("POST", "/api/v1/ai/activity", { body: { feature: "assistant", status: "success", model: "test-model", details: "no-key" } });
    check("writes without an activity key are still accepted", noKeyA.status === 200 && noKeyB.status === 200);
    const anon = await rawFetch("GET", "/api/v1/ai/activity");
    check("AI activity requires sign-in", anon.status === 401);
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
