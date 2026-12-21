-- Security audit upgrade: versioned consent with history, guardian details
-- for minors, patient data requests, idle session tracking and a stored
-- audit-chain head so tail truncation is detected.

ALTER TABLE patients ADD COLUMN guardian_name TEXT NOT NULL DEFAULT '';
ALTER TABLE patients ADD COLUMN guardian_relation TEXT NOT NULL DEFAULT '';
ALTER TABLE patients ADD COLUMN guardian_contact TEXT NOT NULL DEFAULT '';

ALTER TABLE consents ADD COLUMN notice_version TEXT NOT NULL DEFAULT '';
ALTER TABLE consents ADD COLUMN granted_at TEXT;
ALTER TABLE consents ADD COLUMN withdrawn_at TEXT;
ALTER TABLE consents ADD COLUMN source TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS consent_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  consent_type TEXT NOT NULL,
  granted INTEGER NOT NULL CHECK (granted IN (0,1)),
  notice_version TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  changed_by INTEGER,
  changed_by_name TEXT NOT NULL DEFAULT '',
  changed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_consent_history_patient ON consent_history(patient_id, id);

-- Keep a history record for consent choices made before versioning existed.
INSERT INTO consent_history (patient_id, consent_type, granted, notice_version, source, reason, changed_by, changed_by_name, changed_at)
  SELECT patient_id, consent_type, granted, 'pre-versioned', 'migration', 'Imported from existing consent row.', updated_by, 'System', updated_at
  FROM consents;

CREATE TABLE IF NOT EXISTS data_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  request_type TEXT NOT NULL CHECK (request_type IN ('correction','erasure','export')),
  target TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_review','approved','rejected')),
  resolution TEXT NOT NULL DEFAULT '',
  handled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  handled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_data_requests_patient ON data_requests(patient_id, id);
CREATE INDEX IF NOT EXISTS idx_data_requests_status ON data_requests(status);

ALTER TABLE sessions ADD COLUMN last_seen_at TEXT NOT NULL DEFAULT '';
UPDATE sessions SET last_seen_at = created_at WHERE last_seen_at = '';

INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('audit_head_hash', '', '1970-01-01T00:00:00.000Z');
