import {
  db, dbPath, seedIfEmpty, ensureDemoAccounts, ensureDemoData, logAudit, verifyAuditChain, purgeAuditPrefix,
  getSetting, setSetting, ensureConsentDefaults, hasConsent, listConsents, listConsentHistory, recordConsentChange,
  CONSENT_TYPES, CONSENT_NOTICE_VERSION,
} from "./db.js";
import { encryptionEnabled, hasPreviousKey, encryptBuffer, decryptBuffer, checksum } from "./lib/docstore.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";

/* ------------------------------------------------------------------ */
/* Configuration (environment)                                         */
/* ------------------------------------------------------------------ */
const IS_PROD = process.env.NODE_ENV === "production";
const DEMO_LOGIN_ENABLED = process.env.DEMO_LOGIN_ENABLED === "true" || process.env.DEMO_LOGIN_ENABLED === "1";
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const TRUST_PROXY = process.env.TRUST_PROXY === "1" || process.env.TRUST_PROXY === "true";
const COOKIE_SECURE_MODE = String(process.env.COOKIE_SECURE || "auto").toLowerCase(); // auto | true | false
const RATE_LIMIT_MAX = Math.max(10, Number(process.env.RATE_LIMIT_MAX || 600)); // API requests per minute per IP
const AUTH_RATE_MAX = Math.max(5, Number(process.env.AUTH_RATE_MAX || 100)); // auth requests per 10 minutes per IP
const PUBLIC_DIR = join(import.meta.dir, "public");
const SESSION_COOKIE = "mt_session";
const CSRF_COOKIE = "mt_csrf";
const SESSION_DAYS = 7;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME = new Set(["application/pdf", "image/png", "image/jpeg", "image/webp"]);
const ROLES = ["admin", "doctor", "reviewer", "patient"];
const DOC_TYPES = ["Lab Report", "Prescription", "Imaging", "Discharge Summary", "Consultation Note", "Admission Record", "Surgery/Procedure Report", "Other"];
const BLOOD_GROUPS = ["", "A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];

const SESSION_IDLE_HOURS = Number(process.env.SESSION_IDLE_HOURS || 12);
const MAX_BODY_BYTES = 12 * 1024 * 1024; // 10 MB document + form fields + parsing margin

if (IS_PROD && !encryptionEnabled()) {
  throw new Error("Startup blocked: DOCUMENT_ENCRYPTION_KEY is required in production. Set it to 64 hex characters (32 bytes).");
}
if (!["auto", "true", "false"].includes(COOKIE_SECURE_MODE)) {
  throw new Error("Startup blocked: COOKIE_SECURE must be auto, true or false.");
}
if (IS_PROD && COOKIE_SECURE_MODE === "false") {
  throw new Error("Startup blocked: COOKIE_SECURE=false is not allowed in production. Use auto or true.");
}
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error("Startup blocked: PORT must be a whole number between 1 and 65535.");
}
if (!Number.isFinite(SESSION_IDLE_HOURS) || SESSION_IDLE_HOURS < 1 || SESSION_IDLE_HOURS > 168) {
  throw new Error("Startup blocked: SESSION_IDLE_HOURS must be between 1 and 168.");
}
const SESSION_IDLE_MS = Math.trunc(SESSION_IDLE_HOURS * 3600000);

const bootMode = await seedIfEmpty();
// Ensure demo accounts exist when demo login is enabled (or in non-production).
if (!IS_PROD || DEMO_LOGIN_ENABLED) {
  try { ensureDemoAccounts(); } catch (e) { console.error("ensureDemoAccounts failed", e?.message || e); if (DEMO_LOGIN_ENABLED) throw e; }
  try { ensureDemoData(); } catch (e) { console.error("ensureDemoData failed", e?.message || e); if (DEMO_LOGIN_ENABLED) throw e; }
}
const demoMode = !IS_PROD && (bootMode === "demo" || !!db.query("SELECT 1 FROM users WHERE email = 'admin@meditrace.in'").get());
db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(new Date().toISOString());

/* ------------------------------------------------------------------ */
/* Structured logging                                                  */
/* ------------------------------------------------------------------ */
const LOG_ALLOWLIST = new Set([
  "ts", "level", "msg", "requestId", "method", "path", "status", "durationMs", "ip",
  "service", "env", "host", "port", "database", "seedMode", "demoMode", "trustProxy",
  "documentEncryption", "secureCookies", "signal", "error", "action", "entity", "entityId",
  "documentId", "patientId", "reportId", "summaryId", "version", "attempt", "model", "kind", "code",
]);
function sanitizeErrorValue(v) {
  if (v == null) return v;
  if (typeof v === "string") {
    // Never include raw stacks or input-derived text; keep a short, generic category.
    return v.split("\n")[0].slice(0, 200);
  }
  if (v instanceof Error) return (v.name || "Error") + ": " + String(v.message || "").slice(0, 200);
  return String(v).slice(0, 200);
}
function safeLogFields(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) {
    if (!LOG_ALLOWLIST.has(k)) continue;
    if (k === "error") out[k] = sanitizeErrorValue(v);
    else if (typeof v === "string") out[k] = v.slice(0, 500);
    else if (typeof v === "number" || typeof v === "boolean" || v === null) out[k] = v;
    // Drop objects/arrays by default to avoid leaking nested PHI.
  }
  return out;
}
function logLine(level, msg, fields = {}) {
  const safe = safeLogFields(fields);
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...safe });
  if (level === "error") console.error(line);
  else console.log(line);
}

/* ------------------------------------------------------------------ */
/* Small utilities                                                     */
/* ------------------------------------------------------------------ */
const nowIso = () => new Date().toISOString();
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const normEmail = (s) => String(s || "").trim().toLowerCase();

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}
const fail = (message, status = 400, extraHeaders = {}) => json({ error: message }, status, extraHeaders);

function parseCookies(req) {
  const out = {};
  const raw = req.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i === -1) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
  }
  return out;
}

/* Per-request context: request id, client IP and HTTPS state. */
const reqCtx = new WeakMap();
function ctxOf(req) {
  return reqCtx.get(req) || { ip: "local", secure: false, requestId: "req" };
}
function clientIp(req) {
  return ctxOf(req).ip;
}

function resolveIp(req, srv) {
  if (TRUST_PROXY) {
    // With one trusted reverse proxy the right-most entry is the address
    // that proxy saw. Left entries can be supplied by the client.
    const fwd = req.headers.get("x-forwarded-for");
    if (fwd) {
      const parts = fwd.split(",").map((s) => s.trim()).filter(Boolean);
      if (parts.length) return parts[parts.length - 1] || "unknown";
    }
  }
  try {
    return srv.requestIP(req)?.address || "local";
  } catch {
    return "local";
  }
}

function resolveSecure(req, url) {
  if (COOKIE_SECURE_MODE === "true") return true;
  if (COOKIE_SECURE_MODE === "false") return false;
  if (url.protocol === "https:") return true;
  if (TRUST_PROXY && String(req.headers.get("x-forwarded-proto") || "").split(",")[0].trim() === "https") return true;
  return false;
}

function cookieSecure(req) {
  if (COOKIE_SECURE_MODE === "true") return true;
  if (COOKIE_SECURE_MODE === "false") return false;
  return !!ctxOf(req).secure;
}

function sessionCookie(req, token, maxAgeSeconds) {
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${cookieSecure(req) ? "; Secure" : ""}`;
}
function csrfCookie(req, token) {
  return `${CSRF_COOKIE}=${token}; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${cookieSecure(req) ? "; Secure" : ""}`;
}

async function readJson(req) {
  try {
    const data = await req.json();
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || ""));
const isDate = (s) => {
  const v = String(s || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const clean = (v, max = 2000) => String(v ?? "").trim().slice(0, max);

/** Age in completed years on a given date, from a YYYY-MM-DD date of birth. */
function ageOn(dob, on = new Date()) {
  if (!isDate(dob)) return null;
  const d = new Date(dob + "T00:00:00Z");
  let age = on.getUTCFullYear() - d.getUTCFullYear();
  const m = on.getUTCMonth() - d.getUTCMonth();
  if (m < 0 || (m === 0 && on.getUTCDate() < d.getUTCDate())) age--;
  return age;
}
const isMinorDob = (dob, on = new Date()) => {
  const age = ageOn(dob, on);
  return age !== null && age < 18;
};

/* Detect the real file type from its first bytes. Do not trust the browser. */
function sniffMime(buf) {
  if (buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/* ------------------------------------------------------------------ */
/* Rate limiting (in-memory, per process)                              */
/* ------------------------------------------------------------------ */
function makeLimiter(windowMs) {
  const map = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of map) if (now - v.start > windowMs) map.delete(k);
  }, Math.min(windowMs, 5 * 60 * 1000));
  timer.unref?.();
  return (key, max) => {
    const now = Date.now();
    let rec = map.get(key);
    if (!rec || now - rec.start > windowMs) {
      rec = { start: now, count: 0 };
      map.set(key, rec);
    }
    rec.count++;
    if (rec.count > max) {
      return { limited: true, retryAfter: Math.max(1, Math.ceil((rec.start + windowMs - now) / 1000)) };
    }
    return { limited: false };
  };
}
const apiLimiter = makeLimiter(60 * 1000);
const authLimiter = makeLimiter(10 * 60 * 1000);

/* Failed-login throttle: 5 failed attempts in 10 minutes per email + IP. */
const ACCOUNT_FAIL_MAX = Math.max(5, Number(process.env.ACCOUNT_FAIL_MAX || 20));
const accountAttempts = new Map();
function accountThrottled(email) {
  const rec = accountAttempts.get(email);
  if (!rec) return false;
  if (Date.now() - rec.first > 15 * 60 * 1000) {
    accountAttempts.delete(email);
    return false;
  }
  return rec.count >= ACCOUNT_FAIL_MAX;
}
function recordAccountFailure(email) {
  const rec = accountAttempts.get(email);
  if (!rec || Date.now() - rec.first > 15 * 60 * 1000) accountAttempts.set(email, { first: Date.now(), count: 1 });
  else rec.count++;
}
const loginAttempts = new Map();
function throttled(key) {
  const rec = loginAttempts.get(key);
  if (!rec) return false;
  if (Date.now() - rec.first > 10 * 60 * 1000) {
    loginAttempts.delete(key);
    return false;
  }
  return rec.count >= 5;
}
function recordFailure(key) {
  const rec = loginAttempts.get(key);
  if (!rec || Date.now() - rec.first > 10 * 60 * 1000) loginAttempts.set(key, { first: Date.now(), count: 1 });
  else rec.count++;
}
const attemptTimer = setInterval(() => {
  const now = Date.now();
  for (const [k, v] of loginAttempts) if (now - v.first > 10 * 60 * 1000) loginAttempts.delete(k);
  for (const [k, v] of accountAttempts) if (now - v.first > 15 * 60 * 1000) accountAttempts.delete(k);
}, 5 * 60 * 1000);
attemptTimer.unref?.();

// A bcrypt check against this hash keeps the timing similar for unknown
// emails, so responses do not reveal whether an account exists.
const DUMMY_HASH = await Bun.password.hash(randomBytes(16).toString("hex"), { algorithm: "bcrypt", cost: 10 });

/* ------------------------------------------------------------------ */
/* CSRF protection (double-submit cookie + origin check)               */
/* ------------------------------------------------------------------ */
function csrfTokenValid(req, url) {
  const method = req.method.toUpperCase();
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return true;
  if (!url.pathname.startsWith("/api/")) return true;
  const cookies = parseCookies(req);
  const cookieToken = cookies[CSRF_COOKIE] || "";
  const headerToken = req.headers.get("x-csrf-token") || "";
  if (!/^[a-f0-9]{32,128}$/.test(cookieToken) || !headerToken || cookieToken.length !== headerToken.length) return false;
  if (!timingSafeEqual(Buffer.from(cookieToken), Buffer.from(headerToken))) return false;
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.get("host")) return false;
    } catch {
      return false;
    }
  }
  const site = req.headers.get("sec-fetch-site");
  if (site && !["same-origin", "same-site", "none"].includes(site)) return false;
  return true;
}

/* ------------------------------------------------------------------ */
/* Authentication helpers — one authoritative identity source          */
/* ------------------------------------------------------------------ */
function createSession(userId) {
  const token = randomBytes(32).toString("hex");
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86400000);
  db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)")
    .run(sha256(token), userId, now.toISOString(), expires.toISOString(), now.toISOString());
  return token;
}

function getSessionUser(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const row = db
    .query(
      `SELECT s.id AS session_id, s.expires_at, s.last_seen_at, u.id, u.name, u.email, u.role, u.status, u.phone, u.specialization
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`
    )
    .get(sha256(token));
  if (!row) return null;
  const now = Date.now();
  if (new Date(row.expires_at).getTime() < now) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(row.session_id);
    return null;
  }
  // Idle sessions expire even when the absolute expiry is still in the future.
  const lastSeen = new Date(row.last_seen_at || row.expires_at).getTime();
  if (Number.isFinite(lastSeen) && now - lastSeen > SESSION_IDLE_MS) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(row.session_id);
    return null;
  }
  // Touch the idle timer at most once a minute to avoid a write per request.
  if (!row.last_seen_at || now - lastSeen > 60000) {
    db.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(new Date(now).toISOString(), row.session_id);
  }
  // Account status is checked on every request, from the database.
  if (row.status !== "active") return null;
  return { id: row.id, name: row.name, email: row.email, role: row.role, status: row.status, phone: row.phone, specialization: row.specialization, sessionId: row.session_id };
}

function revokeAllSessions(userId) {
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
}

function isDoctorAssigned(patientId, doctorId) {
  return !!db.query("SELECT 1 FROM patient_doctors WHERE patient_id = ? AND doctor_id = ?").get(patientId, doctorId);
}

function patientOwnedBy(patientId, userId) {
  const p = db.query("SELECT user_id FROM patients WHERE id = ?").get(patientId);
  return !!p && p.user_id === userId;
}

function canAccessPatient(user, patientId) {
  const p = db.query("SELECT id, user_id FROM patients WHERE id = ?").get(patientId);
  if (!p) return { ok: false, status: 404, error: "Patient not found." };
  if (user.role === "admin") return { ok: true, patient: p };
  if (user.role === "doctor") {
    if (!isDoctorAssigned(patientId, user.id)) return { ok: false, status: 403, error: "You are not assigned to this patient." };
    if (!hasConsent(patientId, "care_sharing")) return { ok: false, status: 403, error: "This patient has withdrawn consent to share their record with the care team." };
    return { ok: true, patient: p };
  }
  if (user.role === "patient") {
    return p.user_id === user.id
      ? { ok: true, patient: p }
      : { ok: false, status: 403, error: "You can only access your own health record." };
  }
  return { ok: false, status: 403, error: "You do not have permission to access patient records." };
}

/* Access history for the patient's privacy page. */
function logAccess({ user, patientId, action, entity = "", entityId = null, details = "" }) {
  db.prepare(
    `INSERT INTO access_events (patient_id, user_id, actor_name, actor_role, action, entity, entity_id, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(patientId, user?.id ?? null, user?.name || "System", user?.role || "", action, entity, entityId, details, nowIso());
}

function markSummariesStale(patientId) {
  try {
    db.prepare("UPDATE patient_summaries SET stale = 1, status = CASE WHEN status = 'verified' THEN 'stale' ELSE status END WHERE patient_id = ?").run(patientId);
  } catch {
    // Table may not exist in older databases; ignore.
  }
}

function safeJsonArray(v) {
  try {
    const a = JSON.parse(v || "[]");
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

function pdfEscape(s) {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function buildSummaryPdf(patient, row, content) {
  const lines = [];
  lines.push("MediTrace Healthcare Summary");
  lines.push(`Patient: ${patient.full_name} (MT-${String(patient.id).padStart(4, "0")})`);
  lines.push(`Generated: ${row.generated_at}`);
  lines.push(`Version: ${row.version}`);
  lines.push(`Status: ${row.stale ? "stale" : row.status}`);
  const o = content.patient_overview || {};
  lines.push(`Total visits: ${o.total_visits ?? 0}`);
  lines.push(`First visit: ${o.first_visit || "Not documented in the available records."}`);
  lines.push(`Latest visit: ${o.latest_visit || "Not documented in the available records."}`);
  if ((o.conditions || []).length) lines.push(`Conditions: ${(o.conditions || []).join(", ")}`);
  if ((o.alerts || []).length) lines.push(`Alerts: ${(o.alerts || []).join(", ")}`);
  lines.push("");
  lines.push("Medical history:");
  for (const x of (content.medical_history?.current_diagnoses || [])) lines.push(`- ${x}`);
  for (const x of (content.medical_history?.past_diagnoses || [])) lines.push(`- Past: ${x}`);
  for (const x of (content.medical_history?.chronic_conditions || [])) lines.push(`- Chronic: ${x}`);
  for (const x of (content.medical_history?.allergies || [])) lines.push(`- Allergy: ${x}`);
  for (const x of (content.medical_history?.surgical_history || [])) lines.push(`- Surgery: ${x}`);
  for (const x of (content.medical_history?.hospitalizations || [])) lines.push(`- Hospitalization: ${x}`);
  lines.push("");
  lines.push("Medications:");
  const medGroups = ["current", "historical", "discontinued"];
  for (const g of medGroups) {
    for (const m of (content.medications?.[g] || [])) {
      lines.push(`- ${m.name}${m.generic_name ? ` (${m.generic_name})` : ""} | ${m.dosage || ""} ${m.frequency || ""}${m.route ? ` | route: ${m.route}` : ""} | status: ${m.status || "unknown"}${m.start_date ? ` | start: ${m.start_date}` : ""}${m.stop_date ? ` | stop: ${m.stop_date}` : ""}`);
    }
  }
  for (const x of (content.medications?.changes || [])) lines.push(`- Change: ${x}`);
  for (const x of (content.medications?.conflicts || [])) lines.push(`- Conflict: ${x}`);
  lines.push("");
  lines.push("Investigations:");
  for (const x of (content.investigations?.results || [])) lines.push(`- ${x}`);
  for (const x of (content.investigations?.trends || [])) lines.push(`- Trend: ${x}`);
  for (const x of (content.investigations?.imaging_findings || [])) lines.push(`- Imaging: ${x}`);
  for (const x of (content.investigations?.procedures || [])) lines.push(`- Procedure: ${x}`);
  for (const x of (content.investigations?.missing || [])) lines.push(`- Missing: ${x}`);
  lines.push("");
  lines.push("Hospital visit timeline:");
  for (const v of (content.visit_timeline || [])) {
    lines.push(`${v.visit_date || "Undated visit"}${v.visit_time ? " " + v.visit_time : ""}`);
    if (v.hospital_name) lines.push(`  Hospital: ${v.hospital_name}${v.hospital_location ? ", " + v.hospital_location : ""}`);
    if (v.department) lines.push(`  Department: ${v.department}`);
    if (v.treating_doctor) lines.push(`  Doctor: ${v.treating_doctor}`);
    if (v.reason_for_visit || v.reason) lines.push(`  Reason: ${v.reason_for_visit || v.reason}`);
    for (const s of (v.symptoms || [])) lines.push(`  Symptom: ${s}`);
    for (const f of (v.findings || [])) lines.push(`  Finding: ${f}`);
    if (v.diagnosis) lines.push(`  Diagnosis: ${v.diagnosis}`);
    if (v.admission_date) lines.push(`  Admission: ${v.admission_date}${v.admission_time ? " " + v.admission_time : ""}${v.admission_reason ? " - " + v.admission_reason : ""}${v.ward ? " (" + v.ward + ")" : ""}`);
    for (const o of (v.clinical_observations || [])) lines.push(`  Observation: ${o}`);
    if (v.treatment) lines.push(`  Treatment: ${v.treatment}`);
    for (const p of (v.procedures || [])) lines.push(`  Procedure: ${p}`);
    for (const i of (v.investigations || [])) lines.push(`  Investigation: ${i}`);
    for (const m of (v.medications || [])) lines.push(`  Medication: ${m}`);
    if (v.discharge_date) lines.push(`  Discharge: ${v.discharge_date}${v.discharge_time ? " " + v.discharge_time : ""}${v.discharge_condition ? " - " + v.discharge_condition : ""}`);
    for (const d of (v.discharge_instructions || [])) lines.push(`  Discharge instruction: ${d}`);
    if (v.follow_up_appointment) lines.push(`  Follow-up: ${v.follow_up_appointment}`);
    for (const f of (v.follow_up_investigations || [])) lines.push(`  Follow-up investigation: ${f}`);
    if (v.follow_up) lines.push(`  Follow-up: ${v.follow_up}`);
    lines.push("");
  }
  // Patient-reported information (from voice reports) — separate, unverified.
  const vrRows = db.query("SELECT id, language, transcript, edited_transcript, structured_json, review_status, submitted_at, created_at FROM voice_notes WHERE patient_id = ? AND mode = 'patient_report' ORDER BY created_at DESC").all(patient.id);
  if (vrRows.length) {
    lines.push("");
    lines.push("Patient-Reported Information (NOT clinically verified):");
    for (const r of vrRows) {
      lines.push(`- Voice Report #${r.id} | Submitted: ${r.submitted_at || r.created_at} | Language: ${r.language} | Review: ${r.review_status}`);
      const txt = r.edited_transcript || r.transcript || "";
      lines.push(`  Transcript: ${String(txt).slice(0, 500)}`);
      if (r.structured_json) lines.push(`  Structured (patient-reported): ${String(r.structured_json).slice(0, 500)}`);
      lines.push("  Provenance: Patient-reported — Not clinically verified");
    }
    lines.push("");
  }
  // Also include any patient_voice_reports from summary content.
  if ((content.patient_voice_reports || []).length) {
    // already covered above if present; nothing extra
  }

  lines.push("Missing information:");
  for (const x of (content.missing_information || [])) lines.push(`- ${x}`);
  lines.push("");
  lines.push("Conflicting information:");
  for (const x of (content.conflicting_information || [])) lines.push(`- ${x}`);
  lines.push("");
  lines.push("Source references:");
  for (const s of (content.sources || [])) {
    const docLabel = s.document_name || "Unknown document";
    const docId = s.document_id != null ? s.document_id : "n/a";
    const pageLabel = (s.page != null && s.page !== "") ? `Page: ${s.page}` : "Page unavailable";
    const statusLabel = s.verification_status || "unverified";
    const hosp = s.hospital ? ` | Hospital: ${s.hospital}` : "";
    lines.push(`- Doc ${docId}: ${docLabel} | ${pageLabel} | Status: ${statusLabel}${hosp}`);
  }
  lines.push("");
  lines.push(content.disclaimer || "AI-generated content. Not medical advice. Requires clinician verification.");

  // Paginate.
  const pageSize = 46;
  const pages = [];
  for (let i = 0; i < lines.length; i += pageSize) pages.push(lines.slice(i, i + pageSize));
  if (pages.length === 0) pages.push([]);
  const totalPages = pages.length;

  const fontObj = "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj";
  const pageObjects = [];
  const contentObjects = [];
  let nextObj = 5;
  const pageObjNums = [];
  const contentObjNums = [];
  for (let p = 0; p < totalPages; p++) {
    pageObjNums.push(nextObj++);
    contentObjNums.push(nextObj++);
  }
  const kids = pageObjNums.map((n) => `${n} 0 R`).join(" ");

  let pdf = "%PDF-1.4\n";
  const offsets = [];
  // obj 1 catalog
  offsets.push(pdf.length);
  pdf += "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
  // obj 2 pages
  offsets.push(pdf.length);
  pdf += `2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${totalPages} >>\nendobj\n`;
  // obj 3 unused placeholder? We'll skip; keep font as 4? Actually font at 4.
  // Ensure font object number 4 exists.
  // We need offsets array index alignment with object numbers. Let's rebuild with explicit numbering.
  // Reset approach: build array of {num, body}.
  pdf = "%PDF-1.4\n";
  const objs = [];
  objs.push({ num: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" });
  objs.push({ num: 2, body: `<< /Type /Pages /Kids [${kids}] /Count ${totalPages} >>` });
  objs.push({ num: 4, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" });
  for (let p = 0; p < totalPages; p++) {
    const pageNum = pageObjNums[p];
    const contentNum = contentObjNums[p];
    const pageLines = pages[p];
    const text = pageLines.map((l) => `(${pdfEscape(l)}) Tj T*`).join("\n");
    const footer = `BT\n/F1 8 Tf\n50 30 Td\n(Page ${p + 1} of ${totalPages}) Tj\nET`;
    const stream = `BT\n/F1 10 Tf\n50 760 Td\n14 TL\n${text}\nET\n${footer}`;
    objs.push({ num: contentNum, body: `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream` });
    objs.push({ num: pageNum, body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents ${contentNum} 0 R >>` });
  }
  // sort by num
  objs.sort((a, b) => a.num - b.num);
  const offsetMap = {};
  for (const o of objs) {
    offsetMap[o.num] = pdf.length;
    pdf += `${o.num} 0 obj\n${o.body}\nendobj\n`;
  }
  const xrefPos = pdf.length;
  const maxNum = objs[objs.length - 1].num;
  pdf += `xref\n0 ${maxNum + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let n = 1; n <= maxNum; n++) {
    if (offsetMap[n] != null) pdf += `${String(offsetMap[n]).padStart(10, "0")} 00000 n \n`;
    else pdf += "0000000000 65535 f \n";
  }
  pdf += `trailer\n<< /Size ${maxNum + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, status: u.status, phone: u.phone || "", specialization: u.specialization || "" });

/* ------------------------------------------------------------------ */
/* Retention helpers                                                   */
/* ------------------------------------------------------------------ */
export function readRetentionDays(key) {
  const n = Number(getSetting(key, "365"));
  return Number.isFinite(n) && n >= 7 && n <= 3650 ? Math.trunc(n) : 365;
}
function retentionSummary() {
  return {
    auditRetentionDays: readRetentionDays("audit_retention_days"),
    accessRetentionDays: readRetentionDays("access_retention_days"),
    counts: {
      auditLogs: db.query("SELECT COUNT(*) AS c FROM audit_logs").get().c,
      accessEvents: db.query("SELECT COUNT(*) AS c FROM access_events").get().c,
      activeSessions: db.query("SELECT COUNT(*) AS c FROM sessions WHERE expires_at >= ?").get(nowIso()).c,
    },
  };
}
function runRetention(user, ip) {
  const auditDays = readRetentionDays("audit_retention_days");
  const accessDays = readRetentionDays("access_retention_days");
  const now = Date.now();
  const auditCutoff = new Date(now - auditDays * 86400000).toISOString();
  const accessCutoff = new Date(now - accessDays * 86400000).toISOString();
  const sessions = db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(nowIso()).changes;
  const accessEvents = db.prepare("DELETE FROM access_events WHERE created_at < ?").run(accessCutoff).changes;
  const audit = purgeAuditPrefix(auditCutoff);
  logAudit({
    user,
    action: "retention_purged",
    entity: "system",
    details: `Removed ${audit.deleted} old audit events, ${accessEvents} old access events and ${sessions} expired sessions.`,
    ip,
  });
  return { auditEventsDeleted: audit.deleted, accessEventsDeleted: accessEvents, expiredSessionsDeleted: sessions };
}

/* ------------------------------------------------------------------ */
/* Route table                                                         */
/* ------------------------------------------------------------------ */
const routes = [];
function route(method, pattern, handler) {
  const keys = [];
  const regex = new RegExp(
    "^" + pattern.replace(/:([a-zA-Z]+)/g, (_, k) => {
      keys.push(k);
      return "([^/]+)";
    }) + "$"
  );
  routes.push({ method, regex, handler, keys });
}

/* ----------------------------- AUTH ------------------------------- */
route("POST", "/api/v1/auth/login", async ({ req, url }) => {
  const body = await readJson(req);
  const email = normEmail(body.email);
  const password = String(body.password || "");
  const ip = clientIp(req);
  if (!email || !password) return fail("Email and password are required.");

  const throttleKey = `${email}|${ip}`;
  if (throttled(throttleKey) || accountThrottled(email)) {
    return fail("Too many failed attempts. Please wait and try again later.", 429);
  }

  const user = db.query("SELECT * FROM users WHERE email = ?").get(email);
  let ok = false;
  if (user) ok = await Bun.password.verify(password, user.password_hash).catch(() => false);
  else await Bun.password.verify(password, DUMMY_HASH).catch(() => false);
  if (!user || !ok) {
    recordFailure(throttleKey);
    recordAccountFailure(email);
    logAudit({ user: null, action: "login_failed", entity: "user", details: `Failed login for ${email}`, ip });
    return fail("Invalid email or password.", 401);
  }
  if (user.status !== "active") {
    logAudit({ user, action: "login_blocked", entity: "user", entityId: user.id, details: "Suspended account tried to log in.", ip });
    return fail("Your account is suspended. Please contact an administrator.", 403);
  }
  loginAttempts.delete(throttleKey);
  accountAttempts.delete(email);
  // Rotate the session: remove any session presented with this request.
  const oldToken = parseCookies(req)[SESSION_COOKIE];
  if (oldToken) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(oldToken));
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(nowIso());
  const token = createSession(user.id);
  logAudit({ user, action: "login", entity: "user", entityId: user.id, details: "Signed in.", ip });
  return json({ user: publicUser(user) }, 200, { "Set-Cookie": sessionCookie(req, token, SESSION_DAYS * 86400) });
});

route("POST", "/api/v1/auth/demo-login", async ({ req, url }) => {
  const ip = clientIp(req);
  if (!DEMO_LOGIN_ENABLED) {
    logAudit({ user: null, action: "demo_login_blocked", entity: "user", details: "Demo login attempted while disabled.", ip });
    return fail("Demo login is disabled.", 403);
  }
  const body = await readJson(req);
  const role = String(body.role || "").toLowerCase();
  const roleMap = {
    admin: "admin@meditrace.in",
    administrator: "admin@meditrace.in",
    doctor: "dr.mehta@meditrace.in",
    patient: "patient@meditrace.in",
    reviewer: "reviewer@meditrace.in",
  };
  const email = roleMap[role];
  if (!email) return fail("Invalid demo role.", 400);
  const user = db.query("SELECT * FROM users WHERE email = ?").get(email);
  if (!user || user.status !== "active") return fail("Demo account unavailable.", 404);
  const oldToken = parseCookies(req)[SESSION_COOKIE];
  if (oldToken) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(oldToken));
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(nowIso());
  const token = createSession(user.id);
  logAudit({ user, action: "demo_login", entity: "user", entityId: user.id, details: `Demo login as ${role}.`, ip });
  return json({ user: publicUser(user) }, 200, { "Set-Cookie": sessionCookie(req, token, SESSION_DAYS * 86400) });
});

route("POST", "/api/v1/auth/register", async ({ req }) => {
  const body = await readJson(req);
  const name = clean(body.name, 120);
  const email = normEmail(body.email);
  const phone = clean(body.phone, 30);
  const password = String(body.password || "");
  const dob = clean(body.dob, 10);
  const guardian_name = clean(body.guardian_name, 120);
  const guardian_relation = clean(body.guardian_relation, 60);
  const guardian_contact = clean(body.guardian_contact, 120);
  const consent = body.consent && typeof body.consent === "object" && !Array.isArray(body.consent) ? body.consent : null;
  const noticeVersion = clean(body.notice_version, 40);
  const at = nowIso();
  if (name.length < 2) return fail("Please enter your full name.");
  if (!isEmail(email)) return fail("Please enter a valid email address.");
  if (password.length < 8) return fail("Password must be at least 8 characters long.");
  if (dob && !isDate(dob)) return fail("Date of birth must use the YYYY-MM-DD format.");
  if (dob && dob > at.slice(0, 10)) return fail("Date of birth cannot be in the future.");
  if (!consent || typeof consent.care_sharing !== "boolean" || typeof consent.data_processing !== "boolean") {
    return fail("Please record your explicit choice for each consent purpose.");
  }
  if (consent.data_processing !== true) return fail("Consent to service data processing is required to create an account.");
  if (noticeVersion !== CONSENT_NOTICE_VERSION) return fail("The privacy notice has changed. Refresh the page and review the current notice.", 409);
  const minor = !!dob && isMinorDob(dob);
  if (minor && (!guardian_name || !guardian_relation || !guardian_contact)) {
    return fail("For a patient under 18, guardian name, relation and contact are required.");
  }
  if (db.query("SELECT id FROM users WHERE email = ?").get(email)) return fail("An account with this email already exists.", 409);

  const hash = await Bun.password.hash(password, { algorithm: "bcrypt", cost: 10 });
  const source = minor ? "guardian_registration" : "self_registration";
  const created = db.transaction(() => {
    const uid = db
      .prepare("INSERT INTO users (name, email, password_hash, role, status, phone, specialization, created_at) VALUES (?, ?, ?, 'patient', 'active', ?, '', ?)")
      .run(name, email, hash, phone, at).lastInsertRowid;
    const pid = db
      .prepare("INSERT INTO patients (full_name, dob, phone, guardian_name, guardian_relation, guardian_contact, user_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)")
      .run(name, dob, phone, minor ? guardian_name : "", minor ? guardian_relation : "", minor ? guardian_contact : "", uid, at).lastInsertRowid;
    ensureConsentDefaults(pid, uid, at, {
      source,
      actorName: minor ? guardian_name : name,
      noticeVersion,
      grants: { care_sharing: consent.care_sharing, data_processing: true },
    });
    return { uid, pid };
  })();
  const user = db.query("SELECT * FROM users WHERE id = ?").get(created.uid);
  const ip = clientIp(req);
  logAudit({
    user,
    action: "patient_registered",
    entity: "user",
    entityId: user.id,
    details: `Patient self-registered (consent notice ${noticeVersion}, source ${source}${minor ? ", guardian recorded" : ""}).`,
    ip,
  });
  const token = createSession(user.id);
  return json({ user: publicUser(user) }, 201, { "Set-Cookie": sessionCookie(req, token, SESSION_DAYS * 86400) });
});

route("POST", "/api/v1/auth/logout", ({ req, user }) => {
  if (user) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(user.sessionId);
    logAudit({ user, action: "logout", entity: "user", entityId: user.id, details: "Signed out.", ip: clientIp(req) });
  }
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(req, "", 0) });
});

route("GET", "/api/v1/auth/me", ({ user }) => {
  // Returns a null user instead of an error so the initial page load stays clean.
  if (!user) return json({ user: null, demoMode, demoLoginEnabled: DEMO_LOGIN_ENABLED, privacyNoticeVersion: CONSENT_NOTICE_VERSION });
  return json({ user: publicUser(user), demoMode, demoLoginEnabled: DEMO_LOGIN_ENABLED, privacyNoticeVersion: CONSENT_NOTICE_VERSION });
});

route("PATCH", "/api/v1/auth/profile", async ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  const body = await readJson(req);
  const name = clean(body.name, 120);
  const phone = clean(body.phone, 30);
  if (name.length < 2) return fail("Please enter your full name.");
  db.prepare("UPDATE users SET name = ?, phone = ? WHERE id = ?").run(name, phone, user.id);
  // Keep the linked patient record name in sync with the account name.
  if (user.role === "patient") db.prepare("UPDATE patients SET full_name = ? WHERE user_id = ?").run(name, user.id);
  logAudit({ user, action: "profile_updated", entity: "user", entityId: user.id, details: "Updated own profile details.", ip: clientIp(req) });
  const fresh = db.query("SELECT * FROM users WHERE id = ?").get(user.id);
  return json({ user: publicUser(fresh) });
});

route("POST", "/api/v1/auth/password", async ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  const body = await readJson(req);
  const current = String(body.current_password || "");
  const next = String(body.new_password || "");
  if (next.length < 8) return fail("New password must be at least 8 characters long.");
  if (next === current) return fail("The new password must be different from the current password.");
  const row = db.query("SELECT password_hash FROM users WHERE id = ?").get(user.id);
  const ok = await Bun.password.verify(current, row.password_hash).catch(() => false);
  if (!ok) return fail("Current password is incorrect.", 400);
  const hash = await Bun.password.hash(next, { algorithm: "bcrypt", cost: 10 });
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, user.id);
  // Keep the current session, revoke every other session.
  db.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").run(user.id, user.sessionId);
  logAudit({ user, action: "password_changed", entity: "user", entityId: user.id, details: "Changed own password; other sessions were revoked.", ip: clientIp(req) });
  return json({ ok: true });
});

/* --------------------------- DASHBOARD ---------------------------- */
route("GET", "/api/v1/dashboard", ({ user }) => {
  if (!user) return fail("Not signed in.", 401);
  const result = { role: user.role, counts: {}, docsByStatus: {}, usersByRole: {}, activity: [] };

  const byStatus = () => {
    const rows = db.query("SELECT status, COUNT(*) AS c FROM documents GROUP BY status").all();
    return { pending: 0, approved: 0, rejected: 0, ...Object.fromEntries(rows.map((r) => [r.status, r.c])) };
  };

  if (user.role === "admin") {
    const totalUsers = db.query("SELECT COUNT(*) AS c FROM users").get().c;
    const activeUsers = db.query("SELECT COUNT(*) AS c FROM users WHERE status = 'active'").get().c;
    const suspended = totalUsers - activeUsers;
    const roleRows = db.query("SELECT role, COUNT(*) AS c FROM users GROUP BY role").all();
    const usersByRole = { admin: 0, doctor: 0, reviewer: 0, patient: 0 };
    for (const r of roleRows) usersByRole[r.role] = r.c;
    result.counts = {
      totalUsers, activeUsers, suspended,
      patients: db.query("SELECT COUNT(*) AS c FROM patients").get().c,
      records: db.query("SELECT COUNT(*) AS c FROM records").get().c,
    };
    result.usersByRole = usersByRole;
    result.docsByStatus = byStatus();
    result.activity = db.query("SELECT id, actor_name, actor_role, action, details, created_at FROM audit_logs ORDER BY id DESC LIMIT 8").all();
  } else if (user.role === "doctor") {
    // Patients who withdrew care-sharing consent are excluded from every
    // dashboard count and list, not only from the detail endpoints.
    const shared = "NOT EXISTS (SELECT 1 FROM consents c WHERE c.patient_id = x.patient_id AND c.consent_type = 'care_sharing' AND c.granted = 0)";
    const myPatients = db.query(`SELECT COUNT(*) AS c FROM patient_doctors x WHERE x.doctor_id = ? AND ${shared}`).get(user.id).c;
    result.counts = {
      myPatients,
      records: db.query(`SELECT COUNT(*) AS c FROM records x WHERE x.patient_id IN (SELECT patient_id FROM patient_doctors WHERE doctor_id = ?) AND ${shared}`).get(user.id).c,
      pendingDocs: db.query(`SELECT COUNT(*) AS c FROM documents x WHERE x.status = 'pending' AND x.patient_id IN (SELECT patient_id FROM patient_doctors WHERE doctor_id = ?) AND ${shared}`).get(user.id).c,
      approvedDocs: db.query(`SELECT COUNT(*) AS c FROM documents x WHERE x.status = 'approved' AND x.patient_id IN (SELECT patient_id FROM patient_doctors WHERE doctor_id = ?) AND ${shared}`).get(user.id).c,
    };
    result.docsByStatus = (() => {
      const rows = db.query(`SELECT x.status, COUNT(*) AS c FROM documents x WHERE x.patient_id IN (SELECT patient_id FROM patient_doctors WHERE doctor_id = ?) AND ${shared} GROUP BY x.status`).all(user.id);
      return { pending: 0, approved: 0, rejected: 0, ...Object.fromEntries(rows.map((r) => [r.status, r.c])) };
    })();
    result.recentPatients = db.query(
      `SELECT p.id, p.full_name, p.gender, p.dob, p.blood_group, p.created_at,
              (SELECT COUNT(*) FROM records r WHERE r.patient_id = p.id) AS record_count
       FROM patients p JOIN patient_doctors pd ON pd.patient_id = p.id
       WHERE pd.doctor_id = ? AND NOT EXISTS (SELECT 1 FROM consents c WHERE c.patient_id = p.id AND c.consent_type = 'care_sharing' AND c.granted = 0)
       ORDER BY p.created_at DESC LIMIT 5`
    ).all(user.id);
    result.dueDocuments = db.query(
      `SELECT d.id, d.title, d.doc_type, d.status, d.created_at, p.full_name AS patient_name
       FROM documents d JOIN patients p ON p.id = d.patient_id
       JOIN patient_doctors pd ON pd.patient_id = p.id
       WHERE pd.doctor_id = ? AND d.status = 'pending'
         AND NOT EXISTS (SELECT 1 FROM consents c WHERE c.patient_id = d.patient_id AND c.consent_type = 'care_sharing' AND c.granted = 0)
       ORDER BY d.created_at DESC LIMIT 5`
    ).all(user.id);
    result.activity = db.query("SELECT id, actor_name, actor_role, action, details, created_at FROM audit_logs WHERE user_id = ? ORDER BY id DESC LIMIT 6").all(user.id);
  } else if (user.role === "reviewer") {
    result.docsByStatus = byStatus();
    result.counts = {
      pending: result.docsByStatus.pending,
      approvedByMe: db.query("SELECT COUNT(*) AS c FROM documents WHERE reviewer_id = ? AND status = 'approved'").get(user.id).c,
      rejectedByMe: db.query("SELECT COUNT(*) AS c FROM documents WHERE reviewer_id = ? AND status = 'rejected'").get(user.id).c,
      totalDocs: db.query("SELECT COUNT(*) AS c FROM documents").get().c,
    };
    result.pendingDocs = db.query(
      `SELECT d.id, d.title, d.doc_type, d.file_name, d.size, d.created_at, p.full_name AS patient_name, u.name AS uploader_name
       FROM documents d JOIN patients p ON p.id = d.patient_id LEFT JOIN users u ON u.id = d.uploaded_by
       WHERE d.status = 'pending' ORDER BY d.created_at ASC LIMIT 6`
    ).all();
    result.activity = db.query("SELECT id, actor_name, actor_role, action, details, created_at FROM audit_logs WHERE user_id = ? ORDER BY id DESC LIMIT 6").all(user.id);
  } else if (user.role === "patient") {
    const p = db.query("SELECT * FROM patients WHERE user_id = ?").get(user.id);
    if (p) {
      result.patient = p;
      result.consents = listConsents(p.id);
      result.doctors = db.query(
        `SELECT u.id, u.name, u.specialization FROM patient_doctors pd JOIN users u ON u.id = pd.doctor_id WHERE pd.patient_id = ?`
      ).all(p.id);
      result.recentRecords = db.query(
        `SELECT r.id, r.title, r.visit_date, r.diagnosis, r.notes, u.name AS doctor_name
         FROM records r JOIN users u ON u.id = r.doctor_id WHERE r.patient_id = ? ORDER BY r.visit_date DESC, r.id DESC LIMIT 5`
      ).all(p.id);
      const docs = db.query(
        `SELECT d.id, d.title, d.doc_type, d.file_name, d.mime, d.size, d.status, d.review_notes, d.reviewed_at, d.created_at, rv.name AS reviewer_name
         FROM documents d LEFT JOIN users rv ON rv.id = d.reviewer_id WHERE d.patient_id = ? ORDER BY d.created_at DESC LIMIT 5`
      ).all(p.id);
      result.recentDocuments = docs;
      result.counts = {
        records: db.query("SELECT COUNT(*) AS c FROM records WHERE patient_id = ?").get(p.id).c,
        documents: db.query("SELECT COUNT(*) AS c FROM documents WHERE patient_id = ?").get(p.id).c,
        pending: db.query("SELECT COUNT(*) AS c FROM documents WHERE patient_id = ? AND status = 'pending'").get(p.id).c,
        approved: db.query("SELECT COUNT(*) AS c FROM documents WHERE patient_id = ? AND status = 'approved'").get(p.id).c,
      };
      result.docsByStatus = (() => {
        const rows = db.query("SELECT status, COUNT(*) AS c FROM documents WHERE patient_id = ? GROUP BY status").all(p.id);
        return { pending: 0, approved: 0, rejected: 0, ...Object.fromEntries(rows.map((r) => [r.status, r.c])) };
      })();
    } else {
      result.counts = { records: 0, documents: 0, pending: 0, approved: 0 };
      result.docsByStatus = { pending: 0, approved: 0, rejected: 0 };
    }
    result.activity = db.query("SELECT id, actor_name, actor_role, action, details, created_at FROM audit_logs WHERE user_id = ? ORDER BY id DESC LIMIT 6").all(user.id);
  }
  return json(result);
});

/* --------------------------- PRIVACY ------------------------------ */
route("GET", "/api/v1/privacy", ({ user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "patient") return fail("Privacy controls are available to patients only.", 403);
  const p = db.query("SELECT * FROM patients WHERE user_id = ?").get(user.id);
  if (!p) return json({ consents: [], consentHistory: [], requests: [], accessEvents: [], hasRecord: false });
  const accessEvents = db.query(
    "SELECT id, actor_name, actor_role, action, entity, entity_id, details, created_at FROM access_events WHERE patient_id = ? ORDER BY id DESC LIMIT 50"
  ).all(p.id);
  return json({
    hasRecord: true,
    patientId: p.id,
    isMinor: isMinorDob(p.dob),
    guardian: { name: p.guardian_name || "", relation: p.guardian_relation || "", contact: p.guardian_contact || "" },
    privacyNoticeVersion: CONSENT_NOTICE_VERSION,
    consents: listConsents(p.id),
    consentHistory: listConsentHistory(p.id, 50),
    requests: db.query("SELECT * FROM data_requests WHERE patient_id = ? ORDER BY id DESC LIMIT 50").all(p.id),
    accessEvents,
  });
});

route("PATCH", "/api/v1/privacy/consent", async ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "patient") return fail("Only patients can change their consent choices.", 403);
  const p = db.query("SELECT id FROM patients WHERE user_id = ?").get(user.id);
  if (!p) return fail("No linked health record was found for this account.", 404);
  const body = await readJson(req);
  const type = String(body.type || "");
  if (!CONSENT_TYPES.includes(type)) return fail("Please choose a valid consent type.");
  if (typeof body.granted !== "boolean") return fail("Please choose granted or withdrawn.");
  if (body.notice_version !== undefined && String(body.notice_version) !== CONSENT_NOTICE_VERSION) {
    return fail("The privacy notice has changed. Refresh the page and review the current notice.", 409);
  }
  const patient = db.query("SELECT * FROM patients WHERE id = ?").get(p.id);
  const minor = isMinorDob(patient.dob);
  if (minor && body.guardian_confirmed !== true) {
    return fail("This patient is under 18. A parent or guardian must confirm this consent change.", 403);
  }
  const granted = body.granted;
  const reason = clean(body.reason, 300);
  const source = minor ? "guardian_portal" : "patient_portal";
  recordConsentChange({
    patientId: p.id,
    type,
    granted,
    userId: user.id,
    actorName: minor ? `${patient.guardian_name || "Guardian"} (guardian of ${user.name})` : user.name,
    source,
    noticeVersion: CONSENT_NOTICE_VERSION,
    reason,
  });
  logAudit({
    user,
    action: "consent_updated",
    entity: "patient",
    entityId: p.id,
    details: `Consent "${type === "care_sharing" ? "Share with care team" : "Service data processing"}" ${granted ? "granted" : "withdrawn"} (notice ${CONSENT_NOTICE_VERSION}${minor ? ", guardian confirmed" : ""}${reason ? `, reason: ${reason}` : ""}).`,
    ip: clientIp(req),
  });
  if (type === "care_sharing") markSummariesStale(p.id);
  return json({ consents: listConsents(p.id), consentHistory: listConsentHistory(p.id, 50) });
});

route("GET", "/api/v1/privacy/export", ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "patient") return fail("Data export is available to patients only.", 403);
  const p = db.query("SELECT id, full_name, dob, gender, blood_group, phone, address, emergency_contact, guardian_name, guardian_relation, guardian_contact, created_at FROM patients WHERE user_id = ?").get(user.id);
  if (!p) return fail("No linked health record was found for this account.", 404);
  const doctors = db.query(
    "SELECT u.name, u.specialization FROM patient_doctors pd JOIN users u ON u.id = pd.doctor_id WHERE pd.patient_id = ?"
  ).all(p.id);
  const records = db.query(
    "SELECT r.id, r.title, r.visit_date, r.diagnosis, r.notes, u.name AS doctor_name, r.created_at, r.updated_at FROM records r JOIN users u ON u.id = r.doctor_id WHERE r.patient_id = ? ORDER BY r.visit_date ASC"
  ).all(p.id);
  const documents = db.query(
    `SELECT d.id, d.title, d.doc_type, d.file_name, d.mime, d.size, d.status, d.review_notes, d.reviewed_at, d.created_at, u.name AS uploader_name, rv.name AS reviewer_name
     FROM documents d LEFT JOIN users u ON u.id = d.uploaded_by LEFT JOIN users rv ON rv.id = d.reviewer_id WHERE d.patient_id = ? ORDER BY d.created_at ASC`
  ).all(p.id);
  const accessEvents = db.query(
    "SELECT actor_name, actor_role, action, details, created_at FROM access_events WHERE patient_id = ? ORDER BY id ASC"
  ).all(p.id);
  const payload = {
    exportedAt: nowIso(),
    notice: "This file contains your personal health record metadata. Document files are available from your MediTrace documents page.",
    privacyNoticeVersion: CONSENT_NOTICE_VERSION,
    patient: p,
    consents: listConsents(p.id),
    consentHistory: listConsentHistory(p.id, 500),
    dataRequests: db.query("SELECT id, request_type, target, description, status, resolution, created_at, handled_at FROM data_requests WHERE patient_id = ? ORDER BY id ASC").all(p.id),
    careTeam: doctors,
    records,
    documents,
    accessHistory: accessEvents,
  };
  logAudit({ user, action: "data_exported", entity: "patient", entityId: p.id, details: "Patient exported a copy of their own health record data.", ip: clientIp(req) });
  return new Response(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="meditrace-record-${String(p.id).padStart(4, "0")}.json"`,
      "Cache-Control": "no-store",
    },
  });
});

/* --------------- PATIENT DATA REQUESTS (correction / erasure) ------- */
route("POST", "/api/v1/privacy/requests", async ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "patient") return fail("Only patients can raise their own data requests.", 403);
  const p = db.query("SELECT id FROM patients WHERE user_id = ?").get(user.id);
  if (!p) return fail("No linked health record was found for this account.", 404);
  const body = await readJson(req);
  const type = String(body.request_type || "");
  const target = clean(body.target, 200);
  const description = clean(body.description, 2000);
  if (!["correction", "erasure", "export"].includes(type)) return fail("Please choose correction, erasure or export.");
  if (description.length < 5) return fail("Please describe your request in a few words.");
  const openCount = db.query("SELECT COUNT(*) AS c FROM data_requests WHERE patient_id = ? AND status IN ('open','in_review')").get(p.id).c;
  if (openCount >= 10) return fail("You already have 10 open requests. Please wait for the clinic to respond to them.", 429);
  const at = nowIso();
  const id = db.prepare(
    `INSERT INTO data_requests (patient_id, requested_by, request_type, target, description, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`
  ).run(p.id, user.id, type, target, description, at, at).lastInsertRowid;
  logAudit({ user, action: "data_request_created", entity: "patient", entityId: p.id, details: `Raised a data ${type} request (#${id}).`, ip: clientIp(req) });
  return json({ request: db.query("SELECT * FROM data_requests WHERE id = ?").get(id) }, 201);
});

route("GET", "/api/v1/privacy/requests", ({ user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "patient") return fail("Only patients can view their own data requests.", 403);
  const p = db.query("SELECT id FROM patients WHERE user_id = ?").get(user.id);
  if (!p) return json({ requests: [] });
  return json({ requests: db.query("SELECT * FROM data_requests WHERE patient_id = ? ORDER BY id DESC").all(p.id) });
});

route("GET", "/api/v1/admin/requests", ({ user, url }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "admin") return fail("Only administrators can manage data requests.", 403);
  const status = url.searchParams.get("status");
  const base = `SELECT r.*, p.full_name AS patient_name, u.name AS requester_name, h.name AS handler_name
    FROM data_requests r JOIN patients p ON p.id = r.patient_id
    LEFT JOIN users u ON u.id = r.requested_by LEFT JOIN users h ON h.id = r.handled_by`;
  const rows = ["open", "in_review", "approved", "rejected"].includes(status)
    ? db.query(base + " WHERE r.status = ? ORDER BY r.id DESC").all(status)
    : db.query(base + " ORDER BY r.id DESC LIMIT 500").all();
  return json({ requests: rows });
});

route("PATCH", "/api/v1/admin/requests/:id", async ({ req, user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "admin") return fail("Only administrators can resolve data requests.", 403);
  const id = Number(params.id);
  const request = db.query("SELECT * FROM data_requests WHERE id = ?").get(id);
  if (!request) return fail("Request not found.", 404);
  const body = await readJson(req);
  const status = String(body.status || "");
  const resolution = body.resolution !== undefined ? clean(body.resolution, 2000) : request.resolution;
  if (!["open", "in_review", "approved", "rejected"].includes(status)) return fail("Please choose a valid request status.");
  if ((status === "approved" || status === "rejected") && resolution.length < 3) return fail("Please add a short resolution note.");
  const at = nowIso();
  const resolved = status === "approved" || status === "rejected";
  db.prepare("UPDATE data_requests SET status = ?, resolution = ?, handled_by = ?, handled_at = ?, updated_at = ? WHERE id = ?")
    .run(status, resolution, resolved || status === "in_review" ? user.id : null, resolved ? at : null, at, id);
  logAudit({ user, action: "data_request_updated", entity: "patient", entityId: request.patient_id, details: `Data request #${id} marked ${status}.`, ip: clientIp(req) });
  return json({ request: db.query("SELECT * FROM data_requests WHERE id = ?").get(id) });
});

/* ----------------------------- USERS ------------------------------ */
route("GET", "/api/v1/users", ({ user, url }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "admin") return fail("Only administrators can manage users.", 403);
  const role = url.searchParams.get("role");
  let rows;
  if (role && ROLES.includes(role)) {
    rows = db.query("SELECT id, name, email, role, status, phone, specialization, created_at FROM users WHERE role = ? ORDER BY name COLLATE NOCASE").all(role);
  } else {
    rows = db.query("SELECT id, name, email, role, status, phone, specialization, created_at FROM users ORDER BY name COLLATE NOCASE").all();
  }
  return json({ users: rows });
});

route("GET", "/api/v1/doctors", ({ user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (!["admin", "doctor"].includes(user.role)) return fail("Not allowed.", 403);
  const rows = db.query("SELECT id, name, email, specialization FROM users WHERE role = 'doctor' AND status = 'active' ORDER BY name COLLATE NOCASE").all();
  return json({ doctors: rows });
});

route("POST", "/api/v1/users", async ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "admin") return fail("Only administrators can create users.", 403);
  const body = await readJson(req);
  const name = clean(body.name, 120);
  const email = normEmail(body.email);
  const password = String(body.password || "");
  const role = String(body.role || "");
  const phone = clean(body.phone, 30);
  const specialization = clean(body.specialization, 80);
  if (name.length < 2) return fail("Name is required.");
  if (!isEmail(email)) return fail("A valid email address is required.");
  if (password.length < 8) return fail("Password must be at least 8 characters long.");
  if (!ROLES.includes(role)) return fail("Please select a valid role.");
  if (role === "doctor" && specialization.length < 2) return fail("Specialization is required for doctors.");
  if (db.query("SELECT id FROM users WHERE email = ?").get(email)) return fail("A user with this email already exists.", 409);

  const hash = await Bun.password.hash(password, { algorithm: "bcrypt", cost: 10 });
  const id = db
    .prepare("INSERT INTO users (name, email, password_hash, role, status, phone, specialization, created_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)")
    .run(name, email, hash, role, phone, role === "doctor" ? specialization : "", nowIso()).lastInsertRowid;
  logAudit({ user, action: "user_created", entity: "user", entityId: id, details: `Created ${role} account for ${name} (${email}).`, ip: clientIp(req) });
  const fresh = db.query("SELECT id, name, email, role, status, phone, specialization, created_at FROM users WHERE id = ?").get(id);
  return json({ user: fresh }, 201);
});

route("PATCH", "/api/v1/users/:id", async ({ req, user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "admin") return fail("Only administrators can change users.", 403);
  const id = Number(params.id);
  const target = db.query("SELECT * FROM users WHERE id = ?").get(id);
  if (!target) return fail("User not found.", 404);
  const body = await readJson(req);

  const name = body.name !== undefined ? clean(body.name, 120) : target.name;
  const phone = body.phone !== undefined ? clean(body.phone, 30) : target.phone;
  const role = body.role !== undefined ? String(body.role) : target.role;
  const status = body.status !== undefined ? String(body.status) : target.status;
  const specialization = body.specialization !== undefined ? clean(body.specialization, 80) : target.specialization;
  const password = body.password !== undefined ? String(body.password) : "";

  if (name.length < 2) return fail("Name is required.");
  if (!ROLES.includes(role)) return fail("Invalid role.");
  if (!["active", "suspended"].includes(status)) return fail("Invalid status.");
  if (id === user.id && (role !== target.role || status !== target.status)) {
    return fail("You cannot change your own role or account status.");
  }
  if (role === "doctor" && specialization.length < 2) return fail("Specialization is required for doctors.");
  if (password && password.length < 8) return fail("New password must be at least 8 characters long.");

  let hash = target.password_hash;
  if (password) hash = await Bun.password.hash(password, { algorithm: "bcrypt", cost: 10 });
  db.prepare("UPDATE users SET name = ?, phone = ?, role = ?, status = ?, specialization = ?, password_hash = ? WHERE id = ?")
    .run(name, phone, role, status, role === "doctor" ? specialization : "", hash, id);
  // Keep a linked patient record name in sync with the account name.
  if (role === "patient") db.prepare("UPDATE patients SET full_name = ? WHERE user_id = ?").run(name, id);

  if (status === "suspended" || role !== target.role || password) revokeAllSessions(id);
  const changes = [];
  if (name !== target.name) changes.push("name");
  if (phone !== target.phone) changes.push("phone");
  if (role !== target.role) changes.push(`role: ${target.role} → ${role}`);
  if (status !== target.status) changes.push(`status: ${target.status} → ${status}`);
  if (specialization !== target.specialization) changes.push("specialization");
  if (password) changes.push("password reset");
  if (changes.length === 0) return json({ user: { ...target, password_hash: undefined } });
  logAudit({ user, action: "user_updated", entity: "user", entityId: id, details: `Updated ${target.name}: ${changes.join(", ")}.`, ip: clientIp(req) });
  const fresh = db.query("SELECT id, name, email, role, status, phone, specialization, created_at FROM users WHERE id = ?").get(id);
  return json({ user: fresh });
});

/* ---------------------------- PATIENTS ---------------------------- */
const patientSelect = `
  SELECT p.*, u.email AS linked_email,
    (SELECT COUNT(*) FROM records r WHERE r.patient_id = p.id) AS record_count,
    (SELECT COUNT(*) FROM documents d WHERE d.patient_id = p.id) AS doc_count,
    (SELECT GROUP_CONCAT(u2.name, ', ') FROM patient_doctors pd JOIN users u2 ON u2.id = pd.doctor_id WHERE pd.patient_id = p.id) AS doctor_names,
    (SELECT GROUP_CONCAT(pd.doctor_id) FROM patient_doctors pd WHERE pd.patient_id = p.id) AS doctor_id_list
  FROM patients p LEFT JOIN users u ON u.id = p.user_id
`;

function shapePatient(p) {
  if (!p) return p;
  const ids = p.doctor_id_list ? String(p.doctor_id_list).split(",").map(Number) : [];
  return { ...p, doctor_ids: ids, doctor_names: p.doctor_names || "", linked_email: p.linked_email || null, isMinor: isMinorDob(p.dob) };
}

route("GET", "/api/v1/patients", ({ user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role === "admin") {
    return json({ patients: db.query(patientSelect + " ORDER BY p.created_at DESC").all().map(shapePatient) });
  }
  if (user.role === "doctor") {
    const rows = db.query(
      patientSelect +
        ` WHERE p.id IN (SELECT patient_id FROM patient_doctors WHERE doctor_id = ?)
          AND NOT EXISTS (SELECT 1 FROM consents c WHERE c.patient_id = p.id AND c.consent_type = 'care_sharing' AND c.granted = 0)
          ORDER BY p.created_at DESC`
    ).all(user.id);
    return json({ patients: rows.map(shapePatient) });
  }
  if (user.role === "patient") {
    const own = db.query(patientSelect + " WHERE p.user_id = ?").get(user.id);
    return json({ patients: own ? [shapePatient(own)] : [] });
  }
  return fail("You do not have access to the patient directory.", 403);
});

route("POST", "/api/v1/patients", async ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (!["admin", "doctor"].includes(user.role)) return fail("Only administrators and doctors can register patients.", 403);
  const body = await readJson(req);
  const full_name = clean(body.full_name, 120);
  const dob = clean(body.dob, 10);
  const gender = clean(body.gender, 20);
  const blood_group = clean(body.blood_group, 5);
  const phone = clean(body.phone, 30);
  const address = clean(body.address, 300);
  const emergency_contact = clean(body.emergency_contact, 160);
  const guardian_name = clean(body.guardian_name, 120);
  const guardian_relation = clean(body.guardian_relation, 60);
  const guardian_contact = clean(body.guardian_contact, 120);
  if (full_name.length < 2) return fail("Patient name is required.");
  if (dob && !isDate(dob)) return fail("Date of birth must use the YYYY-MM-DD format.");
  if (dob && dob > nowIso().slice(0, 10)) return fail("Date of birth cannot be in the future.");
  if (gender && !["Male", "Female", "Other"].includes(gender)) return fail("Invalid gender value.");
  if (!BLOOD_GROUPS.includes(blood_group)) return fail("Invalid blood group.");
  if (isMinorDob(dob) && (!guardian_name || !guardian_relation || !guardian_contact)) {
    return fail("For a patient under 18, guardian name, relation and contact are required.");
  }

  let doctorIds = [];
  if (user.role === "admin" && Array.isArray(body.doctor_ids)) {
    doctorIds = [...new Set(body.doctor_ids.map(Number).filter(Boolean))];
  } else if (user.role === "doctor") {
    doctorIds = [user.id];
  }
  for (const d of doctorIds) {
    const doc = db.query("SELECT id, role, status FROM users WHERE id = ?").get(d);
    if (!doc || doc.role !== "doctor" || doc.status !== "active") return fail("One of the selected doctors is invalid or inactive.");
  }
  let userId = null;
  if (user.role === "admin" && body.user_id) {
    userId = Number(body.user_id);
    const pu = db.query("SELECT id, role FROM users WHERE id = ?").get(userId);
    if (!pu || pu.role !== "patient") return fail("The linked account must be a patient account.");
    if (db.query("SELECT id FROM patients WHERE user_id = ?").get(userId)) return fail("This patient account is already linked to another record.", 409);
  }

  const id = db.transaction(() => {
    const pid = db
      .prepare("INSERT INTO patients (full_name, dob, gender, blood_group, phone, address, emergency_contact, guardian_name, guardian_relation, guardian_contact, user_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(full_name, dob, gender, blood_group, phone, address, emergency_contact, guardian_name, guardian_relation, guardian_contact, userId, user.id, nowIso()).lastInsertRowid;
    const ins = db.prepare("INSERT OR IGNORE INTO patient_doctors (patient_id, doctor_id) VALUES (?, ?)");
    for (const d of doctorIds) ins.run(pid, d);
    ensureConsentDefaults(pid, user.id, nowIso(), {
      source: "staff_registration",
      actorName: user.name,
      noticeVersion: CONSENT_NOTICE_VERSION,
    });
    return pid;
  })();
  logAudit({ user, action: "patient_created", entity: "patient", entityId: id, details: `Registered patient: ${full_name} (consent notice ${CONSENT_NOTICE_VERSION}, recorded by staff).`, ip: clientIp(req) });
  return json({ patient: shapePatient(db.query(patientSelect + " WHERE p.id = ?").get(id)) }, 201);
});

route("GET", "/api/v1/patients/:id", ({ req, user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  const id = Number(params.id);
  const access = canAccessPatient(user, id);
  if (!access.ok) return fail(access.error, access.status);
  const patient = shapePatient(db.query(patientSelect + " WHERE p.id = ?").get(id));
  const doctors = db.query(
    "SELECT u.id, u.name, u.specialization FROM patient_doctors pd JOIN users u ON u.id = pd.doctor_id WHERE pd.patient_id = ?"
  ).all(id);
  const records = db.query(
    "SELECT r.*, u.name AS doctor_name FROM records r JOIN users u ON u.id = r.doctor_id WHERE r.patient_id = ? ORDER BY r.visit_date DESC, r.id DESC"
  ).all(id);
  const documents = db.query(
    `SELECT d.id, d.patient_id, d.record_id, d.uploaded_by, d.title, d.doc_type, d.file_name, d.mime, d.size, d.status,
            d.review_notes, d.reviewed_at, d.created_at, u.name AS uploader_name, rv.name AS reviewer_name, r.title AS record_title
     FROM documents d LEFT JOIN users u ON u.id = d.uploaded_by LEFT JOIN users rv ON rv.id = d.reviewer_id
     LEFT JOIN records r ON r.id = d.record_id
     WHERE d.patient_id = ? ORDER BY d.created_at DESC`
  ).all(id);
  if (user.role !== "patient") {
    logAccess({ user, patientId: id, action: "viewed_record", entity: "patient", entityId: id, details: `Opened ${patient.full_name}'s health record.` });
  }
  return json({ patient, doctors, records, documents });
});

route("GET", "/api/v1/patients/:id/summary", ({ req, user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  const id = Number(params.id);
  const access = canAccessPatient(user, id);
  if (!access.ok) return fail(access.error, access.status);
  const patient = shapePatient(db.query(patientSelect + " WHERE p.id = ?").get(id));
  const records = db.query(
    "SELECT r.*, u.name AS doctor_name FROM records r JOIN users u ON u.id = r.doctor_id WHERE r.patient_id = ? ORDER BY r.visit_date ASC, r.id ASC"
  ).all(id);
  let docSql = `SELECT d.id, d.patient_id, d.record_id, d.uploaded_by, d.title, d.doc_type, d.file_name, d.mime, d.size, d.status,
            d.sensitivity, d.review_notes, d.reviewed_at, d.created_at, u.name AS uploader_name, rv.name AS reviewer_name, r.title AS record_title
     FROM documents d LEFT JOIN users u ON u.id = d.uploaded_by LEFT JOIN users rv ON rv.id = d.reviewer_id
     LEFT JOIN records r ON r.id = d.record_id
     WHERE d.patient_id = ?`;
  if (user.role === "patient" || user.role === "reviewer") {
    docSql += " AND (d.sensitivity IS NULL OR LOWER(d.sensitivity) != 'high')";
  }
  docSql += " ORDER BY d.created_at ASC";
  const documents = db.query(docSql).all(id);
  const visits = records.length;
  const dates = records.map((r) => r.visit_date).filter(Boolean).sort();
  logAccess({ user, patientId: id, action: "viewed_summary", entity: "patient", entityId: id, details: `Opened ${patient.full_name}'s healthcare summary.` });
  return json({
    patient,
    records,
    documents,
    overview: {
      identity: patient.full_name,
      record_id: `MT-${String(patient.id).padStart(4, "0")}`,
      total_visits: visits,
      first_visit: dates.length ? dates[0] : null,
      latest_visit: dates.length ? dates[dates.length - 1] : null,
    },
  });
});

route("GET", "/api/v1/patients/:id/summaries", ({ user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  const id = Number(params.id);
  const access = canAccessPatient(user, id);
  if (!access.ok) return fail(access.error, access.status);
  const rows = db.query("SELECT * FROM patient_summaries WHERE patient_id = ? ORDER BY version DESC").all(id);
  const summaries = rows.map((r) => {
    let content = null;
    try { content = JSON.parse(r.content_json); } catch { content = null; }
    return {
      id: r.id,
      version: r.version,
      generated_at: r.generated_at,
      generated_by: r.generated_by,
      source_record_ids: safeJsonArray(r.source_record_ids),
      source_document_ids: safeJsonArray(r.source_document_ids),
      status: r.status,
      verified_by: r.verified_by,
      verified_at: r.verified_at,
      stale: !!r.stale,
      content,
    };
  });
  return json({ summaries });
});

route("GET", "/api/v1/patients/:id/summaries/latest", ({ user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  const id = Number(params.id);
  const access = canAccessPatient(user, id);
  if (!access.ok) return fail(access.error, access.status);
  const r = db.query("SELECT * FROM patient_summaries WHERE patient_id = ? ORDER BY version DESC LIMIT 1").get(id);
  if (!r) return fail("No summary found.", 404);
  let content = null;
  try { content = JSON.parse(r.content_json); } catch { content = null; }
  return json({
    summary: {
      id: r.id,
      version: r.version,
      generated_at: r.generated_at,
      generated_by: r.generated_by,
      source_record_ids: safeJsonArray(r.source_record_ids),
      source_document_ids: safeJsonArray(r.source_document_ids),
      status: r.status,
      verified_by: r.verified_by,
      verified_at: r.verified_at,
      stale: !!r.stale,
      content,
    },
  });
});

route("POST", "/api/v1/patients/:id/summaries/generate", async ({ req, user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  const id = Number(params.id);
  const access = canAccessPatient(user, id);
  if (!access.ok) return fail(access.error, access.status);
  const body = await readJson(req).catch(() => ({}));
  const force = body && body.force === true;

  // Current accessible sources.
  const records = db.query("SELECT id FROM records WHERE patient_id = ?").all(id);
  const recordIds = records.map((r) => r.id);
  let docSql = "SELECT id FROM documents WHERE patient_id = ? AND (sensitivity IS NULL OR LOWER(sensitivity) != 'high')";
  const docRows = db.query(docSql).all(id);
  const docIds = docRows.map((d) => d.id);
  const vrRows = db.query("SELECT id FROM voice_notes WHERE patient_id = ? AND mode = 'patient_report'").all(id);
  const vrIds = vrRows.map((r) => r.id);
  const sourceHash = createHash("sha256").update(JSON.stringify({ records: recordIds, docs: docIds, voiceReports: vrIds })).digest("hex");

  if (!force) {
    const latest = db.query("SELECT * FROM patient_summaries WHERE patient_id = ? ORDER BY version DESC LIMIT 1").get(id);
    if (latest && latest.source_hash === sourceHash && !latest.stale) {
      let content = null;
      try { content = JSON.parse(latest.content_json); } catch { content = null; }
      return json({
        summary: {
          id: latest.id,
          version: latest.version,
          generated_at: latest.generated_at,
          generated_by: latest.generated_by,
          source_record_ids: safeJsonArray(latest.source_record_ids),
          source_document_ids: safeJsonArray(latest.source_document_ids),
          status: latest.status,
          verified_by: latest.verified_by,
          verified_at: latest.verified_at,
          stale: !!latest.stale,
          content,
        },
        duplicate: true,
      });
    }
  }

  const aiDir = join(import.meta.dir, "ai-service");
  const cookie = req.headers.get("cookie") || "";
  const csrfToken = parseCookies(req)[CSRF_COOKIE] || "";
  const child = Bun.spawn(["python", "-m", "services.summary_cli"], {
    cwd: aiDir,
    env: {
      ...process.env,
      PATIENT_ID: String(id),
      MEDITRACE_BASE_URL: `http://127.0.0.1:${PORT}`,
      MEDITRACE_COOKIE: cookie,
      MEDITRACE_CSRF: csrfToken,
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  const timer = setTimeout(() => {
    try { child.kill(); } catch {}
  }, 180000);

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  clearTimeout(timer);

  if (exitCode !== 0) {
    logAudit({ user, action: "summary_generation_failed", entity: "patient", entityId: id, details: "Healthcare summary generation failed.", ip: clientIp(req) });
    return fail("Healthcare summary generation failed.", 500);
  }

  let generated;
  try {
    generated = JSON.parse(stdout);
  } catch {
    logAudit({ user, action: "summary_generation_failed", entity: "patient", entityId: id, details: "Invalid summary response.", ip: clientIp(req) });
    return fail("Invalid summary response.", 500);
  }
  if (generated && generated.error) {
    return fail(String(generated.error), 502);
  }

  const versionRow = db.query("SELECT COALESCE(MAX(version), 0) + 1 AS v FROM patient_summaries WHERE patient_id = ?").get(id);
  const version = versionRow.v;
  const now = nowIso();
  const result = db.prepare(
    `INSERT INTO patient_summaries (patient_id, version, content_json, generated_at, generated_by, source_record_ids, source_document_ids, source_hash, status, stale, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unverified', 0, ?)`
  ).run(
    id,
    version,
    JSON.stringify(generated),
    generated.generated_at || now,
    user.id,
    JSON.stringify(recordIds),
    JSON.stringify(docIds),
    sourceHash,
    now
  );
  const summaryId = result.lastInsertRowid;
  logAudit({ user, action: "summary_generated", entity: "patient", entityId: id, details: `Generated healthcare summary version ${version}.`, ip: clientIp(req) });
  return json({
    summary: {
      id: summaryId,
      version,
      generated_at: generated.generated_at || now,
      generated_by: user.id,
      source_record_ids: recordIds,
      source_document_ids: docIds,
      status: "unverified",
      verified_by: null,
      verified_at: null,
      stale: false,
      content: generated,
    },
    duplicate: false,
  });
});

route("POST", "/api/v1/patients/:id/summaries/:summaryId/verify", async ({ req, user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "doctor") return fail("Only treating doctors can verify clinical summaries.", 403);
  const id = Number(params.id);
  const summaryId = Number(params.summaryId);
  const access = canAccessPatient(user, id);
  if (!access.ok) return fail(access.error, access.status);
  // Explicitly require assignment + care-sharing consent (canAccessPatient already enforces for doctors).
  if (!isDoctorAssigned(id, user.id)) return fail("You are not assigned to this patient.", 403);
  if (!hasConsent(id, "care_sharing")) return fail("This patient has withdrawn consent to share their record with the care team.", 403);
  const row = db.query("SELECT * FROM patient_summaries WHERE id = ? AND patient_id = ?").get(summaryId, id);
  if (!row) return fail("Summary not found.", 404);
  if (row.stale) return fail("This summary is stale. Regenerate it before verifying.", 409);
  const now = nowIso();
  db.prepare("UPDATE patient_summaries SET status = 'verified', verified_by = ?, verified_at = ?, stale = 0 WHERE id = ?").run(user.id, now, summaryId);
  logAudit({ user, action: "summary_verified", entity: "patient", entityId: id, details: `Verified healthcare summary version ${row.version}.`, ip: clientIp(req) });
  return json({ ok: true });
});

route("POST", "/api/v1/voice/dictate", async ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "doctor") return fail("Only doctors can use clinical dictation.", 403);
  const body = await readJson(req).catch(() => ({}));
  const patientId = Number(body?.patient_id);
  const language = String(body?.language || "en").slice(0, 8);
  const transcript = String(body?.transcript || "").slice(0, 20000);
  if (!patientId) return fail("Patient is required.");
  if (!transcript.trim()) return fail("Transcript is required.");
  const access = canAccessPatient(user, patientId);
  if (!access.ok) return fail(access.error, access.status);
  const aiDir = join(import.meta.dir, "ai-service");
  const cookie = req.headers.get("cookie") || "";
  const csrfToken = parseCookies(req)[CSRF_COOKIE] || "";
  const child = Bun.spawn(["python", "-m", "services.voice_cli"], {
    cwd: aiDir,
    env: { ...process.env, VOICE_MODE: "dictate", VOICE_LANGUAGE: language, VOICE_TRANSCRIPT: transcript, PATIENT_ID: String(patientId), MEDITRACE_BASE_URL: `http://127.0.0.1:${PORT}`, MEDITRACE_COOKIE: cookie, MEDITRACE_CSRF: csrfToken },
    stdout: "pipe", stderr: "pipe",
  });
  const timer = setTimeout(() => { try { child.kill(); } catch {} }, 120000);
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  clearTimeout(timer);
  if (exitCode !== 0) return fail("Voice dictation failed.", 500);
  let result; try { result = JSON.parse(stdout); } catch { return fail("Invalid voice response.", 500); }
  if (result && result.error) return fail(String(result.error), 502);
  // persist
  const now = nowIso();
  db.prepare(`INSERT INTO voice_notes (patient_id, user_id, role, mode, language, transcript, structured_json, status, created_at) VALUES (?, ?, 'doctor', 'dictation', ?, ?, ?, 'draft', ?)`).run(patientId, user.id, language, transcript, JSON.stringify(result), now);
  logAudit({ user, action: "voice_dictation", entity: "patient", entityId: patientId, details: `Doctor voice dictation (${language}).`, ip: clientIp(req) });
  return json({ note: result });
});

route("POST", "/api/v1/voice/ask", async ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "patient") return fail("Only patients can use the voice assistant.", 403);
  const body = await readJson(req).catch(() => ({}));
  const language = String(body?.language || "en").slice(0, 8);
  const question = String(body?.question || "").slice(0, 2000);
  if (!question.trim()) return fail("Question is required.");
  const prow = db.query("SELECT id FROM patients WHERE user_id = ?").get(user.id);
  const patientId = prow ? prow.id : null;
  if (!patientId) return fail("No patient profile.", 403);
  const aiDir = join(import.meta.dir, "ai-service");
  const cookie = req.headers.get("cookie") || "";
  const csrfToken = parseCookies(req)[CSRF_COOKIE] || "";
  const child = Bun.spawn(["python", "-m", "services.voice_cli"], {
    cwd: aiDir,
    env: { ...process.env, VOICE_MODE: "ask", VOICE_LANGUAGE: language, VOICE_QUESTION: question, PATIENT_ID: String(patientId), MEDITRACE_BASE_URL: `http://127.0.0.1:${PORT}`, MEDITRACE_COOKIE: cookie, MEDITRACE_CSRF: csrfToken },
    stdout: "pipe", stderr: "pipe",
  });
  const timer = setTimeout(() => { try { child.kill(); } catch {} }, 120000);
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  clearTimeout(timer);
  if (exitCode !== 0) return fail("Voice assistant failed.", 500);
  let result; try { result = JSON.parse(stdout); } catch { return fail("Invalid voice response.", 500); }
  if (result && result.error) return fail(String(result.error), 502);
  logAudit({ user, action: "voice_question", entity: "patient", entityId: patientId, details: `Patient voice question (${language}).`, ip: clientIp(req) });
  return json({ answer: result });
});

route("POST", "/api/v1/voice/structure-report", async ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "patient") return fail("Only patients can submit health reports.", 403);
  const body = await readJson(req).catch(() => ({}));
  const language = String(body?.language || "en").slice(0, 8);
  const transcript = String(body?.transcript || "").slice(0, 20000);
  if (!transcript.trim()) return fail("Transcript is required.");
  const prow = db.query("SELECT id FROM patients WHERE user_id = ?").get(user.id);
  const patientId = prow ? prow.id : null;
  if (!patientId) return fail("No patient profile.", 403);
  const aiDir = join(import.meta.dir, "ai-service");
  const cookie = req.headers.get("cookie") || "";
  const csrfToken = parseCookies(req)[CSRF_COOKIE] || "";
  const child = Bun.spawn(["python", "-m", "services.voice_cli"], {
    cwd: aiDir,
    env: { ...process.env, VOICE_MODE: "structure_report", VOICE_LANGUAGE: language, VOICE_TRANSCRIPT: transcript, PATIENT_ID: String(patientId), MEDITRACE_BASE_URL: `http://127.0.0.1:${PORT}`, MEDITRACE_COOKIE: cookie, MEDITRACE_CSRF: csrfToken },
    stdout: "pipe", stderr: "pipe",
  });
  const timer = setTimeout(() => { try { child.kill(); } catch {} }, 120000);
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  clearTimeout(timer);
  if (exitCode !== 0) return fail("Structuring failed.", 500);
  let result; try { result = JSON.parse(stdout); } catch { return fail("Invalid response.", 500); }
  if (result && result.error) return fail(String(result.error), 502);
  return json({ structured: result });
});

route("POST", "/api/v1/voice/report", async ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "patient") return fail("Only patients can submit health reports.", 403);
  const body = await readJson(req).catch(() => ({}));
  const language = String(body?.language || "en").slice(0, 8);
  const transcript = String(body?.transcript || "").slice(0, 20000);
  const edited = String(body?.edited_transcript || transcript).slice(0, 20000);
  const aiStatus = String(body?.ai_status || "not_requested").slice(0, 32);
  const structured = body?.structured ?? null;
  if (!transcript.trim()) return fail("Transcript is required.");
  const prow = db.query("SELECT id FROM patients WHERE user_id = ?").get(user.id);
  const patientId = prow ? prow.id : null;
  if (!patientId) return fail("No patient profile.", 403);
  const now = nowIso();
  const info = db.prepare(`INSERT INTO voice_notes (patient_id, user_id, role, mode, language, transcript, edited_transcript, structured_json, status, ai_status, review_status, submitted_at, created_at) VALUES (?, ?, 'patient', 'patient_report', ?, ?, ?, ?, 'submitted', ?, 'pending', ?, ?)`).run(patientId, user.id, language, transcript, edited, structured ? JSON.stringify(structured) : null, aiStatus, now, now);
  markSummariesStale(patientId);
  logAudit({ user, action: "patient_voice_report_submitted", entity: "patient", entityId: patientId, details: `Patient voice report submitted (${language}).`, ip: clientIp(req) });
  return json({ id: info.lastInsertRowid, ok: true });
});

route("GET", "/api/v1/patients/:id/voice-reports", async ({ user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  const id = Number(params.id);
  // patient self
  if (user.role === "patient") {
    const prow = db.query("SELECT id FROM patients WHERE user_id = ?").get(user.id);
    if (!prow || prow.id !== id) return fail("Forbidden.", 403);
  } else if (user.role === "doctor") {
    if (!isDoctorAssigned(id, user.id)) return fail("You are not assigned to this patient.", 403);
    if (!hasConsent(id, "care_sharing")) return fail("This patient has withdrawn consent to share their record with the care team.", 403);
  } else if (user.role === "admin") {
    // operational read allowed
  } else {
    return fail("Forbidden.", 403);
  }
  const rows = db.query("SELECT id, patient_id, user_id, role, mode, language, transcript, edited_transcript, structured_json, status, ai_status, review_status, reviewed_by, reviewed_at, review_notes, submitted_at, created_at FROM voice_notes WHERE patient_id = ? AND mode = 'patient_report' ORDER BY created_at DESC").all(id);
  return json({ reports: rows });
});

route("POST", "/api/v1/patients/:id/voice-reports/:reportId/review", async ({ req, user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "doctor") return fail("Only treating doctors can review reports.", 403);
  const id = Number(params.id);
  const reportId = Number(params.reportId);
  if (!isDoctorAssigned(id, user.id)) return fail("You are not assigned to this patient.", 403);
  if (!hasConsent(id, "care_sharing")) return fail("This patient has withdrawn consent to share their record with the care team.", 403);
  const body = await readJson(req).catch(() => ({}));
  const notes = String(body?.review_notes || "").slice(0, 5000);
  const row = db.query("SELECT id FROM voice_notes WHERE id = ? AND patient_id = ? AND mode = 'patient_report'").get(reportId, id);
  if (!row) return fail("Report not found.", 404);
  const now = nowIso();
  db.prepare("UPDATE voice_notes SET review_status = 'reviewed', reviewed_by = ?, reviewed_at = ?, review_notes = ? WHERE id = ?").run(user.id, now, notes, reportId);
  markSummariesStale(id);
  logAudit({ user, action: "patient_voice_report_reviewed", entity: "patient", entityId: id, details: `Reviewed patient voice report #${reportId}.`, ip: clientIp(req) });
  return json({ ok: true });
});

route("GET", "/api/v1/patients/:id/summaries/:summaryId/pdf", ({ user, params, req }) => {
  if (!user) return fail("Not signed in.", 401);
  const id = Number(params.id);
  const summaryId = Number(params.summaryId);
  const access = canAccessPatient(user, id);
  if (!access.ok) return fail(access.error, access.status);
  const row = db.query("SELECT * FROM patient_summaries WHERE id = ? AND patient_id = ?").get(summaryId, id);
  if (!row) return fail("Summary not found.", 404);
  const patient = shapePatient(db.query("SELECT * FROM patients WHERE id = ?").get(id));
  let content = {};
  try { content = JSON.parse(row.content_json); } catch { content = {}; }
  const pdf = buildSummaryPdf(patient, row, content);
  logAudit({ user, action: "summary_exported", entity: "patient", entityId: id, details: `Exported healthcare summary version ${row.version} as PDF.`, ip: clientIp(req) });
  return new Response(pdf, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="healthcare-summary-${id}-v${row.version}.pdf"`,
      "Cache-Control": "no-store",
    },
  });
});


route("PATCH", "/api/v1/patients/:id", async ({ req, user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  const id = Number(params.id);
  const access = canAccessPatient(user, id);
  if (!access.ok) return fail(access.error, access.status);
  const existing = db.query("SELECT * FROM patients WHERE id = ?").get(id);
  const body = await readJson(req);

  if (user.role === "patient") {
    // Patients may update only their contact details.
    const phone = body.phone !== undefined ? clean(body.phone, 30) : existing.phone;
    const address = body.address !== undefined ? clean(body.address, 300) : existing.address;
    const emergency_contact = body.emergency_contact !== undefined ? clean(body.emergency_contact, 160) : existing.emergency_contact;
    db.prepare("UPDATE patients SET phone = ?, address = ?, emergency_contact = ? WHERE id = ?").run(phone, address, emergency_contact, id);
    logAudit({ user, action: "patient_updated", entity: "patient", entityId: id, details: "Patient updated own contact details.", ip: clientIp(req) });
    return json({ patient: shapePatient(db.query(patientSelect + " WHERE p.id = ?").get(id)) });
  }

  const full_name = body.full_name !== undefined ? clean(body.full_name, 120) : existing.full_name;
  const dob = body.dob !== undefined ? clean(body.dob, 10) : existing.dob;
  const gender = body.gender !== undefined ? clean(body.gender, 20) : existing.gender;
  const blood_group = body.blood_group !== undefined ? clean(body.blood_group, 5) : existing.blood_group;
  const phone = body.phone !== undefined ? clean(body.phone, 30) : existing.phone;
  const address = body.address !== undefined ? clean(body.address, 300) : existing.address;
  const emergency_contact = body.emergency_contact !== undefined ? clean(body.emergency_contact, 160) : existing.emergency_contact;
  const guardian_name = body.guardian_name !== undefined ? clean(body.guardian_name, 120) : existing.guardian_name;
  const guardian_relation = body.guardian_relation !== undefined ? clean(body.guardian_relation, 60) : existing.guardian_relation;
  const guardian_contact = body.guardian_contact !== undefined ? clean(body.guardian_contact, 120) : existing.guardian_contact;
  if (full_name.length < 2) return fail("Patient name is required.");
  if (dob && !isDate(dob)) return fail("Date of birth must use the YYYY-MM-DD format.");
  if (dob && dob > nowIso().slice(0, 10)) return fail("Date of birth cannot be in the future.");
  if (gender && !["Male", "Female", "Other"].includes(gender)) return fail("Invalid gender value.");
  if (!BLOOD_GROUPS.includes(blood_group)) return fail("Invalid blood group.");
  if (isMinorDob(dob) && (!guardian_name || !guardian_relation || !guardian_contact)) {
    return fail("For a patient under 18, guardian name, relation and contact are required.");
  }

  // Validate care-team and linked-account changes before writing anything.
  let doctorIds = null;
  let linkedUserId = undefined;
  if (user.role === "admin") {
    if (Array.isArray(body.doctor_ids)) {
      doctorIds = [...new Set(body.doctor_ids.map(Number).filter(Boolean))];
      for (const d of doctorIds) {
        const doc = db.query("SELECT id, role, status FROM users WHERE id = ?").get(d);
        if (!doc || doc.role !== "doctor" || doc.status !== "active") return fail("One of the selected doctors is invalid or inactive.");
      }
    }
    if (body.user_id !== undefined) {
      linkedUserId = body.user_id ? Number(body.user_id) : null;
      if (linkedUserId) {
        const pu = db.query("SELECT id, role FROM users WHERE id = ?").get(linkedUserId);
        if (!pu || pu.role !== "patient") return fail("The linked account must be a patient account.");
        const other = db.query("SELECT id FROM patients WHERE user_id = ? AND id != ?").get(linkedUserId, id);
        if (other) return fail("This patient account is already linked to another record.", 409);
      }
    }
  }

  db.transaction(() => {
    db.prepare("UPDATE patients SET full_name = ?, dob = ?, gender = ?, blood_group = ?, phone = ?, address = ?, emergency_contact = ?, guardian_name = ?, guardian_relation = ?, guardian_contact = ? WHERE id = ?")
      .run(full_name, dob, gender, blood_group, phone, address, emergency_contact, guardian_name, guardian_relation, guardian_contact, id);
    if (doctorIds) {
      db.prepare("DELETE FROM patient_doctors WHERE patient_id = ?").run(id);
      const ins = db.prepare("INSERT OR IGNORE INTO patient_doctors (patient_id, doctor_id) VALUES (?, ?)");
      for (const d of doctorIds) ins.run(id, d);
    }
    if (linkedUserId !== undefined) db.prepare("UPDATE patients SET user_id = ? WHERE id = ?").run(linkedUserId, id);
  })();

  const changes = ["details"];
  if (doctorIds) changes.push("care team");
  if (linkedUserId !== undefined) changes.push("linked account");
  logAudit({ user, action: "patient_updated", entity: "patient", entityId: id, details: `Updated patient ${full_name} (${changes.join(", ")}).`, ip: clientIp(req) });
  return json({ patient: shapePatient(db.query(patientSelect + " WHERE p.id = ?").get(id)) });
});

/* ---------------------------- RECORDS ----------------------------- */
route("GET", "/api/v1/records", ({ user, url }) => {
  if (!user) return fail("Not signed in.", 401);
  const patientId = Number(url.searchParams.get("patient_id") || 0);
  if (user.role === "doctor") {
    if (patientId) {
      if (!isDoctorAssigned(patientId, user.id)) return fail("You are not assigned to this patient.", 403);
      if (!hasConsent(patientId, "care_sharing")) return fail("This patient has withdrawn consent to share their record with the care team.", 403);
    }
    if (patientId) {
      const rows = db.query(`SELECT r.*, p.full_name AS patient_name, u.name AS doctor_name FROM records r JOIN patients p ON p.id = r.patient_id JOIN users u ON u.id = r.doctor_id
        WHERE r.patient_id = ? AND EXISTS (SELECT 1 FROM consents c WHERE c.patient_id = r.patient_id AND c.consent_type = 'care_sharing' AND c.granted = 0) = 0
        ORDER BY r.visit_date DESC, r.id DESC`).all(patientId);
      return json({ records: rows });
    }
    const rows = db.query(`SELECT r.*, p.full_name AS patient_name, u.name AS doctor_name FROM records r JOIN patients p ON p.id = r.patient_id JOIN users u ON u.id = r.doctor_id
      WHERE r.patient_id IN (SELECT patient_id FROM patient_doctors WHERE doctor_id = ?)
        AND NOT EXISTS (SELECT 1 FROM consents c WHERE c.patient_id = r.patient_id AND c.consent_type = 'care_sharing' AND c.granted = 0)
      ORDER BY r.visit_date DESC, r.id DESC`).all(user.id);
    return json({ records: rows });
  }
  if (user.role === "patient") {
    const p = db.query("SELECT id FROM patients WHERE user_id = ?").get(user.id);
    if (!p) return json({ records: [] });
    if (patientId && patientId !== p.id) return fail("You can only access your own health record.", 403);
    const rows = db.query(`SELECT r.*, p.full_name AS patient_name, u.name AS doctor_name FROM records r JOIN patients p ON p.id = r.patient_id JOIN users u ON u.id = r.doctor_id WHERE r.patient_id = ? ORDER BY r.visit_date DESC, r.id DESC`).all(p.id);
    return json({ records: rows });
  }
  return fail("Clinical records are restricted to treating doctors and the patient.", 403);
});

route("GET", "/api/v1/records/:id", ({ user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  const rec = db.query("SELECT * FROM records WHERE id = ?").get(Number(params.id));
  if (!rec) return fail("Record not found.", 404);
  if (user.role === "doctor" && isDoctorAssigned(rec.patient_id, user.id)) {
    if (!hasConsent(rec.patient_id, "care_sharing")) return fail("This patient has withdrawn consent to share their record with the care team.", 403);
    return json({ record: rec });
  }
  if (user.role === "patient" && patientOwnedBy(rec.patient_id, user.id)) return json({ record: rec });
  return fail("You do not have permission to view this record.", 403);
});

route("POST", "/api/v1/records", async ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "doctor") return fail("Only doctors can create clinical records.", 403);
  const body = await readJson(req);
  const patientId = Number(body.patient_id);
  const title = clean(body.title, 160);
  const visit_date = clean(body.visit_date, 10);
  const diagnosis = clean(body.diagnosis, 300);
  const notes = clean(body.notes, 4000);
  if (!patientId) return fail("Please select a patient.");
  if (!isDoctorAssigned(patientId, user.id)) return fail("You are not assigned to this patient.", 403);
  if (!hasConsent(patientId, "care_sharing")) return fail("This patient has withdrawn consent to share their record with the care team.", 403);
  if (title.length < 2) return fail("Record title is required.");
  if (!isDate(visit_date)) return fail("Please enter a valid visit date.");
  const id = db.prepare("INSERT INTO records (patient_id, doctor_id, title, visit_date, diagnosis, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(patientId, user.id, title, visit_date, diagnosis, notes, nowIso(), nowIso()).lastInsertRowid;
  logAudit({ user, action: "record_created", entity: "record", entityId: id, details: `Added record "${title}".`, ip: clientIp(req) });
  markSummariesStale(patientId);
  return json({ record: db.query("SELECT * FROM records WHERE id = ?").get(id) }, 201);
});

route("PATCH", "/api/v1/records/:id", async ({ req, user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "doctor") return fail("Only doctors can edit clinical records.", 403);
  const id = Number(params.id);
  const rec = db.query("SELECT * FROM records WHERE id = ?").get(id);
  if (!rec) return fail("Record not found.", 404);
  if (!isDoctorAssigned(rec.patient_id, user.id)) return fail("You are not assigned to this patient.", 403);
  if (rec.doctor_id !== user.id) return fail("You can only edit records that you created.", 403);
  if (!hasConsent(rec.patient_id, "care_sharing")) return fail("This patient has withdrawn consent to share their record with the care team.", 403);
  const body = await readJson(req);
  const title = body.title !== undefined ? clean(body.title, 160) : rec.title;
  const visit_date = body.visit_date !== undefined ? clean(body.visit_date, 10) : rec.visit_date;
  const diagnosis = body.diagnosis !== undefined ? clean(body.diagnosis, 300) : rec.diagnosis;
  const notes = body.notes !== undefined ? clean(body.notes, 4000) : rec.notes;
  if (title.length < 2) return fail("Record title is required.");
  if (!isDate(visit_date)) return fail("Please enter a valid visit date.");
  db.prepare("UPDATE records SET title = ?, visit_date = ?, diagnosis = ?, notes = ?, updated_at = ? WHERE id = ?")
    .run(title, visit_date, diagnosis, notes, nowIso(), id);
  logAudit({ user, action: "record_updated", entity: "record", entityId: id, details: `Updated record "${title}".`, ip: clientIp(req) });
  markSummariesStale(rec.patient_id);
  return json({ record: db.query("SELECT * FROM records WHERE id = ?").get(id) });
});

route("DELETE", "/api/v1/records/:id", ({ req, user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "doctor") return fail("Only doctors can remove clinical records.", 403);
  const id = Number(params.id);
  const rec = db.query("SELECT * FROM records WHERE id = ?").get(id);
  if (!rec) return fail("Record not found.", 404);
  if (!isDoctorAssigned(rec.patient_id, user.id)) return fail("You are not assigned to this patient.", 403);
  if (rec.doctor_id !== user.id) return fail("You can only delete records that you created.", 403);
  if (!hasConsent(rec.patient_id, "care_sharing")) return fail("This patient has withdrawn consent to share their record with the care team.", 403);
  db.prepare("DELETE FROM records WHERE id = ?").run(id);
  logAudit({ user, action: "record_deleted", entity: "record", entityId: id, details: `Deleted record "${rec.title}".`, ip: clientIp(req) });
  markSummariesStale(rec.patient_id);
  return json({ ok: true });
});

/* --------------------------- DOCUMENTS ---------------------------- */
const docSelect = `
  SELECT d.id, d.patient_id, d.record_id, d.uploaded_by, d.title, d.doc_type, d.file_name, d.mime, d.size, d.status,
         d.sensitivity, d.reviewer_id, d.review_notes, d.reviewed_at, d.created_at,
         p.full_name AS patient_name, r.title AS record_title,
         u.name AS uploader_name, rv.name AS reviewer_name
  FROM documents d
  JOIN patients p ON p.id = d.patient_id
  LEFT JOIN records r ON r.id = d.record_id
  LEFT JOIN users u ON u.id = d.uploaded_by
  LEFT JOIN users rv ON rv.id = d.reviewer_id
`;

route("GET", "/api/v1/documents", ({ user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role === "admin") {
    return json({ documents: db.query(docSelect + " ORDER BY d.created_at DESC").all() });
  }
  if (user.role === "reviewer") {
    return json({ documents: db.query(docSelect + " WHERE (d.sensitivity IS NULL OR LOWER(d.sensitivity) != 'high') ORDER BY d.created_at DESC").all() });
  }
  if (user.role === "doctor") {
    const rows = db.query(
      docSelect + ` WHERE d.patient_id IN (SELECT patient_id FROM patient_doctors WHERE doctor_id = ?)
        AND NOT EXISTS (SELECT 1 FROM consents c WHERE c.patient_id = d.patient_id AND c.consent_type = 'care_sharing' AND c.granted = 0)
        ORDER BY d.created_at DESC`
    ).all(user.id);
    return json({ documents: rows });
  }
  const p = db.query("SELECT id FROM patients WHERE user_id = ?").get(user.id);
  if (!p) return json({ documents: [] });
  return json({ documents: db.query(docSelect + " WHERE d.patient_id = ? AND (d.sensitivity IS NULL OR LOWER(d.sensitivity) != 'high') ORDER BY d.created_at DESC").all(p.id) });
});

route("POST", "/api/v1/documents", async ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "doctor") return fail("Only doctors can upload clinical documents.", 403);
  let form;
  try {
    form = await req.formData();
  } catch {
    return fail("Invalid upload request. Please try again.");
  }
  const patientId = Number(form.get("patient_id"));
  const recordIdRaw = form.get("record_id");
  const recordId = recordIdRaw ? Number(recordIdRaw) : null;
  const title = clean(form.get("title"), 160);
  const docType = clean(form.get("doc_type"), 60) || "Other";
  const file = form.get("file");

  if (!patientId || !isDoctorAssigned(patientId, user.id)) return fail("You are not assigned to this patient.", 403);
  if (!hasConsent(patientId, "care_sharing")) return fail("This patient has withdrawn consent to share their record with the care team.", 403);
  if (title.length < 2) return fail("Document title is required.");
  if (!DOC_TYPES.includes(docType)) return fail("Please select a valid document type.");
  if (recordId) {
    const rec = db.query("SELECT id, patient_id FROM records WHERE id = ?").get(recordId);
    if (!rec || rec.patient_id !== patientId) return fail("The selected record does not belong to this patient.");
  }
  if (!(file instanceof Blob) || file.size === 0) return fail("Please choose a file to upload.");
  if (file.size > MAX_UPLOAD_BYTES) return fail("File is too large. Maximum size is 10 MB.");
  if (!ALLOWED_MIME.has(file.type)) return fail("Unsupported file type. Upload a PDF, PNG, JPEG or WebP file.");
  const safeName = clean(file.name, 180).replace(/[\\/:*?"<>|]/g, "_") || "document.pdf";
  const plain = Buffer.from(await file.arrayBuffer());
  if (plain.length === 0) return fail("The file is empty.");
  const realMime = sniffMime(plain);
  if (!realMime) return fail("The file content does not match a supported format. Upload a valid PDF, PNG, JPEG or WebP file.");
  if (realMime === "application/pdf") {
    const head = plain.subarray(0, 5).toString("latin1");
    const tail = plain.subarray(Math.max(0, plain.length - 1024)).toString("latin1");
    if (head !== "%PDF-" || !tail.includes("%%EOF")) return fail("The PDF file is corrupted or incomplete.");
  }

  const digest = checksum(plain);
  const enc = encryptBuffer(plain);
  const id = db
    .prepare(
      `INSERT INTO documents (patient_id, record_id, uploaded_by, title, doc_type, file_name, mime, size, content, status, created_at, encrypted, sha256)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
    )
    .run(patientId, recordId, user.id, title, docType, safeName, realMime, plain.length, enc.buf, nowIso(), enc.encrypted, digest).lastInsertRowid;
  logAudit({
    user,
    action: "document_uploaded",
    entity: "document",
    entityId: id,
    details: `Uploaded "${title}" (${docType}) for verification.${enc.encrypted ? " Stored encrypted." : ""}`,
    ip: clientIp(req),
  });
  markSummariesStale(patientId);
  return json({ document: db.query(docSelect + " WHERE d.id = ?").get(id) }, 201);
});

route("GET", "/api/v1/documents/:id/download", ({ user, params, url, req }) => {
  if (!user) return fail("Not signed in.", 401);
  const id = Number(params.id);
  const doc = db.query("SELECT d.*, p.full_name AS patient_name FROM documents d JOIN patients p ON p.id = d.patient_id WHERE d.id = ?").get(id);
  if (!doc) return fail("Document not found.", 404);

  const restricted = String(doc.sensitivity || "").toLowerCase() === "high";
  if (restricted && (user.role === "reviewer" || user.role === "patient")) {
    logAudit({ user, action: "document_access_denied", entity: "document", entityId: id, details: `Denied access to restricted document "${doc.title}".`, ip: clientIp(req) });
    return fail("You do not have permission to access this restricted document.", 403);
  }

  let allowed = false;
  if (user.role === "reviewer") allowed = true;
  else if (user.role === "doctor") {
    if (!isDoctorAssigned(doc.patient_id, user.id)) {
      if (restricted) logAudit({ user, action: "document_access_denied", entity: "document", entityId: id, details: `Denied access to restricted document "${doc.title}".`, ip: clientIp(req) });
      return fail("You do not have permission to download this document.", 403);
    }
    if (!hasConsent(doc.patient_id, "care_sharing")) {
      if (restricted) logAudit({ user, action: "document_access_denied", entity: "document", entityId: id, details: `Denied access to restricted document "${doc.title}".`, ip: clientIp(req) });
      return fail("This patient has withdrawn consent to share their record with the care team.", 403);
    }
    allowed = true;
  } else if (user.role === "patient") allowed = patientOwnedBy(doc.patient_id, user.id);
  if (!allowed) return fail("You do not have permission to download this document.", 403);

  let plain;
  try {
    plain = decryptBuffer(doc.content, doc.encrypted);
  } catch (err) {
    logLine("error", "document_decrypt_failed", { requestId: ctxOf(req).requestId, documentId: id, error: String(err?.message || err) });
    return fail("This document cannot be opened right now. Please contact support.", 500);
  }
  if (doc.sha256) {
    const actual = checksum(plain);
    if (actual !== doc.sha256) {
      logLine("error", "document_checksum_mismatch", { requestId: ctxOf(req).requestId, documentId: id });
      return fail("The document failed its integrity check and was not served. Please contact support.", 500);
    }
  }

  const inline = url.searchParams.get("inline") === "1";
  logAudit({ user, action: "document_downloaded", entity: "document", entityId: id, details: `${inline ? "Previewed" : "Downloaded"} "${doc.title}".`, ip: clientIp(req) });
  if (user.role !== "patient") {
    logAccess({
      user,
      patientId: doc.patient_id,
      action: "accessed_document",
      entity: "document",
      entityId: id,
      details: `${inline ? "Previewed" : "Downloaded"} "${doc.title}" for ${doc.patient_name}.`,
    });
  }
  return new Response(plain, {
    status: 200,
    headers: {
      "Content-Type": doc.mime,
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${encodeURIComponent(doc.file_name)}"`,
      "Content-Length": String(plain.length),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
});

route("POST", "/api/v1/documents/:id/review", async ({ req, user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "reviewer") return fail("Only reviewers can verify documents.", 403);
  const id = Number(params.id);
  const doc = db.query("SELECT * FROM documents WHERE id = ?").get(id);
  if (!doc) return fail("Document not found.", 404);
  if (String(doc.sensitivity || "").toLowerCase() === "high") {
    logAudit({ user, action: "document_access_denied", entity: "document", entityId: id, details: `Denied review of restricted document "${doc.title}".`, ip: clientIp(req) });
    return fail("You do not have permission to review this restricted document.", 403);
  }
  if (doc.status !== "pending") return fail("This document has already been reviewed.", 409);
  const body = await readJson(req);
  const decision = String(body.decision || "");
  const notes = clean(body.notes, 1000);
  if (!["approved", "rejected"].includes(decision)) return fail("Please choose approve or reject.");
  if (decision === "rejected" && notes.length < 3) return fail("Please provide a reason when rejecting a document.");
  db.prepare("UPDATE documents SET status = ?, reviewer_id = ?, review_notes = ?, reviewed_at = ? WHERE id = ?")
    .run(decision, user.id, notes, nowIso(), id);
  logAudit({ user, action: "document_reviewed", entity: "document", entityId: id, details: `${decision === "approved" ? "Approved" : "Rejected"} "${doc.title}".`, ip: clientIp(req) });
  markSummariesStale(doc.patient_id);
  return json({ document: db.query(docSelect + " WHERE d.id = ?").get(id) });
});

route("DELETE", "/api/v1/documents/:id", ({ req, user, params }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "doctor") return fail("Only doctors can remove uploaded documents.", 403);
  const id = Number(params.id);
  const doc = db.query("SELECT * FROM documents WHERE id = ?").get(id);
  if (!doc) return fail("Document not found.", 404);
  if (doc.uploaded_by !== user.id) return fail("You can only remove documents that you uploaded.", 403);
  if (!isDoctorAssigned(doc.patient_id, user.id)) return fail("You are not assigned to this patient.", 403);
  if (!hasConsent(doc.patient_id, "care_sharing")) return fail("This patient has withdrawn consent to share their record with the care team.", 403);
  if (doc.status !== "pending") return fail("Only documents that are still pending can be removed.", 409);
  db.prepare("DELETE FROM documents WHERE id = ?").run(id);
  logAudit({ user, action: "document_deleted", entity: "document", entityId: id, details: `Removed pending document "${doc.title}".`, ip: clientIp(req) });
  markSummariesStale(doc.patient_id);
  return json({ ok: true });
});

/* ----------------------------- AUDIT ------------------------------ */
route("GET", "/api/v1/audit", ({ user, url }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "admin") return fail("Only administrators can view the audit log.", 403);
  const action = url.searchParams.get("action");
  const rows = action
    ? db.query("SELECT * FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT 200").all(action)
    : db.query("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200").all();
  return json({ logs: rows, integrity: verifyAuditChain() });
});

route("GET", "/api/v1/admin/audit/verify", ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "admin") return fail("Only administrators can verify the audit log.", 403);
  const result = verifyAuditChain();
  logAudit({
    user,
    action: "audit_verified",
    entity: "system",
    details: result.ok ? `Audit chain verified (${result.checked} events).` : `Audit chain verification FAILED at event #${result.failedAtId}.`,
    ip: clientIp(req),
  });
  return json(result);
});

/* --------------------------- RETENTION ---------------------------- */
route("GET", "/api/v1/admin/retention", ({ user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "admin") return fail("Only administrators can manage retention settings.", 403);
  return json(retentionSummary());
});

route("PATCH", "/api/v1/admin/retention", async ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "admin") return fail("Only administrators can manage retention settings.", 403);
  const body = await readJson(req);
  const parseDays = (v) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 7 && n <= 3650 ? n : null;
  };
  const updates = [];
  if (body.audit_retention_days !== undefined) {
    const n = parseDays(body.audit_retention_days);
    if (n === null) return fail("Audit retention must be a whole number between 7 and 3650 days.");
    updates.push(["audit_retention_days", n]);
  }
  if (body.access_retention_days !== undefined) {
    const n = parseDays(body.access_retention_days);
    if (n === null) return fail("Access-history retention must be a whole number between 7 and 3650 days.");
    updates.push(["access_retention_days", n]);
  }
  if (!updates.length) return fail("Provide a retention period to update.");
  for (const [key, value] of updates) setSetting(key, String(value), user.id);
  logAudit({
    user,
    action: "retention_updated",
    entity: "system",
    details: updates.map(([k, v]) => `${k} = ${v} days`).join(", "),
    ip: clientIp(req),
  });
  return json(retentionSummary());
});

route("POST", "/api/v1/admin/retention/run", ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role !== "admin") return fail("Only administrators can run retention cleanup.", 403);
  const result = runRetention(user, clientIp(req));
  return json({ ...result, ...retentionSummary() });
});

/* ----------------------------- AI ACTIVITY ------------------------ */
route("POST", "/api/v1/ai/activity", async ({ req, user }) => {
  if (!user) return fail("Not signed in.", 401);
  const body = await readJson(req);
  const feature = clean(body.feature, 80);
  if (!feature) return fail("Feature is required.");
  const status = ["success", "error"].includes(String(body.status)) ? String(body.status) : "success";
  const model = clean(body.model, 80);
  const details = clean(body.details, 200);
  const pt = body.prompt_tokens != null ? Number(body.prompt_tokens) : null;
  const ot = body.output_tokens != null ? Number(body.output_tokens) : null;
  const tt = body.total_tokens != null ? Number(body.total_tokens) : null;
  const activityKey = clean(body.activity_key, 120) || null;
  const at = nowIso();
  const result = db.prepare(
    `INSERT OR IGNORE INTO ai_activity_logs (user_id, actor_name, actor_role, feature, status, model, prompt_tokens, output_tokens, total_tokens, details, created_at, activity_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(user.id, user.name, user.role, feature, status, model, Number.isFinite(pt) ? pt : null, Number.isFinite(ot) ? ot : null, Number.isFinite(tt) ? tt : null, details, at, activityKey);
  return json({ ok: true, duplicate: result.changes === 0 });
});

route("GET", "/api/v1/ai/activity", ({ user }) => {
  if (!user) return fail("Not signed in.", 401);
  if (user.role === "admin") {
    return json({ items: db.query("SELECT * FROM ai_activity_logs ORDER BY id DESC LIMIT 200").all() });
  }
  return json({ items: db.query("SELECT * FROM ai_activity_logs WHERE user_id = ? ORDER BY id DESC LIMIT 200").all(user.id) });
});

/* ------------------------------------------------------------------ */
/* Static files and security headers                                   */
/* ------------------------------------------------------------------ */
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
  "Permissions-Policy": "camera=(self), microphone=(self), geolocation=()",
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

function finalize(res, req, setCsrf) {
  const ctx = ctxOf(req);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    // Keep a stricter route-specific CSP (for example the sandbox on documents).
    if (k === "Content-Security-Policy" && res.headers.has(k)) continue;
    res.headers.set(k, v);
  }
  res.headers.set("X-Request-Id", ctx.requestId);
  if (ctx.secure) res.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if (setCsrf) res.headers.append("Set-Cookie", csrfCookie(req, setCsrf));
  return res;
}

/* ------------------------------------------------------------------ */
/* Server + dispatcher                                                 */
/* ------------------------------------------------------------------ */
const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  maxRequestBodySize: MAX_BODY_BYTES,
  async fetch(req, srv) {
    const started = Date.now();
    const url = new URL(req.url);
    const pathname = url.pathname;
    const requestId = randomBytes(6).toString("hex");
    const ip = resolveIp(req, srv);
    const secure = resolveSecure(req, url);
    reqCtx.set(req, { ip, secure, requestId });

    let setCsrf = null;
    let response;
    try {
      const declaredLength = Number(req.headers.get("content-length") || 0);
      if (pathname.startsWith("/api/") && ["POST", "PUT", "PATCH"].includes(req.method) && declaredLength > MAX_BODY_BYTES) {
        response = fail("Request body is too large. Maximum document size is 10 MB.", 413);
      }
      if (!response && pathname.startsWith("/api/")) {
        const apiHit = apiLimiter(`api|${ip}`, RATE_LIMIT_MAX);
        if (apiHit.limited) {
          response = fail("Too many requests. Please slow down and try again shortly.", 429, { "Retry-After": String(apiHit.retryAfter) });
        } else if (["POST", "PATCH", "PUT", "DELETE"].includes(req.method) && ["/api/v1/auth/login", "/api/v1/auth/register", "/api/v1/auth/password", "/api/v1/auth/demo-login"].includes(pathname)) {
          const authHit = authLimiter(`auth|${ip}`, AUTH_RATE_MAX);
          if (authHit.limited) {
            response = fail("Too many account requests. Please wait a few minutes and try again.", 429, { "Retry-After": String(authHit.retryAfter) });
          }
        }
      }

      if (!response) {
        // Issue a CSRF cookie when the client does not have one yet.
        const cookies = parseCookies(req);
        if (!/^[a-f0-9]{32,128}$/.test(cookies[CSRF_COOKIE] || "")) {
          setCsrf = randomBytes(32).toString("hex");
        }
        if (!csrfTokenValid(req, url)) {
          response = fail("Security check failed. Refresh the page and try again.", 403);
        }
      }

      if (!response && (pathname === "/healthz" || pathname === "/readyz") && req.method === "GET") {
        let dbOk = false;
        try {
          dbOk = db.query("SELECT 1 AS ok").get()?.ok === 1;
        } catch {
          dbOk = false;
        }
        if (pathname === "/healthz") {
          response = json({ status: dbOk ? "ok" : "degraded", service: "meditrace", uptimeSeconds: Math.round(process.uptime()), timestamp: nowIso() }, dbOk ? 200 : 503);
        } else {
          const encEnabled = encryptionEnabled();
          const ready = dbOk && (!IS_PROD || encEnabled);
          response = json({ status: ready ? "ready" : "not_ready", database: dbOk ? "ok" : "error", documentEncryption: encEnabled ? "enabled" : "disabled", previousKeyConfigured: hasPreviousKey() }, ready ? 200 : 503);
        }
      } else if (!response && STATIC[pathname] && req.method === "GET") {
        const [file, type] = STATIC[pathname];
        const f = Bun.file(join(PUBLIC_DIR, file));
        if (await f.exists()) response = new Response(f, { headers: { "Content-Type": type, "Cache-Control": "no-cache" } });
        else response = new Response("Not found", { status: 404 });
      } else if (!response && pathname.startsWith("/api/")) {
        let matched = false;
        for (const r of routes) {
          if (r.method !== req.method) continue;
          const m = r.regex.exec(pathname);
          if (!m) continue;
          matched = true;
          const params = {};
          let badParam = false;
          try {
            r.keys.forEach((k, i) => {
              params[k] = decodeURIComponent(m[i + 1]);
            });
          } catch {
            badParam = true;
          }
          if (badParam) {
            response = fail("Invalid URL parameter.", 400);
            break;
          }
          const user = getSessionUser(req);
          const result = await r.handler({ req, url, params, user });
          response = result instanceof Response ? result : json(result);
          break;
        }
        if (!matched) response = fail("API endpoint not found.", 404);
      } else if (!response && req.method === "GET" && !pathname.includes(".")) {
        // SPA fallback for non-API, non-file routes.
        const f = Bun.file(join(PUBLIC_DIR, "index.html"));
        response = (await f.exists())
          ? new Response(f, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } })
          : new Response("Not found", { status: 404 });
      } else if (!response) {
        response = new Response("Not found", { status: 404 });
      }
      const final = finalize(response, req, setCsrf);
      if (pathname.startsWith("/api/")) {
        logLine("info", "request", {
          requestId,
          method: req.method,
          path: pathname,
          status: final.status,
          durationMs: Date.now() - started,
          ip,
        });
      }
      return final;
    } catch (err) {
      logLine("error", "request_failed", {
        requestId,
        method: req.method,
        path: pathname,
        error: err?.name || "Error",
      });
      const body = { error: "Something went wrong on the server. Please try again.", requestId };
      return finalize(json(body, 500), req, setCsrf);
    }
  },
});

logLine("info", "startup", {
  service: "meditrace",
  env: IS_PROD ? "production" : "development",
  host: HOST,
  port: PORT,
  database: dbPath,
  seedMode: bootMode,
  demoMode,
  trustProxy: TRUST_PROXY,
  documentEncryption: encryptionEnabled() ? "enabled" : "disabled",
  secureCookies: COOKIE_SECURE_MODE,
});

/* Graceful shutdown: stop accepting requests, checkpoint WAL, close DB. */
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logLine("info", "shutdown", { signal });
  try {
    server.stop(true);
  } catch {
    /* server may already be closed */
  }
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    db.close();
  } catch {
    /* ignore close errors during shutdown */
  }
  process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (err) => logLine("error", "unhandled_rejection", { error: err?.name || "Error" }));
process.on("uncaughtException", (err) => {
  logLine("error", "uncaught_exception", { error: err?.name || "Error" });
  shutdown("uncaughtException");
});
