-- Production upgrade: document encryption/integrity, audit hash chain,
-- patient consent, access history, settings and retention controls.

ALTER TABLE documents ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE documents ADD COLUMN sha256 TEXT NOT NULL DEFAULT '';

ALTER TABLE audit_logs ADD COLUMN prev_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE audit_logs ADD COLUMN hash TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS consents (
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  consent_type TEXT NOT NULL CHECK (consent_type IN ('care_sharing','data_processing')),
  granted INTEGER NOT NULL DEFAULT 1 CHECK (granted IN (0,1)),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (patient_id, consent_type)
);

CREATE TABLE IF NOT EXISTS access_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  user_id INTEGER,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT DEFAULT '',
  entity_id INTEGER,
  details TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by INTEGER
);

CREATE INDEX IF NOT EXISTS idx_access_patient ON access_events(patient_id, created_at);
CREATE INDEX IF NOT EXISTS idx_access_created ON access_events(created_at);

-- Existing patients keep the current sharing behaviour until they choose otherwise.
INSERT OR IGNORE INTO consents (patient_id, consent_type, granted, updated_by, updated_at)
  SELECT id, 'care_sharing', 1, NULL, created_at FROM patients;
INSERT OR IGNORE INTO consents (patient_id, consent_type, granted, updated_by, updated_at)
  SELECT id, 'data_processing', 1, NULL, created_at FROM patients;

INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('audit_retention_days', '365', '1970-01-01T00:00:00.000Z');
INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('access_retention_days', '365', '1970-01-01T00:00:00.000Z');
INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('audit_anchor_hash', '', '1970-01-01T00:00:00.000Z');
