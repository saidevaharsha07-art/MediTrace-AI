-- Cached extracted text for AI processing (avoids repeated Gemini calls).
ALTER TABLE documents ADD COLUMN extracted_text TEXT NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN extraction_status TEXT NOT NULL DEFAULT '';