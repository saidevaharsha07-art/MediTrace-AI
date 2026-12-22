-- Add document-level sensitivity classification.
-- Default is 'normal'; only 'high' documents receive restricted access.
ALTER TABLE documents ADD COLUMN sensitivity TEXT NOT NULL DEFAULT 'normal' CHECK (sensitivity IN ('normal', 'high'));