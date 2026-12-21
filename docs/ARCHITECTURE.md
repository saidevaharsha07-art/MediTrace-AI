# MediTrace — Architecture

## Overview

MediTrace is a single-process web application. One Bun process serves the
frontend, the REST API and the database access. Data is stored in one SQLite
file. Documents are stored as encrypted blobs inside the same database.

## Components

- `server.js`: HTTP server, routing, authentication, business logic, static
  file serving.
- `db.js`: database connection, migrations, consent, audit and settings helpers.
- `lib/docstore.js`: document encryption, decryption and integrity checks.
- `public/`: static frontend assets (HTML, CSS, JavaScript).
- `migrations/`: SQL schema applied in order at startup.
- `scripts/`: backup, restore and key rotation tools.

## Frontend

The frontend is a vanilla JavaScript single-page application. `public/app.js`
uses a hash router (`#/dashboard`, `#/patients`, etc.) and fetches JSON from
`/api/v1`. There is no build step required at runtime; `bun build public/app.js`
is used only for verification.

## Backend

`Bun.serve` handles all requests. API routes are registered with a small
`route(method, pattern, handler)` helper. Handlers read JSON, check the session
and role, then query SQLite through `bun:sqlite`.

## Authentication flow

1. The client posts credentials to `/api/v1/auth/login`.
2. The server verifies the password with bcrypt and checks account status.
3. On success, a random 32-byte session token is created, hashed and stored
   in `sessions`.
4. The token is returned in an `HttpOnly` cookie (`mt_session`).
5. A CSRF token is returned in a readable cookie (`mt_csrf`).
6. Every later request carries both cookies. The server hashes the session
   token, looks it up, checks expiry and idle timeout, and loads the user.
7. State-changing API calls must send the CSRF token in `X-CSRF-Token` and
   pass Origin and `Sec-Fetch-Site` checks.
8. Logout deletes the session row and clears the cookie.

## Role-based access control

Four roles exist: `admin`, `doctor`, `reviewer`, `patient`. Each route checks
`user.role` before running. Doctors only access patients assigned through
`patient_doctors` and only when `care_sharing` consent is granted. Patients
only access their own record. Reviewers handle documents. Administrators manage
accounts and metadata but cannot open clinical documents.

## Database design

Tables:

- `users`: accounts, roles, status, password hash.
- `sessions`: hashed session tokens with expiry and idle timestamp.
- `patients`: patient profile, guardian details, link to user account.
- `patient_doctors`: doctor assignments.
- `records`: clinical records created by doctors.
- `documents`: uploaded files, metadata, status, review notes, encrypted content.
- `consents`: per-patient consent choices with version and timestamps.
- `consent_history`: every consent change.
- `access_events`: who opened a patient record or document.
- `data_requests`: patient correction, erasure and copy requests.
- `audit_logs`: tamper-evident audit trail.
- `settings`: retention days, audit anchor and head hashes.
- `schema_migrations`: applied migration files.

Migrations run in filename order inside a transaction at startup.

## Medical document storage

Documents are stored in the `documents.content` BLOB column. Each row stores
the MIME type, size, SHA-256 checksum of the plaintext and an `encrypted` flag.
Files are validated by content sniffing, not by the browser-supplied type.

## Encryption process

- Active key: `DOCUMENT_ENCRYPTION_KEY` (32 bytes, 64 hex chars).
- Optional old keys: `DOCUMENT_ENCRYPTION_KEY_PREVIOUS`.
- New files: AES-256-GCM, stored as `MTE2` + key id + IV + tag + ciphertext.
- Legacy: `MTE1` blobs and plaintext rows remain readable.
- Downloads verify the stored SHA-256 checksum after decryption.
- Key rotation: `scripts/rotate-key.js` re-encrypts rows that are not
  protected by the active key, verifies checksums before and after, and logs
  the action.

## Consent workflow

1. Registration requires an explicit boolean choice for `care_sharing` and
   `data_processing`, plus the current notice version.
2. Default consent rows are created for new patients.
3. Patients can grant or withdraw consent from the Privacy page.
4. Every change writes a `consent_history` row and an audit event.
5. Withdrawing `care_sharing` removes the patient from doctor lists, dashboards
   and document actions.
6. Minors require guardian details and guardian confirmation.

## Audit-chain design

- Each audit row stores `prev_hash` and `hash`.
- `hash = SHA-256(prev_hash + user_id + actor_name + actor_role + action +
  entity + entity_id + details + ip + created_at)`.
- Writes happen inside an `IMMEDIATE` transaction.
- A stored `audit_head_hash` detects deletion of newest rows.
- Retention cleanup updates the anchor hash so verification still works.
- Administrators can verify the chain and purge old rows.

## AI service architecture

A separate Python process (`ai-service/`) provides AI features. It uses Streamlit for the UI and the official `google-genai` SDK for Gemini. It authenticates by calling the existing Bun `/api/v1/auth/login` endpoint and stores the session token in Streamlit session state. All data access goes through the Bun REST API with the user's session cookie, so existing authorization, consent checks, and encryption remain authoritative. Document bytes are fetched via `/api/v1/documents/:id/download`, which decrypts on the server. AI activity metadata is recorded via `/api/v1/ai/activity` into the `ai_activity_logs` table (migrations 004 and 005). An optional `activity_key` makes repeated writes idempotent. Raw medical content and prompts are not logged.

## Backup and recovery architecture

- Backup: `VACUUM INTO` snapshot, integrity check, required-table check,
  SHA-256 checksum, JSON manifest, rotation of old backups.
- Restore: checksum verification, integrity check, atomic file swap, removal of
  stale WAL/SHM files.
- Recovery requires the same `DOCUMENT_ENCRYPTION_KEY`.
- Disaster recovery was tested end to end during the security audit.
