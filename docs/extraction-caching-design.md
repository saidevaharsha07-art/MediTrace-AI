# Extraction Caching Design (Future Work)

Status: Not implemented in Phase 2.3. The current in-memory cache in
`ai-service/services/healthcare_summary.py` (`_EXTRACTION_CACHE`) remains the
only cache.

## Recommended future DB-level design

Store extracted document text in the `documents` table (see migration
`008_document_extracted_text.sql`) using the following columns:

- `extracted_text` (TEXT): full extracted text, or NULL if not extracted.
- `extraction_method` (TEXT): one of `text_pdf`, `gemini_pdf`, `gemini_vision`,
  `gemini_unavailable`, `unsupported`, `error`.
- `extraction_status` (TEXT): `success`, `failed`, `pending`.
- `content_hash` (TEXT): SHA-256 of the document bytes plus MIME type.
  This is the cache key. Matches the in-memory key
  `sha256(data).hexdigest() + ":" + mime`.
- `extraction_model` (TEXT): Gemini model name/version used for extraction,
  or `local` for text PDF extraction.
- `extracted_at` (TIMESTAMP): when extraction ran.
- `extraction_error` (TEXT, nullable): safe error class name only, no content.

## Cache lookup rules

1. Compute `content_hash` from the downloaded bytes and MIME type.
2. If a row exists with the same `content_hash` and `extraction_status =
   success`, reuse `extracted_text` and `extraction_method`. Do not call Gemini.
3. If `content_hash` differs (document changed) or status is `failed`/`pending`,
   re-extract.
4. If `extraction_model` differs from the configured model, re-extract (model
   upgrade invalidates old extractions).

## Invalidation

- On document upload or replacement: clear `extracted_text` and set status to
  `pending` for that document.
- On document deletion: row removed with the document.
- On sensitivity change: re-evaluate access before reuse; high-sensitivity
  documents are never extracted for unauthorized users (existing rule).
- Patient-data isolation: cache keys and rows are scoped by `document_id` and
  `patient_id`. Never share extracted text across patients. The in-memory cache
  is process-local and keyed by content hash only; a DB cache must also enforce
  patient scope and access checks before returning cached text.

## Notes

- Do not cache partial or failed extractions as success.
- Keep extraction failures retryable (do not permanently mark a document as
  failed on a transient timeout).
- Preserve the existing in-memory cache as a first-level cache.
