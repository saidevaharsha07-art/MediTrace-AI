ALTER TABLE voice_notes ADD COLUMN edited_transcript TEXT;
ALTER TABLE voice_notes ADD COLUMN ai_status TEXT NOT NULL DEFAULT 'not_requested';
ALTER TABLE voice_notes ADD COLUMN review_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE voice_notes ADD COLUMN reviewed_by INTEGER REFERENCES users(id);
ALTER TABLE voice_notes ADD COLUMN reviewed_at TEXT;
ALTER TABLE voice_notes ADD COLUMN review_notes TEXT;
ALTER TABLE voice_notes ADD COLUMN submitted_at TEXT;