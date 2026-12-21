import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/* ------------------------------------------------------------------ */
/* Database location, connection and pragmas                           */
/* ------------------------------------------------------------------ */
export const dbPath = resolve(process.env.DATABASE_PATH || join(import.meta.dir, "data", "meditrace.db"));
mkdirSync(dirname(dbPath), { recursive: true });

export const db = new Database(dbPath, { create: true });
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");
db.exec("PRAGMA busy_timeout = 5000;");
db.exec("PRAGMA synchronous = NORMAL;");

/* ------------------------------------------------------------------ */
/* Migrations                                                          */
/* ------------------------------------------------------------------ */
const MIGRATIONS_DIR = join(import.meta.dir, "migrations");

function applyMigrations() {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  const applied = new Set(db.query("SELECT version FROM schema_migrations").all().map((r) => r.version));
  const hasUsers = !!db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();

  // Databases created before the migration system already have the initial
  // schema. Mark the baseline as applied instead of running it again.
  if (hasUsers && applied.size === 0 && files.length) {
    const baseline = files[0];
    db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(baseline, new Date().toISOString());
    applied.add(baseline);
    console.log(`[db] baseline migration recorded: ${baseline}`);
  }

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    db.transaction(() => {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(file, new Date().toISOString());
    })();
    console.log(`[db] applied migration: ${file}`);
  }
}
applyMigrations();

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */
export function getSetting(key, fallback = null) {
  const row = db.query("SELECT value FROM settings WHERE key = ?").get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value, userId = null) {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).run(key, String(value), new Date().toISOString(), userId);
}

/* ------------------------------------------------------------------ */
/* Patient consent helpers                                             */
/* ------------------------------------------------------------------ */
export const CONSENT_TYPES = ["care_sharing", "data_processing"];
export const CONSENT_NOTICE_VERSION = String(process.env.CONSENT_NOTICE_VERSION || "2026-12-20").trim() || "2026-12-20";

/**
 * Create the default consent rows for a newly registered patient and record
 * the first entry in the consent history.
 */
export function ensureConsentDefaults(patientId, userId = null, at = new Date().toISOString(), opts = {}) {
  const source = opts.source || "registration";
  const noticeVersion = opts.noticeVersion || CONSENT_NOTICE_VERSION;
  const actorName = opts.actorName || "System";
  const insConsent = db.prepare(
    `INSERT OR IGNORE INTO consents (patient_id, consent_type, granted, updated_by, updated_at, notice_version, granted_at, withdrawn_at, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insHistory = db.prepare(
    `INSERT INTO consent_history (patient_id, consent_type, granted, notice_version, source, reason, changed_by, changed_by_name, changed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  db.transaction(() => {
    for (const type of CONSENT_TYPES) {
      const granted = opts.grants && typeof opts.grants[type] === "boolean" ? (opts.grants[type] ? 1 : 0) : (opts.granted === false ? 0 : 1);
      const res = insConsent.run(patientId, type, granted, userId, at, noticeVersion, granted ? at : null, granted ? null : at, source);
      if (res.changes > 0) {
        insHistory.run(patientId, type, granted, noticeVersion, source, opts.reason || "", userId, actorName, at);
      }
    }
  })();
}

/** Record a consent grant or withdrawal together with its history entry. */
export function recordConsentChange({ patientId, type, granted, userId = null, actorName = "System", source = "patient_portal", noticeVersion = CONSENT_NOTICE_VERSION, reason = "", at = new Date().toISOString() }) {
  const g = granted ? 1 : 0;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO consents (patient_id, consent_type, granted, updated_by, updated_at, notice_version, granted_at, withdrawn_at, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(patient_id, consent_type) DO UPDATE SET
         granted = excluded.granted,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at,
         notice_version = excluded.notice_version,
         source = excluded.source,
         granted_at = CASE WHEN excluded.granted = 1 THEN COALESCE(consents.granted_at, excluded.granted_at) ELSE consents.granted_at END,
         withdrawn_at = CASE WHEN excluded.granted = 0 THEN excluded.withdrawn_at ELSE NULL END`
    ).run(patientId, type, g, userId, at, noticeVersion, g ? at : null, g ? null : at, source);
    db.prepare(
      `INSERT INTO consent_history (patient_id, consent_type, granted, notice_version, source, reason, changed_by, changed_by_name, changed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(patientId, type, g, noticeVersion, source, reason, userId, actorName, at);
  })();
}

export function hasConsent(patientId, type) {
  const row = db.query("SELECT granted FROM consents WHERE patient_id = ? AND consent_type = ?").get(patientId, type);
  return row ? !!row.granted : true; // no row = default granted
}

export function listConsents(patientId) {
  const rows = db.query("SELECT consent_type, granted, updated_at, notice_version, granted_at, withdrawn_at, source FROM consents WHERE patient_id = ?").all(patientId);
  const map = Object.fromEntries(rows.map((r) => [r.consent_type, r]));
  return CONSENT_TYPES.map((type) => ({
    type,
    granted: map[type] ? !!map[type].granted : true,
    updated_at: map[type]?.updated_at || null,
    notice_version: map[type]?.notice_version || "",
    granted_at: map[type]?.granted_at || null,
    withdrawn_at: map[type]?.withdrawn_at || null,
    source: map[type]?.source || "",
  }));
}

export function listConsentHistory(patientId, limit = 50) {
  return db.query(
    "SELECT id, consent_type, granted, notice_version, source, reason, changed_by_name, changed_at FROM consent_history WHERE patient_id = ? ORDER BY id DESC LIMIT ?"
  ).all(patientId, Math.max(1, Math.min(500, Number(limit) || 50)));
}

/* ------------------------------------------------------------------ */
/* Audit log with a tamper-evident hash chain                          */
/* ------------------------------------------------------------------ */
const hashField = (v) => (v === null || v === undefined ? "" : String(v));

export function auditHash(prevHash, row) {
  const payload = [
    prevHash,
    hashField(row.user_id),
    hashField(row.actor_name),
    hashField(row.actor_role),
    hashField(row.action),
    hashField(row.entity),
    hashField(row.entity_id),
    hashField(row.details),
    hashField(row.ip),
    hashField(row.created_at),
  ].join("\u001f");
  return createHash("sha256").update(payload).digest("hex");
}

export function latestAuditHash() {
  const last = db.query("SELECT hash FROM audit_logs ORDER BY id DESC LIMIT 1").get();
  if (last && last.hash) return last.hash;
  return getSetting("audit_anchor_hash", "") || "";
}

/** Hash any audit rows that were written without a chain hash (legacy/seed). */
export function ensureAuditChain() {
  const pending = db.query("SELECT * FROM audit_logs WHERE hash = '' OR hash IS NULL ORDER BY id ASC").all();
  if (!pending.length) return 0;
  const firstId = pending[0].id;
  const before = db.query("SELECT hash FROM audit_logs WHERE id < ? AND hash != '' ORDER BY id DESC LIMIT 1").get(firstId);
  let prev = before ? before.hash : getSetting("audit_anchor_hash", "") || "";
  const upd = db.prepare("UPDATE audit_logs SET prev_hash = ?, hash = ? WHERE id = ?");
  db.transaction(() => {
    for (const row of pending) {
      const hash = auditHash(prev, row);
      upd.run(prev, hash, row.id);
      prev = hash;
    }
    setSetting("audit_head_hash", prev);
  })();
  return pending.length;
}

/**
 * Store the current chain head on first run after an upgrade so that later
 * deletion of the newest audit rows is detected.
 */
export function syncAuditHead() {
  const head = getSetting("audit_head_hash", "") || "";
  const last = db.query("SELECT hash FROM audit_logs ORDER BY id DESC LIMIT 1").get();
  const anchor = getSetting("audit_anchor_hash", "") || "";
  if (last && last.hash) {
    if (!head) {
      setSetting("audit_head_hash", last.hash);
      return true;
    }
    return false;
  }
  if (!head && anchor) {
    setSetting("audit_head_hash", anchor);
    return true;
  }
  return false;
}

export function verifyAuditChain() {
  const anchor = getSetting("audit_anchor_hash", "") || "";
  const rows = db.query("SELECT * FROM audit_logs ORDER BY id ASC").all();
  let prev = anchor;
  for (const row of rows) {
    const expected = auditHash(prev, row);
    if (!row.hash || row.prev_hash !== prev || row.hash !== expected) {
      return { ok: false, checked: rows.length, failedAtId: row.id, message: "Audit chain mismatch detected." };
    }
    prev = row.hash;
  }
  // The stored head detects removal of the newest rows, which would
  // otherwise leave a valid but shorter chain.
  const storedHead = getSetting("audit_head_hash", "") || "";
  if (storedHead && storedHead !== prev) {
    return {
      ok: false,
      checked: rows.length,
      failedAtId: rows.length ? rows[rows.length - 1].id : 0,
      message: "Audit log head mismatch: newest audit rows may have been removed.",
    };
  }
  return { ok: true, checked: rows.length, headHash: prev };
}

/**
 * Delete the oldest audit rows whose created_at is before the cutoff.
 * Only a contiguous prefix is removed so the remaining chain stays valid.
 * The hash of the last removed row becomes the new verification anchor.
 */
export function purgeAuditPrefix(cutoffIso) {
  const rows = db.query("SELECT id, hash, created_at FROM audit_logs ORDER BY id ASC").all();
  const toDelete = [];
  for (const row of rows) {
    if (row.created_at < cutoffIso) toDelete.push(row);
    else break;
  }
  if (!toDelete.length) return { deleted: 0, anchor: getSetting("audit_anchor_hash", "") || "" };
  const lastHash = toDelete[toDelete.length - 1].hash;
  const del = db.prepare("DELETE FROM audit_logs WHERE id = ?");
  db.transaction(() => {
    setSetting("audit_anchor_hash", lastHash);
    for (const row of toDelete) del.run(row.id);
    const remaining = db.query("SELECT hash FROM audit_logs ORDER BY id DESC LIMIT 1").get();
    setSetting("audit_head_hash", remaining?.hash || lastHash);
  })();
  return { deleted: toDelete.length, anchor: lastHash };
}

export function logAudit({ user, action, entity = "", entityId = null, details = "", ip = "" }) {
  const row = {
    user_id: user?.id ?? null,
    actor_name: user?.name ?? "System",
    actor_role: user?.role ?? "",
    action,
    entity,
    entity_id: entityId,
    details,
    ip,
    created_at: new Date().toISOString(),
  };
  // IMMEDIATE takes the write lock before reading the previous hash, so a
  // second process (for example the backup script) cannot insert between
  // the read and the insert and fork the chain.
  const tx = db.transaction(() => {
    const prev = latestAuditHash();
    const hash = auditHash(prev, row);
    db.prepare(
      `INSERT INTO audit_logs (user_id, actor_name, actor_role, action, entity, entity_id, details, ip, created_at, prev_hash, hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(row.user_id, row.actor_name, row.actor_role, row.action, row.entity, row.entity_id, row.details, row.ip, row.created_at, prev, hash);
    setSetting("audit_head_hash", hash);
  });
  tx.immediate();
}

if (ensureAuditChain() > 0) {
  console.log("[db] audit hash chain initialised for existing rows");
}
if (syncAuditHead()) {
  console.log("[db] audit chain head anchored");
}

/* ------------------------------------------------------------------ */
/* Sample PDF generator (used only to seed realistic starter records)  */
/* ------------------------------------------------------------------ */
function makePdf(title, lines) {
  const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const contentLines = [title, ...lines]
    .map((line, i) => {
      const size = i === 0 ? 18 : 11;
      const y = 740 - i * (i === 0 ? 34 : 24);
      return `BT /F1 ${size} Tf 60 ${y} Td (${esc(line)}) Tj ET`;
    })
    .join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${contentLines.length} >>\nstream\n${contentLines}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefPos = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/* ------------------------------------------------------------------ */
/* Starter data                                                        */
/*                                                                    */
/* Demo data is only created outside production. In production the    */
/* database starts empty except for one administrator account created */
/* from ADMIN_EMAIL / ADMIN_PASSWORD.                                 */
/* ------------------------------------------------------------------ */
export async function seedIfEmpty() {
  const count = db.query("SELECT COUNT(*) AS c FROM users").get().c;
  if (count > 0) return "existing";

  const isProd = process.env.NODE_ENV === "production";
  if (isProd || process.env.SEED_DEMO === "0") {
    const email = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
    const password = String(process.env.ADMIN_PASSWORD || "");
    const name = String(process.env.ADMIN_NAME || "Administrator").trim() || "Administrator";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error("Startup blocked: set ADMIN_EMAIL and ADMIN_PASSWORD (at least 12 characters) to create the first administrator.");
    }
    if (password.length < 12) {
      throw new Error("Startup blocked: ADMIN_PASSWORD must be at least 12 characters long.");
    }
    const hash = await Bun.password.hash(password, { algorithm: "bcrypt", cost: 12 });
    const id = db
      .prepare("INSERT INTO users (name, email, password_hash, role, status, phone, specialization, created_at) VALUES (?, ?, ?, 'admin', 'active', '', '', ?)")
      .run(name, email, hash, new Date().toISOString()).lastInsertRowid;
    logAudit({
      user: { id, name, role: "admin" },
      action: "admin_bootstrapped",
      entity: "user",
      entityId: id,
      details: "First administrator account created from environment configuration.",
      ip: "system",
    });
    return "bootstrap-admin";
  }

  const now = new Date();
  const daysAgo = (n) => new Date(now.getTime() - n * 86400000).toISOString();

  const hash = (pw) => Bun.password.hashSync(pw, { algorithm: "bcrypt", cost: 10 });

  const insertUser = db.prepare(
    `INSERT INTO users (name, email, password_hash, role, status, phone, specialization, created_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`
  );

  const adminId = insertUser.run("Ananya Sharma", "admin@meditrace.in", hash("Admin@123"), "admin", "+91 98450 11111", "", daysAgo(60)).lastInsertRowid;
  const doc1 = insertUser.run("Dr. Rajesh Mehta", "dr.mehta@meditrace.in", hash("Doctor@123"), "doctor", "+91 98450 22222", "Cardiology", daysAgo(55)).lastInsertRowid;
  const doc2 = insertUser.run("Dr. Priya Rao", "dr.rao@meditrace.in", hash("Doctor@123"), "doctor", "+91 98450 33333", "General Medicine", daysAgo(50)).lastInsertRowid;
  const reviewerId = insertUser.run("Kavita Nair", "reviewer@meditrace.in", hash("Reviewer@123"), "reviewer", "+91 98450 44444", "", daysAgo(48)).lastInsertRowid;
  const patUser1 = insertUser.run("Arjun Verma", "patient@meditrace.in", hash("Patient@123"), "patient", "+91 98450 55555", "", daysAgo(40)).lastInsertRowid;
  const patUser2 = insertUser.run("Sunita Iyer", "sunita@meditrace.in", hash("Patient@123"), "patient", "+91 98450 66666", "", daysAgo(35)).lastInsertRowid;

  const insertPatient = db.prepare(
    `INSERT INTO patients (full_name, dob, gender, blood_group, phone, address, emergency_contact, user_id, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const p1 = insertPatient.run("Arjun Verma", "1990-03-14", "Male", "B+", "+91 98450 55555", "12, Lake View Road, Bengaluru", "Neha Verma · +91 98450 77777", patUser1, adminId, daysAgo(40)).lastInsertRowid;
  const p2 = insertPatient.run("Sunita Iyer", "1978-08-22", "Female", "O+", "+91 98450 66666", "48, Green Park, Mysuru", "Karthik Iyer · +91 98450 88888", patUser2, adminId, daysAgo(35)).lastInsertRowid;
  const p3 = insertPatient.run("Rohan Das", "2015-01-10", "Male", "A+", "+91 98450 99999", "7, Temple Street, Mangaluru", "Sujata Das · +91 98450 12345", null, adminId, daysAgo(20)).lastInsertRowid;
  db.prepare("UPDATE patients SET guardian_name = ?, guardian_relation = ?, guardian_contact = ? WHERE id = ?").run("Sujata Das", "Mother", "+91 98450 12345", p3);
  const p4 = insertPatient.run("Meera Krishnan", "1965-11-05", "Female", "AB+", "+91 98450 13579", "22, Hill Side, Bengaluru", "Vikram Krishnan · +91 98450 24680", null, adminId, daysAgo(12)).lastInsertRowid;
  for (const pid of [p1, p2, p3, p4]) ensureConsentDefaults(pid, adminId, now.toISOString(), { source: "demo_seed", actorName: "Ananya Sharma" });

  const assign = db.prepare("INSERT INTO patient_doctors (patient_id, doctor_id) VALUES (?, ?)");
  assign.run(p1, doc1);
  assign.run(p2, doc1);
  assign.run(p2, doc2);
  assign.run(p3, doc2);
  assign.run(p4, doc1);
  assign.run(p4, doc2);

  const insertRecord = db.prepare(
    `INSERT INTO records (patient_id, doctor_id, title, visit_date, diagnosis, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const r1 = insertRecord.run(p1, doc1, "Cardiology follow-up", "2026-11-28", "Stable hypertension", "Blood pressure 128/82. Continue current medication. Review in 3 months.", daysAgo(22), daysAgo(22)).lastInsertRowid;
  const r2 = insertRecord.run(p1, doc1, "ECG review", "2026-10-15", "Normal sinus rhythm", "Resting ECG within normal limits. No signs of ischemia.", daysAgo(55), daysAgo(55)).lastInsertRowid;
  const r3 = insertRecord.run(p2, doc2, "Routine health check", "2026-12-02", "Type 2 diabetes — controlled", "HbA1c 6.9%. Advised diet control and daily walking.", daysAgo(18), daysAgo(18)).lastInsertRowid;
  const r4 = insertRecord.run(p2, doc1, "Cardiology consultation", "2026-12-08", "Chest tightness — evaluation pending", "Referred for stress test. No acute findings on examination.", daysAgo(12), daysAgo(12)).lastInsertRowid;
  const r5 = insertRecord.run(p3, doc2, "Pediatric fever", "2026-12-10", "Viral fever", "Fever for 2 days. Advised fluids and rest. Parent advised to return if fever persists.", daysAgo(10), daysAgo(10)).lastInsertRowid;
  const r6 = insertRecord.run(p4, doc1, "Echocardiogram review", "2026-12-12", "Mild mitral regurgitation", "Routine follow-up. No change from previous study.", daysAgo(8), daysAgo(8)).lastInsertRowid;

  const insertDoc = db.prepare(
    `INSERT INTO documents (patient_id, record_id, uploaded_by, title, doc_type, file_name, mime, size, content, status, reviewer_id, review_notes, reviewed_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const addPdf = (opts) => {
    const buf = makePdf(opts.title, opts.lines);
    insertDoc.run(
      opts.patient_id, opts.record_id ?? null, opts.uploaded_by, opts.title, opts.doc_type,
      opts.file_name, "application/pdf", buf.length, buf, opts.status,
      opts.reviewer_id ?? null, opts.review_notes ?? "", opts.reviewed_at ?? null, opts.created_at
    );
  };
  addPdf({
    patient_id: p1, record_id: r1, uploaded_by: doc1, title: "Blood pressure log — November", doc_type: "Lab Report",
    file_name: "bp-log-november.pdf", status: "approved", reviewer_id: reviewerId,
    review_notes: "Readings are complete and match the consultation note.", reviewed_at: daysAgo(20), created_at: daysAgo(21),
    lines: ["Patient: Arjun Verma", "Record: Cardiology follow-up (2026-11-28)", "Values: 128/82, 126/80, 130/84 (mmHg)", "Verified against consultation entry."],
  });
  addPdf({
    patient_id: p1, record_id: r2, uploaded_by: doc1, title: "Resting ECG report", doc_type: "Imaging",
    file_name: "resting-ecg.pdf", status: "approved", reviewer_id: reviewerId,
    review_notes: "Report is signed and dated correctly.", reviewed_at: daysAgo(52), created_at: daysAgo(54),
    lines: ["Patient: Arjun Verma", "Study: Resting ECG — 2026-10-15", "Impression: Normal sinus rhythm.", "Reviewer: Verified."],
  });
  addPdf({
    patient_id: p2, record_id: r4, uploaded_by: doc1, title: "Stress test referral", doc_type: "Prescription",
    file_name: "stress-test-referral.pdf", status: "pending", created_at: daysAgo(2),
    lines: ["Patient: Sunita Iyer", "Referred by: Dr. Rajesh Mehta (Cardiology)", "Test: Treadmill stress test", "Reason: Chest tightness on exertion."],
  });
  addPdf({
    patient_id: p2, record_id: r3, uploaded_by: doc2, title: "HbA1c lab report — December", doc_type: "Lab Report",
    file_name: "hba1c-dec.pdf", status: "approved", reviewer_id: reviewerId,
    review_notes: "Lab values legible and consistent with the note.", reviewed_at: daysAgo(15), created_at: daysAgo(16),
    lines: ["Patient: Sunita Iyer", "Test: HbA1c", "Result: 6.9%", "Reference range: below 7.0% for treated diabetes."],
  });
  addPdf({
    patient_id: p3, record_id: r5, uploaded_by: doc2, title: "Fever observation chart", doc_type: "Other",
    file_name: "fever-chart.pdf", status: "rejected", reviewer_id: reviewerId,
    review_notes: "Chart is missing the date and the signature of the attending clinician. Please re-upload.",
    reviewed_at: daysAgo(9), created_at: daysAgo(10),
    lines: ["Patient: Rohan Das", "Observation chart — temperature readings", "Note: Missing date and clinician signature."],
  });
  addPdf({
    patient_id: p4, record_id: r6, uploaded_by: doc1, title: "Echocardiogram report", doc_type: "Imaging",
    file_name: "echo-report.pdf", status: "pending", created_at: daysAgo(1),
    lines: ["Patient: Meera Krishnan", "Study: 2D Echocardiogram — 2026-12-12", "Impression: Mild mitral regurgitation. No change.", "Reported by: Dr. Rajesh Mehta."],
  });

  const audit = db.prepare(
    `INSERT INTO audit_logs (user_id, actor_name, actor_role, action, entity, entity_id, details, ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'seed', ?)`
  );
  audit.run(adminId, "Ananya Sharma", "admin", "system_seeded", "system", null, "Demo workspace created with sample users, patients, records and documents.", daysAgo(60));
  audit.run(doc1, "Dr. Rajesh Mehta", "doctor", "document_uploaded", "document", null, "Uploaded 4 sample documents for verification.", daysAgo(21));
  audit.run(reviewerId, "Kavita Nair", "reviewer", "document_reviewed", "document", null, "Approved blood pressure log — November.", daysAgo(20));
  audit.run(adminId, "Ananya Sharma", "admin", "patient_created", "patient", p4, "Created patient record: Meera Krishnan.", daysAgo(12));
  ensureAuditChain();
  return "demo";
}
