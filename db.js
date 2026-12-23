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

  ensureDemoData();
  return "demo";
}

/* ------------------------------------------------------------------ */
/* Idempotent demo account provisioning                               */
/*                                                                    */
/* Used when DEMO_LOGIN_ENABLED is true (or in non-production) to     */
/* ensure the four demo accounts exist without duplicating them.       */
/* ------------------------------------------------------------------ */
export function ensureDemoAccounts() {
  const hash = (pw) => Bun.password.hashSync(pw, { algorithm: "bcrypt", cost: 10 });
  const insertUser = db.prepare(
    `INSERT INTO users (name, email, password_hash, role, status, phone, specialization, created_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`
  );
  const now = new Date().toISOString();

  const staff = [
    { email: "admin@meditrace.in", name: "Ananya Sharma", role: "admin", password: "Admin@123", phone: "+91 98450 11111", specialization: "" },
    { email: "dr.mehta@meditrace.in", name: "Dr. Rajesh Mehta", role: "doctor", password: "Doctor@123", phone: "+91 98450 22222", specialization: "Cardiology" },
    { email: "dr.rao@meditrace.in", name: "Dr. Priya Rao", role: "doctor", password: "Doctor@123", phone: "+91 98450 33333", specialization: "General Medicine" },
    { email: "reviewer@meditrace.in", name: "Kavita Nair", role: "reviewer", password: "Reviewer@123", phone: "+91 98450 44444", specialization: "" },
  ];

  const ids = {};
  for (const a of staff) {
    const existing = db.query("SELECT id FROM users WHERE email = ?").get(a.email);
    if (existing) {
      ids[a.role] = existing.id;
      continue;
    }
    const id = insertUser.run(a.name, a.email, hash(a.password), a.role, a.phone, a.specialization, now).lastInsertRowid;
    ids[a.role] = id;
  }

  // Patient demo accounts (supporting users only; patient records are seeded by ensureDemoData).
  const patientAccounts = [
    { email: "patient@meditrace.in", name: "Arjun Verma", phone: "+91 98450 55555" },
    { email: "sunita@meditrace.in", name: "Sunita Iyer", phone: "+91 98450 66666" },
  ];
  for (const pa of patientAccounts) {
    const existing = db.query("SELECT id FROM users WHERE email = ?").get(pa.email);
    if (existing) continue;
    insertUser.run(pa.name, pa.email, hash("Patient@123"), "patient", pa.phone, "", now);
  }
}
export function ensureDemoData() {
  // Durable marker: skip if demo dataset already fully initialized.
  const marker = getSetting("demo_seed_version", null);
  if (marker === "1") return "existing";

  const now = new Date();
  const daysAgo = (n) => new Date(now.getTime() - n * 86400000).toISOString();

  const adminId = db.query("SELECT id FROM users WHERE email = ?").get("admin@meditrace.in")?.id;
  const doc1 = db.query("SELECT id FROM users WHERE email = ?").get("dr.mehta@meditrace.in")?.id;
  const doc2 = db.query("SELECT id FROM users WHERE email = ?").get("dr.rao@meditrace.in")?.id;
  const reviewerId = db.query("SELECT id FROM users WHERE email = ?").get("reviewer@meditrace.in")?.id;
  const patUser1 = db.query("SELECT id FROM users WHERE email = ?").get("patient@meditrace.in")?.id;
  const patUser2 = db.query("SELECT id FROM users WHERE email = ?").get("sunita@meditrace.in")?.id;
  if (!adminId || !doc1 || !doc2 || !reviewerId || !patUser1 || !patUser2) return "missing-users";
  const _runSeed = db.transaction(() => {
    const _hasDemoAudit = !!db.query("SELECT 1 FROM audit_logs WHERE action = 'system_seeded'").get();
    const audit = db.prepare(`INSERT INTO audit_logs (user_id, actor_name, actor_role, action, entity, entity_id, details, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'seed', ?)`);
    const insAccess = db.prepare(`INSERT INTO access_events (patient_id, user_id, actor_name, actor_role, action, entity, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insReq = db.prepare(`INSERT INTO data_requests (patient_id, requested_by, request_type, target, description, status, resolution, handled_by, handled_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insAi = db.prepare(`INSERT INTO ai_activity_logs (user_id, actor_name, actor_role, feature, status, model, prompt_tokens, output_tokens, total_tokens, details, created_at, activity_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

    const insertPatient = db.prepare(
      `INSERT INTO patients (full_name, dob, gender, blood_group, phone, address, emergency_contact, user_id, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    let p1 = db.query("SELECT id FROM patients WHERE full_name = 'Arjun Verma' AND user_id = ?").get(patUser1)?.id;
    if (!p1) p1 = insertPatient.run("Arjun Verma", "1990-03-14", "Male", "B+", "+91 98450 55555", "12, Lake View Road, Bengaluru", "Neha Verma · +91 98450 77777", patUser1, adminId, daysAgo(40)).lastInsertRowid;
    let p2 = db.query("SELECT id FROM patients WHERE full_name = ? AND user_id = ?").get("Sunita Iyer", patUser2)?.id;
    if (!p2) p2 = insertPatient.run("Sunita Iyer", "1978-08-22", "Female", "O+", "+91 98450 66666", "48, Green Park, Mysuru", "Karthik Iyer · +91 98450 88888", patUser2, adminId, daysAgo(35)).lastInsertRowid;
    let p3 = db.query("SELECT id FROM patients WHERE full_name = ? AND created_by = ? AND user_id IS NULL").get("Rohan Das", adminId)?.id;
    if (!p3) p3 = insertPatient.run("Rohan Das", "2015-01-10", "Male", "A+", "+91 98450 99999", "7, Temple Street, Mangaluru", "Sujata Das · +91 98450 12345", null, adminId, daysAgo(20)).lastInsertRowid;
    db.prepare("UPDATE patients SET guardian_name = ?, guardian_relation = ?, guardian_contact = ? WHERE id = ?").run("Sujata Das", "Mother", "+91 98450 12345", p3);
    let p4 = db.query("SELECT id FROM patients WHERE full_name = ? AND created_by = ? AND user_id IS NULL").get("Meera Krishnan", adminId)?.id;
    if (!p4) p4 = insertPatient.run("Meera Krishnan", "1965-11-05", "Female", "AB+", "+91 98450 13579", "22, Hill Side, Bengaluru", "Vikram Krishnan · +91 98450 24680", null, adminId, daysAgo(12)).lastInsertRowid;
    for (const pid of [p1, p2, p3, p4]) ensureConsentDefaults(pid, adminId, now.toISOString(), { source: "demo_seed", actorName: "Ananya Sharma" });
    // One patient withdraws care-sharing consent to demonstrate privacy controls.
    if (!_hasDemoAudit) {
      recordConsentChange({ patientId: p1, type: "care_sharing", granted: false, userId: patUser1, actorName: "Arjun Verma", source: "patient_portal", reason: "Withdrew consent to share records with the care team.", at: daysAgo(5) });
    }

    const assign = db.prepare("INSERT OR IGNORE INTO patient_doctors (patient_id, doctor_id) VALUES (?, ?)");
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
    let r1 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(p1, "Cardiology follow-up", "2026-11-28")?.id;
    if (!r1) r1 = insertRecord.run(p1, doc1, "Cardiology follow-up", "2026-11-28", "Stable hypertension", "Blood pressure 128/82. Continue current medication. Review in 3 months.", daysAgo(22), daysAgo(22)).lastInsertRowid;
    let r2 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(p1, "ECG review", "2026-10-15")?.id;
    if (!r2) r2 = insertRecord.run(p1, doc1, "ECG review", "2026-10-15", "Normal sinus rhythm", "Resting ECG within normal limits. No signs of ischemia.", daysAgo(55), daysAgo(55)).lastInsertRowid;
    let r3 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(p2, "Routine health check", "2026-12-02")?.id;
    if (!r3) r3 = insertRecord.run(p2, doc2, "Routine health check", "2026-12-02", "Type 2 diabetes — controlled", "HbA1c 6.9%. Advised diet control and daily walking.", daysAgo(18), daysAgo(18)).lastInsertRowid;
    let r4 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(p2, "Cardiology consultation", "2026-12-08")?.id;
    if (!r4) r4 = insertRecord.run(p2, doc1, "Cardiology consultation", "2026-12-08", "Chest tightness — evaluation pending", "Referred for stress test. No acute findings on examination.", daysAgo(12), daysAgo(12)).lastInsertRowid;
    let r5 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(p3, "Pediatric fever", "2026-12-10")?.id;
    if (!r5) r5 = insertRecord.run(p3, doc2, "Pediatric fever", "2026-12-10", "Viral fever", "Fever for 2 days. Advised fluids and rest. Parent advised to return if fever persists.", daysAgo(10), daysAgo(10)).lastInsertRowid;
    let r6 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(p4, "Echocardiogram review", "2026-12-12")?.id;
    if (!r6) r6 = insertRecord.run(p4, doc1, "Echocardiogram review", "2026-12-12", "Mild mitral regurgitation", "Routine follow-up. No change from previous study.", daysAgo(8), daysAgo(8)).lastInsertRowid;

    const insertDoc = db.prepare(
      `INSERT INTO documents (patient_id, record_id, uploaded_by, title, doc_type, file_name, mime, size, content, status, reviewer_id, review_notes, reviewed_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const addPdf = (opts) => {
      const existing = db.query("SELECT id FROM documents WHERE patient_id = ? AND title = ?").get(opts.patient_id, opts.title);
      if (existing) return existing.id;
      const buf = makePdf(opts.title, opts.lines);
      const res = insertDoc.run(
        opts.patient_id, opts.record_id ?? null, opts.uploaded_by, opts.title, opts.doc_type,
        opts.file_name, "application/pdf", buf.length, buf, opts.status,
        opts.reviewer_id ?? null, opts.review_notes ?? "", opts.reviewed_at ?? null, opts.created_at
      );
      return res.lastInsertRowid;
    };
    const docBp = addPdf({
      patient_id: p1, record_id: r1, uploaded_by: doc1, title: "Blood pressure log — November", doc_type: "Lab Report",
      file_name: "bp-log-november.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "Readings are complete and match the consultation note.", reviewed_at: daysAgo(20), created_at: daysAgo(21),
      lines: ["Patient: Arjun Verma", "Record: Cardiology follow-up (2026-11-28)", "Values: 128/82, 126/80, 130/84 (mmHg)", "Verified against consultation entry."],
    });
    const docEcg = addPdf({
      patient_id: p1, record_id: r2, uploaded_by: doc1, title: "Resting ECG report", doc_type: "Imaging",
      file_name: "resting-ecg.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "Report is signed and dated correctly.", reviewed_at: daysAgo(52), created_at: daysAgo(54),
      lines: ["Patient: Arjun Verma", "Study: Resting ECG — 2026-10-15", "Impression: Normal sinus rhythm.", "Reviewer: Verified."],
    });
    const docStress = addPdf({
      patient_id: p2, record_id: r4, uploaded_by: doc1, title: "Stress test referral", doc_type: "Prescription",
      file_name: "stress-test-referral.pdf", status: "pending", created_at: daysAgo(2),
      lines: ["Patient: Sunita Iyer", "Referred by: Dr. Rajesh Mehta (Cardiology)", "Test: Treadmill stress test", "Reason: Chest tightness on exertion."],
    });
    const docHba1c = addPdf({
      patient_id: p2, record_id: r3, uploaded_by: doc2, title: "HbA1c lab report — December", doc_type: "Lab Report",
      file_name: "hba1c-dec.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "Lab values legible and consistent with the note.", reviewed_at: daysAgo(15), created_at: daysAgo(16),
      lines: ["Patient: Sunita Iyer", "Test: HbA1c", "Result: 6.9%", "Reference range: below 7.0% for treated diabetes."],
    });
    const docFever = addPdf({
      patient_id: p3, record_id: r5, uploaded_by: doc2, title: "Fever observation chart", doc_type: "Other",
      file_name: "fever-chart.pdf", status: "rejected", reviewer_id: reviewerId,
      review_notes: "Chart is missing the date and the signature of the attending clinician. Please re-upload.",
      reviewed_at: daysAgo(9), created_at: daysAgo(10),
      lines: ["Patient: Rohan Das", "Observation chart — temperature readings", "Note: Missing date and clinician signature."],
    });
    const docEcho = addPdf({
      patient_id: p4, record_id: r6, uploaded_by: doc1, title: "Echocardiogram report", doc_type: "Imaging",
      file_name: "echo-report.pdf", status: "pending", created_at: daysAgo(1),
      lines: ["Patient: Meera Krishnan", "Study: 2D Echocardiogram — 2026-12-12", "Impression: Mild mitral regurgitation. No change.", "Reported by: Dr. Rajesh Mehta."],
    });
    const docDischarge = addPdf({
      patient_id: p4, record_id: null, uploaded_by: doc1, title: "Discharge summary — December", doc_type: "Discharge Summary",
      file_name: "discharge-summary-dec.pdf", status: "pending", created_at: daysAgo(3),
      lines: ["Patient: Meera Krishnan", "Discharge summary — December", "Advised rest and follow-up in 2 weeks.", "Uploaded for verification."],
    });
    const docConsult = addPdf({
      patient_id: p2, record_id: null, uploaded_by: doc2, title: "Consultation note — follow-up", doc_type: "Consultation Note",
      file_name: "consultation-note.pdf", status: "rejected", reviewer_id: reviewerId,
      review_notes: "Note is missing the clinician signature. Please re-upload.", reviewed_at: daysAgo(4), created_at: daysAgo(5),
      lines: ["Patient: Sunita Iyer", "Consultation note — follow-up", "Plan: continue current treatment.", "Reviewer: signature missing."],
    });

    if (!_hasDemoAudit) {
        audit.run(adminId, "Ananya Sharma", "admin", "system_seeded", "system", null, "Demo workspace created with sample users, patients, records and documents.", daysAgo(60));
        audit.run(doc1, "Dr. Rajesh Mehta", "doctor", "record_created", "record", r1, "Created record: Cardiology follow-up for Arjun Verma.", daysAgo(22));
        audit.run(doc1, "Dr. Rajesh Mehta", "doctor", "document_uploaded", "document", null, "Uploaded 6 sample documents for verification.", daysAgo(21));
        audit.run(reviewerId, "Kavita Nair", "reviewer", "document_reviewed", "document", docBp, "Approved blood pressure log — November.", daysAgo(20));
        audit.run(reviewerId, "Kavita Nair", "reviewer", "document_reviewed", "document", docFever, "Rejected fever observation chart — missing signature.", daysAgo(9));
        audit.run(adminId, "Ananya Sharma", "admin", "patient_created", "patient", p4, "Created patient record: Meera Krishnan.", daysAgo(12));
        audit.run(patUser1, "Arjun Verma", "patient", "consent_updated", "patient", p1, "Withdrew care-sharing consent.", daysAgo(5));

        // Access history: doctor record views and document downloads.
        insAccess.run(p1, doc1, "Dr. Rajesh Mehta", "doctor", "viewed_record", "patient", p1, "Opened Arjun Verma's health record.", daysAgo(25));
        insAccess.run(p2, doc1, "Dr. Rajesh Mehta", "doctor", "viewed_record", "patient", p2, "Opened Sunita Iyer's health record.", daysAgo(20));
        insAccess.run(p1, doc1, "Dr. Rajesh Mehta", "doctor", "accessed_document", "document", docBp, 'Downloaded "Blood pressure log — November" for Arjun Verma.', daysAgo(24));
        insAccess.run(p3, doc2, "Dr. Priya Rao", "doctor", "viewed_record", "patient", p3, "Opened Rohan Das's health record.", daysAgo(15));
        insAccess.run(p4, doc2, "Dr. Priya Rao", "doctor", "accessed_document", "document", docEcho, 'Previewed "Echocardiogram report" for Meera Krishnan.', daysAgo(7));
        insAccess.run(p2, reviewerId, "Kavita Nair", "reviewer", "accessed_document", "document", docStress, 'Previewed "Stress test referral" for Sunita Iyer.', daysAgo(3));
        insAccess.run(p1, patUser1, "Arjun Verma", "patient", "data_exported", "patient", p1, "Patient exported a copy of their own health record data.", daysAgo(2));

        // Patient data requests: correction, erasure, export.
        insReq.run(p1, patUser1, "correction", "Blood pressure medication", "Please correct the dosage note in the cardiology follow-up record.", "open", "", null, null, daysAgo(4), daysAgo(4));
        insReq.run(p2, patUser2, "erasure", "Old lab report", "Request removal of the outdated HbA1c report from December.", "in_review", "", adminId, null, daysAgo(6), daysAgo(3));
        insReq.run(p2, patUser2, "export", "Full record export", "Request a full copy of my health record.", "approved", "Export prepared and shared with the patient.", adminId, daysAgo(1), daysAgo(8), daysAgo(1));
        audit.run(patUser1, "Arjun Verma", "patient", "data_request_created", "patient", p1, "Raised a data correction request (#1).", daysAgo(4));
        audit.run(adminId, "Ananya Sharma", "admin", "data_request_updated", "patient", p2, "Data request #3 marked approved.", daysAgo(1));

        // AI activity metadata (no raw medical text or prompts).
        insAi.run(adminId, "Ananya Sharma", "admin", "analytics", "success", "gemini-2.0-flash", 120, 80, 200, "range=30d, patients=4", daysAgo(1), null);
        insAi.run(adminId, "Ananya Sharma", "admin", "history", "success", "gemini-2.0-flash", 60, 40, 100, "rows=8", daysAgo(1), null);
        insAi.run(doc1, "Dr. Rajesh Mehta", "doctor", "document_intelligence", "success", "gemini-2.0-flash", 300, 150, 450, "mime=application/pdf, pages=2", daysAgo(20), null);
        insAi.run(doc1, "Dr. Rajesh Mehta", "doctor", "document_intelligence", "error", "gemini-2.0-flash", 200, 0, 200, "error=empty_text", daysAgo(19), null);
        insAi.run(doc1, "Dr. Rajesh Mehta", "doctor", "patient_summary", "success", "gemini-2.0-flash", 250, 120, 370, "patient_id=" + p2, daysAgo(18), null);
        insAi.run(doc1, "Dr. Rajesh Mehta", "doctor", "assistant", "success", "gemini-2.0-flash", 180, 90, 270, "role=doctor", daysAgo(17), null);
        insAi.run(doc2, "Dr. Priya Rao", "doctor", "patient_summary", "success", "gemini-2.0-flash", 260, 130, 390, "patient_id=" + p3, daysAgo(14), null);
        insAi.run(doc2, "Dr. Priya Rao", "doctor", "smart_search", "success", "gemini-2.0-flash", 100, 60, 160, "query=lab reports", daysAgo(13), null);
        insAi.run(patUser1, "Arjun Verma", "patient", "assistant", "success", "gemini-2.0-flash", 90, 50, 140, "role=patient", daysAgo(4), null);
        insAi.run(reviewerId, "Kavita Nair", "reviewer", "document_intelligence", "success", "gemini-2.0-flash", 220, 110, 330, "mime=application/pdf", daysAgo(8), null);

    }
    /* ---------------------------------------------------------------- */
    /* Five-hospital showcase case (DEMONSTRATION DATA)                   */
    /* ---------------------------------------------------------------- */
    // Fictional 68-year-old patient with diabetes and heart disease, seen
    // across five invented hospitals. All content below is demonstration
    // data only and is clearly labelled as such.
    let showPatient = db.query("SELECT id FROM patients WHERE full_name = ? AND created_by = ? AND user_id IS NULL AND address LIKE '%DEMONSTRATION DATA%'").get("Ramesh Kulkarni", adminId)?.id;
    if (!showPatient) showPatient = insertPatient.run(
      "Ramesh Kulkarni", "1958-04-12", "Male", "O+", "+91 98450 10101",
      "15, Showcase Lane, Bengaluru (DEMONSTRATION DATA)", "Lakshmi Kulkarni · +91 98450 20202", null, adminId, daysAgo(180)
    ).lastInsertRowid;
    ensureConsentDefaults(showPatient, adminId, now.toISOString(), { source: "demo_seed", actorName: "Ananya Sharma" });
    assign.run(showPatient, doc1);
    assign.run(showPatient, doc2);

    const H1 = "Lakeview Heart Centre";
    const H2 = "Greenfield Diabetes Clinic";
    const H3 = "Riverside General Hospital";
    const H4 = "Hilltop Multispecialty";
    const H5 = "Coastal Cardiac Institute";

    let rS1 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(showPatient, "Cardiology consultation — initial", "2025-03-10")?.id;
    if (!rS1) rS1 = insertRecord.run(showPatient, doc1, "Cardiology consultation — initial", "2025-03-10", "Coronary artery disease — suspected", "Initial cardiology evaluation. ECG and echocardiogram ordered. (DEMONSTRATION DATA)", daysAgo(652), daysAgo(652)).lastInsertRowid;
    let rS2 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(showPatient, "Diabetes diagnosis — baseline", "2025-04-15")?.id;
    if (!rS2) rS2 = insertRecord.run(showPatient, doc2, "Diabetes diagnosis — baseline", "2025-04-15", "Type 2 diabetes mellitus — newly diagnosed", "Baseline HbA1c 7.2%. Started metformin 500mg twice daily. (DEMONSTRATION DATA)", daysAgo(616), daysAgo(616)).lastInsertRowid;
    let rS3 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(showPatient, "Hypertension follow-up", "2025-06-20")?.id;
    if (!rS3) rS3 = insertRecord.run(showPatient, doc2, "Hypertension follow-up", "2025-06-20", "Hypertension — controlled", "Blood pressure 138/86 mmHg. Continue lisinopril. (DEMONSTRATION DATA)", daysAgo(550), daysAgo(550)).lastInsertRowid;
    let rS4 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(showPatient, "Medication review", "2025-09-05")?.id;
    if (!rS4) rS4 = insertRecord.run(showPatient, doc1, "Medication review", "2025-09-05", "Medication adjustment", "Added aspirin 75mg once daily. Reviewed for interactions. (DEMONSTRATION DATA)", daysAgo(473), daysAgo(473)).lastInsertRowid;
    let rS5 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(showPatient, "Stress test evaluation", "2025-11-12")?.id;
    if (!rS5) rS5 = insertRecord.run(showPatient, doc1, "Stress test evaluation", "2025-11-12", "Exertional chest pain — evaluation", "Treadmill stress test scheduled and reported. (DEMONSTRATION DATA)", daysAgo(405), daysAgo(405)).lastInsertRowid;
    let rS6 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(showPatient, "Diabetes follow-up", "2026-01-18")?.id;
    if (!rS6) rS6 = insertRecord.run(showPatient, doc2, "Diabetes follow-up", "2026-01-18", "Type 2 diabetes — suboptimal control", "HbA1c 7.8% — rising trend. Adjusted metformin dose. (DEMONSTRATION DATA)", daysAgo(338), daysAgo(338)).lastInsertRowid;
    let rS7 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(showPatient, "Medication interaction review", "2026-03-22")?.id;
    if (!rS7) rS7 = insertRecord.run(showPatient, doc1, "Medication interaction review", "2026-03-22", "Potential drug interaction flagged", "Review of metformin with newly added prescription. (DEMONSTRATION DATA)", daysAgo(275), daysAgo(275)).lastInsertRowid;
    let rS8 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(showPatient, "Echocardiogram follow-up", "2026-05-30")?.id;
    if (!rS8) rS8 = insertRecord.run(showPatient, doc1, "Echocardiogram follow-up", "2026-05-30", "Mild left ventricular dysfunction", "Ejection fraction 48%. (DEMONSTRATION DATA)", daysAgo(206), daysAgo(206)).lastInsertRowid;
    let rS9 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(showPatient, "Acute chest pain — observed", "2026-08-14")?.id;
    if (!rS9) rS9 = insertRecord.run(showPatient, doc1, "Acute chest pain — observed", "2026-08-14", "Chest pain — observed and discharged", "Admitted for observation, discharged stable. (DEMONSTRATION DATA)", daysAgo(130), daysAgo(130)).lastInsertRowid;
    let rS10 = db.query("SELECT id FROM records WHERE patient_id = ? AND title = ? AND visit_date = ?").get(showPatient, "Combined follow-up", "2026-10-05")?.id;
    if (!rS10) rS10 = insertRecord.run(showPatient, doc2, "Combined follow-up", "2026-10-05", "Combined diabetes and cardiac follow-up", "HbA1c 9.1% — poor control. Medication review. (DEMONSTRATION DATA)", daysAgo(78), daysAgo(78)).lastInsertRowid;

    // Helper that inserts a document and rewrites its PDF content with the real id.
    const addShowcaseDoc = (spec) => {
      const existing = db.query("SELECT id FROM documents WHERE patient_id = ? AND title = ?").get(spec.patient_id, spec.title);
      if (existing) return existing.id;
      const placeholder = spec.lines.map((l) => l.replace("{DOCID}", "PENDING"));
      const buf = makePdf(spec.title, placeholder);
      const res = insertDoc.run(
        spec.patient_id, spec.record_id ?? null, spec.uploaded_by, spec.title, spec.doc_type,
        spec.file_name, "application/pdf", buf.length, buf, spec.status,
        spec.reviewer_id ?? null, spec.review_notes ?? "", spec.reviewed_at ?? null, spec.created_at
      );
      const id = res.lastInsertRowid;
      const finalLines = spec.lines.map((l) => l.replace("{DOCID}", id));
      const finalBuf = makePdf(spec.title, finalLines);
      db.prepare("UPDATE documents SET content = ?, size = ? WHERE id = ?").run(finalBuf, finalBuf.length, id);
      return id;
    };

    const docS1 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS1, uploaded_by: doc1, title: "Cardiology consultation note — " + H1,
      doc_type: "Consultation Note", file_name: "showcase-01.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "Consultation note is complete and signed. (DEMONSTRATION DATA)", reviewed_at: daysAgo(640), created_at: daysAgo(650),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2025-03-10",
        "Hospital: " + H1,
        "Attending: Dr. Rajesh Mehta (Cardiology)",
        "Diagnosis: Coronary artery disease — suspected.",
        "ExtractedFact[verified]: Diagnosis = coronary artery disease (source: page 1, clinician assessment).",
        "ExtractedFact[unverified]: Family history of myocardial infarction (source: page 1, patient-reported, not confirmed).",
      ],
    });
    const docS2 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS1, uploaded_by: doc1, title: "Resting ECG report — " + H1,
      doc_type: "Imaging", file_name: "showcase-02.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "ECG report signed and dated. (DEMONSTRATION DATA)", reviewed_at: daysAgo(638), created_at: daysAgo(648),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2025-03-10",
        "Hospital: " + H1,
        "Study: Resting ECG",
        "Impression: Sinus rhythm with nonspecific ST-T changes.",
        "ExtractedFact[verified]: Rhythm = sinus rhythm (source: page 1, ECG tracing).",
        "ExtractedFact[verified]: ST-T changes = nonspecific (source: page 1, cardiologist interpretation).",
      ],
    });
    const docS3 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS2, uploaded_by: doc2, title: "HbA1c lab report — baseline — " + H2,
      doc_type: "Lab Report", file_name: "showcase-03.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "Lab values legible. (DEMONSTRATION DATA)", reviewed_at: daysAgo(600), created_at: daysAgo(614),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2025-04-15",
        "Hospital: " + H2,
        "Test: HbA1c",
        "Result: 7.2%",
        "Reference: below 7.0% for treated diabetes.",
        "ExtractedFact[verified]: HbA1c = 7.2% (source: page 1, lab table).",
      ],
    });
    const docS4 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS2, uploaded_by: doc2, title: "Prescription — metformin (undated) — " + H2,
      doc_type: "Prescription", file_name: "showcase-04.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "Prescription accepted; date missing on source document. (DEMONSTRATION DATA)", reviewed_at: daysAgo(610), created_at: daysAgo(613),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: not specified (undated prescription — demonstration scenario)",
        "Hospital: " + H2,
        "Medication: Metformin 500mg, twice daily.",
        "ExtractedFact[unverified]: Dosage timing (source: page 1, handwritten, low confidence).",
      ],
    });
    const docS5 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS3, uploaded_by: doc2, title: "Blood pressure log — " + H3,
      doc_type: "Lab Report", file_name: "showcase-05.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "Readings complete. (DEMONSTRATION DATA)", reviewed_at: daysAgo(540), created_at: daysAgo(548),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2025-06-20",
        "Hospital: " + H3,
        "Readings: 138/86, 140/88, 136/84 mmHg.",
        "ExtractedFact[verified]: Systolic range 136-140 mmHg (source: page 1, log table).",
      ],
    });
    const docS6 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS3, uploaded_by: doc2, title: "Lipid profile — " + H3,
      doc_type: "Lab Report", file_name: "showcase-06.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "Lipids reviewed. (DEMONSTRATION DATA)", reviewed_at: daysAgo(538), created_at: daysAgo(546),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2025-06-20",
        "Hospital: " + H3,
        "Total cholesterol: 212 mg/dL (high). LDL: 138 mg/dL (high). HDL: 42 mg/dL.",
        "ExtractedFact[verified]: LDL = 138 mg/dL (source: page 1, lab table).",
        "ExtractedFact[unverified]: Diet adherence (source: page 2, patient-reported).",
      ],
    });
    const docS7 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS4, uploaded_by: doc1, title: "Medication adjustment note — " + H4,
      doc_type: "Consultation Note", file_name: "showcase-07.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "Medication changes documented. (DEMONSTRATION DATA)", reviewed_at: daysAgo(460), created_at: daysAgo(470),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2025-09-05",
        "Hospital: " + H4,
        "Change: Added aspirin 75mg once daily.",
        "Potential interaction note: aspirin with existing regimen — monitor.",
        "ExtractedFact[verified]: Aspirin 75mg OD added (source: page 1, prescription).",
        "ExtractedFact[unverified]: Bleeding risk assessment (source: page 1, clinician note, not scored).",
      ],
    });
    const docS8 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS5, uploaded_by: doc1, title: "Treadmill stress test report — " + H5,
      doc_type: "Imaging", file_name: "showcase-08.pdf", status: "pending", created_at: daysAgo(400),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2025-11-12",
        "Hospital: " + H5,
        "Test: Treadmill stress test.",
        "Result: Negative for ischemia at target heart rate.",
        "ExtractedFact[unverified]: Exercise tolerance (source: page 1, test report, pending verification).",
      ],
    });
    const docS9 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS6, uploaded_by: doc2, title: "HbA1c lab report — repeat — " + H1,
      doc_type: "Lab Report", file_name: "showcase-09.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "HbA1c trend reviewed. (DEMONSTRATION DATA)", reviewed_at: daysAgo(320), created_at: daysAgo(335),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2026-01-18",
        "Hospital: " + H1,
        "Test: HbA1c",
        "Result: 7.8%",
        "Reference: below 7.0% for treated diabetes.",
        "ExtractedFact[verified]: HbA1c = 7.8% (source: page 1, lab table).",
        "Trend: rising (7.2% -> 7.8%).",
      ],
    });
    const docS10 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS2, uploaded_by: doc2, title: "Allergy declaration (penicillin) — " + H2,
      doc_type: "Consultation Note", file_name: "showcase-10.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "Allergy recorded as patient-reported. (DEMONSTRATION DATA)", reviewed_at: daysAgo(600), created_at: daysAgo(612),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2025-04-15",
        "Hospital: " + H2,
        "Allergy: Penicillin (patient-reported).",
        "ExtractedFact[unverified]: Penicillin allergy (source: page 1, patient-reported, not confirmed).",
        "Scenario: conflicting allergy information.",
      ],
    });
    const docS11 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS4, uploaded_by: doc1, title: "Allergy declaration (none) — " + H4,
      doc_type: "Consultation Note", file_name: "showcase-11.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "Allergy status verified by clinician. (DEMONSTRATION DATA)", reviewed_at: daysAgo(455), created_at: daysAgo(468),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2025-09-05",
        "Hospital: " + H4,
        "Allergies: No known drug allergies.",
        "ExtractedFact[verified]: No known drug allergies (source: page 1, clinician-verified).",
        "Scenario: conflicting allergy information.",
      ],
    });
    const docS12 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS7, uploaded_by: doc1, title: "Medication interaction review — " + H2,
      doc_type: "Consultation Note", file_name: "showcase-12.pdf", status: "pending", created_at: daysAgo(270),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2026-03-22",
        "Hospital: " + H2,
        "Potential interaction: metformin with newly added prescription.",
        "Recommendation: monitor renal function and glucose.",
        "ExtractedFact[unverified]: Interaction severity (source: page 1, clinical judgement, pending verification).",
        "Scenario: potential medication interaction.",
      ],
    });
    const docS13 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS8, uploaded_by: doc1, title: "Echocardiogram report — " + H3,
      doc_type: "Imaging", file_name: "showcase-13.pdf", status: "pending", created_at: daysAgo(200),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2026-05-30",
        "Hospital: " + H3,
        "Study: 2D Echocardiogram.",
        "Impression: Mild left ventricular dysfunction. Ejection fraction 48%.",
        "ExtractedFact[verified]: Ejection fraction = 48% (source: page 1, echo report).",
      ],
    });
    const docS14 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS9, uploaded_by: doc1, title: "Discharge summary — " + H4,
      doc_type: "Discharge Summary", file_name: "showcase-14.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "Discharge summary complete. (DEMONSTRATION DATA)", reviewed_at: daysAgo(120), created_at: daysAgo(128),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2026-08-14",
        "Hospital: " + H4,
        "Admission: acute chest pain; observed and discharged stable.",
        "ExtractedFact[verified]: Discharge status = stable (source: page 1, discharge note).",
      ],
    });
    const docS15 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS10, uploaded_by: doc2, title: "Sensitive document — mental health screening (restricted) — " + H5,
      doc_type: "Consultation Note", file_name: "showcase-15.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "Restricted access: treating clinician only. (DEMONSTRATION DATA)", reviewed_at: daysAgo(70), created_at: daysAgo(76),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2026-10-05",
        "Hospital: " + H5,
        "Sensitivity: HIGH — restricted access.",
        "Visibility: assigned doctor and admin only; reviewer limited; patient self-access excluded. (DEMONSTRATION DATA)",
        "ExtractedFact[unverified]: Mood screening result (source: page 1, questionnaire, not scored).",
        "Scenario: sensitive medical document with restricted access.",
      ],
    });
    db.prepare("UPDATE documents SET sensitivity = 'high' WHERE id = ?").run(docS15);
    const docS16 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS10, uploaded_by: doc2, title: "HbA1c lab report — latest — " + H5,
      doc_type: "Lab Report", file_name: "showcase-16.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "HbA1c worsening trend noted. (DEMONSTRATION DATA)", reviewed_at: daysAgo(60), created_at: daysAgo(75),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2026-10-05",
        "Hospital: " + H5,
        "Test: HbA1c",
        "Result: 9.1%",
        "Reference: below 7.0% for treated diabetes.",
        "ExtractedFact[verified]: HbA1c = 9.1% (source: page 1, lab table).",
        "Trend: rising (7.2% -> 7.8% -> 9.1%).",
        "Scenario: repeated HbA1c tests with abnormal trend.",
      ],
    });
    const docS17 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS10, uploaded_by: doc2, title: "Prescription — updated regimen — " + H5,
      doc_type: "Prescription", file_name: "showcase-17.pdf", status: "pending", created_at: daysAgo(70),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2026-10-05",
        "Hospital: " + H5,
        "Medication: Metformin 1000mg twice daily; added glipizide 5mg.",
        "ExtractedFact[unverified]: Glipizide addition (source: page 1, handwritten, pending verification).",
      ],
    });
    const docS18 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS1, uploaded_by: doc1, title: "Renal function panel — " + H1,
      doc_type: "Lab Report", file_name: "showcase-18.pdf", status: "approved", reviewer_id: reviewerId,
      review_notes: "Renal function acceptable. (DEMONSTRATION DATA)", reviewed_at: daysAgo(620), created_at: daysAgo(630),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2025-03-10",
        "Hospital: " + H1,
        "Creatinine: 1.1 mg/dL. eGFR: 62 mL/min.",
        "ExtractedFact[verified]: Creatinine = 1.1 mg/dL (source: page 1, lab table).",
      ],
    });
    const docS19 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS9, uploaded_by: doc1, title: "Consultation note — follow-up (rejected) — " + H4,
      doc_type: "Consultation Note", file_name: "showcase-19.pdf", status: "rejected", reviewer_id: reviewerId,
      review_notes: "Note is missing the clinician signature. Please re-upload. (DEMONSTRATION DATA)", reviewed_at: daysAgo(125), created_at: daysAgo(129),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2026-08-14",
        "Hospital: " + H4,
        "Plan: continue current treatment and review medications.",
        "Reviewer: signature missing.",
      ],
    });
    const docS20 = addShowcaseDoc({
      patient_id: showPatient, record_id: rS8, uploaded_by: doc1, title: "Chest X-ray — " + H3,
      doc_type: "Imaging", file_name: "showcase-20.pdf", status: "pending", created_at: daysAgo(195),
      lines: [
        "DEMONSTRATION DATA — fictional record, not a real patient.",
        "Patient: Ramesh Kulkarni (age 68) [showcase case]",
        "Document ID: {DOCID}",
        "Page: 1",
        "Date: 2026-05-30",
        "Hospital: " + H3,
        "Study: Chest X-ray.",
        "Impression: No acute cardiopulmonary abnormality.",
        "ExtractedFact[unverified]: Cardiomegaly assessment (source: page 1, radiology report, pending verification).",
      ],
    });

    if (!_hasDemoAudit) {
      // Access events for the showcase patient.
      insAccess.run(showPatient, doc1, "Dr. Rajesh Mehta", "doctor", "viewed_record", "patient", showPatient, "Opened showcase patient health record. (DEMONSTRATION DATA)", daysAgo(300));
      insAccess.run(showPatient, doc2, "Dr. Priya Rao", "doctor", "viewed_record", "patient", showPatient, "Opened showcase patient health record. (DEMONSTRATION DATA)", daysAgo(250));
      insAccess.run(showPatient, doc1, "Dr. Rajesh Mehta", "doctor", "accessed_document", "document", docS15, 'Previewed sensitive document for showcase patient (restricted). (DEMONSTRATION DATA)', daysAgo(60));
      insAccess.run(showPatient, reviewerId, "Kavita Nair", "reviewer", "accessed_document", "document", docS8, 'Previewed stress test report for showcase patient. (DEMONSTRATION DATA)', daysAgo(30));

      // Data request for the showcase patient.
      insReq.run(showPatient, adminId, "correction", "Medication list", "Please correct the metformin dosage note in the diabetes record. (DEMONSTRATION DATA)", "open", "", null, null, daysAgo(10), daysAgo(10));

      // Audit entries for the showcase case.
      audit.run(adminId, "Ananya Sharma", "admin", "patient_created", "patient", showPatient, "Created showcase patient record: Ramesh Kulkarni (demonstration data).", daysAgo(180));
      audit.run(doc1, "Dr. Rajesh Mehta", "doctor", "document_uploaded", "document", docS1, "Uploaded showcase documents for verification. (DEMONSTRATION DATA)", daysAgo(650));
      audit.run(reviewerId, "Kavita Nair", "reviewer", "document_reviewed", "document", docS3, "Approved HbA1c lab report — baseline (showcase). (DEMONSTRATION DATA)", daysAgo(600));
      audit.run(reviewerId, "Kavita Nair", "reviewer", "document_reviewed", "document", docS19, "Rejected consultation note — missing signature (showcase). (DEMONSTRATION DATA)", daysAgo(125));

      // AI activity for the showcase case.
      insAi.run(doc1, "Dr. Rajesh Mehta", "doctor", "document_intelligence", "success", "gemini-2.0-flash", 280, 140, 420, "patient_id=" + showPatient + " (showcase)", daysAgo(300), null);
      insAi.run(doc1, "Dr. Rajesh Mehta", "doctor", "patient_summary", "success", "gemini-2.0-flash", 260, 130, 390, "patient_id=" + showPatient + " (showcase)", daysAgo(200), null);
    }

    ensureAuditChain();
    setSetting("demo_seed_version", "1", null);
  });
  _runSeed();
  return "demo";
}
