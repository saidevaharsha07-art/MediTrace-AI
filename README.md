# MediTrace — Secure Healthcare Records and Document Verification

MediTrace is a single-instance, role-based healthcare records platform. It gives
patients, doctors, reviewers and administrators one shared workspace for clinical
records, medical document verification, consent management and audit logging.
Every sensitive action is recorded, and clinical documents are encrypted at rest.

> Demo accounts and seed data are for development only. Do not use them with real
> patient information. MediTrace has not been certified for DPDP or any other
> compliance framework.

## Table of contents

- [Project purpose](#project-purpose)
- [Key features](#key-features)
- [Technology stack](#technology-stack)
- [Application architecture](#application-architecture)
- [User roles and permissions](#user-roles-and-permissions)
- [Authentication and authorisation](#authentication-and-authorisation)
- [Medical document encryption and verification](#medical-document-encryption-and-verification)
- [Patient privacy and consent management](#patient-privacy-and-consent-management)
- [Audit logging and retention](#audit-logging-and-retention)
- [Backup and restoration](#backup-and-restoration)
- [Folder structure](#folder-structure)
- [Installation and local setup](#installation-and-local-setup)
- [Environment configuration](#environment-configuration)
- [Running the application](#running-the-application)
- [Running the tests](#running-the-tests)
- [Demo accounts](#demo-accounts)
- [Screenshots](#screenshots)
- [Security considerations](#security-considerations)
- [Known limitations](#known-limitations)
- [Future improvements](#future-improvements)
- [Author and repository](#author-and-repository)

## Project purpose

Healthcare teams need a simple, auditable way to store patient records, share
them with the right clinicians, verify clinical documents, and honour patient
privacy choices. MediTrace provides that workspace without external services:
one Bun process, one SQLite file, and encrypted document storage.

## Key features

- Four roles: administrator, doctor, reviewer, patient.
- Patient records, medical records and clinical documents.
- Document verification workflow (pending, approved, rejected) with review notes.
- Per-patient consent for care sharing and service data processing, with history.
- Guardian fields and guardian confirmation for patients under 18.
- Patient data requests (correction, erasure, data copy) with admin resolution.
- Access history shown to patients.
- AES-256-GCM encryption at rest for uploaded documents, with SHA-256 integrity.
- Key rotation and legacy-format support.
- Tamper-evident audit log with a SHA-256 hash chain.
- Retention controls for audit logs, access history and sessions.
- Verified backup and restore scripts.
- Docker image with a non-root user and health check.

## Technology stack

Verified from the source code and `package.json`:

| Layer | Technology |
|---|---|
| Runtime | Bun 1.3+ (tested with 1.4) |
| Backend | JavaScript (ES modules), `Bun.serve` |
| Database | SQLite via `bun:sqlite` (WAL mode, foreign keys) |
| Frontend | Vanilla JavaScript, CSS and HTML (single-page app) |
| Cryptography | Node `crypto` (AES-256-GCM, SHA-256), `Bun.password` (bcrypt) |
| Fonts | DM Sans and Fraunces (Google Fonts) |
| Container | Docker, base image `oven/bun:1.4-slim` |
| Tests | Bun scripts in `tests/` |

MediTrace uses zero external npm packages.

## Application architecture

MediTrace is a single-process application:

- `server.js` serves the static files in `public/` and the REST API under
  `/api/v1`.
- `db.js` opens the SQLite database, runs migrations, and exposes data helpers.
- `lib/docstore.js` handles document encryption and integrity checks.
- `public/app.js` is a hash-routed single-page application.
- `scripts/` contains backup, restore and key-rotation tools.
- `migrations/` contains the SQL schema in order.

All API responses are JSON. Authentication uses an `HttpOnly` session cookie
plus a CSRF double-submit cookie.

## User roles and permissions

| Role | Main capabilities |
|---|---|
| Administrator | Manage users and patients, view dashboards and audit logs, manage data requests, run retention, verify the audit chain. Administrators cannot open clinical documents. |
| Doctor | View assigned patients with active care-sharing consent, create medical records, upload documents, view records and documents. |
| Reviewer | View pending documents, preview and download files for verification, approve or reject with notes. |
| Patient | View own record, records and documents, manage consent, view access history, raise data requests, export data. |

Access checks run on the server for every request. Doctors only see patients who
have granted `care_sharing` consent.

## Authentication and authorisation

- Passwords hashed with bcrypt.
- Sessions are random 256-bit tokens stored hashed in SQLite.
- Session cookie `mt_session`: `HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS.
- CSRF protection: double-submit cookie plus Origin and `Sec-Fetch-Site` checks.
- Absolute session lifetime: 7 days. Idle timeout: `SESSION_IDLE_HOURS` (default 12).
- Account-wide failed-login throttle and per-IP rate limits.
- Unknown-email login uses a dummy bcrypt check to reduce timing differences.
- Suspended accounts are blocked on every request.

## Medical document encryption and verification

- Uploaded files are checked by content type (PDF, PNG, JPEG, WebP) and size (10 MB).
- New documents are encrypted with AES-256-GCM and stored as `MTE2` blobs with a
  non-secret key id. A SHA-256 checksum of the plaintext is stored.
- Legacy `MTE1` blobs and plaintext rows remain readable.
- Downloads verify the checksum and decrypt only for authorised users.
- Reviewers can preview and download files for verification.
- `scripts/rotate-key.js` re-encrypts old and plaintext rows with checksum
  verification.

## Patient privacy and consent management

- Two consent purposes: `care_sharing` and `data_processing`.
- Consent is versioned by `CONSENT_NOTICE_VERSION`.
- Every change is recorded in `consent_history` with actor, source, version and
  reason.
- Self-registration requires an explicit choice for both purposes.
- Withdrawing `care_sharing` blocks assigned doctors from records, documents and
  lists.
- Patients under 18 require guardian details and guardian confirmation for
  consent changes.
- Patients can export their data as JSON and raise correction, erasure or
  data-copy requests.

## Audit logging and retention

- Every sensitive action writes an audit row with actor, role, action, entity,
  details, IP and time.
- Audit rows form a SHA-256 hash chain, written in an `IMMEDIATE` transaction.
- A stored head hash detects deletion of the newest rows.
- Administrators can verify the chain and run retention cleanup.
- Retention days are configurable for audit logs and access history (7 to 3650).

## Backup and restoration

- `bun scripts/backup.js` creates a consistent SQLite snapshot (`VACUUM INTO`),
  checks integrity, writes a checksum and manifest, and rotates old backups.
- `bun scripts/restore.js <backup.db>` verifies the checksum and integrity, then
  swaps the file.
- Backups contain encrypted document blobs. Keep `DOCUMENT_ENCRYPTION_KEY`
  separately.

## Folder structure

```text
MediTrace-AI/
  server.js
  db.js
  package.json
  .env.example
  Dockerfile
  lib/
    docstore.js
  migrations/
    001_initial.sql
    002_production.sql
    003_security_audit.sql
  public/
    index.html
    app.js
    styles.css
  scripts/
    backup.js
    restore.js
    rotate-key.js
  tests/
    e2e.mjs
    security.mjs
    audit-retention.mjs
  docs/
    ARCHITECTURE.md
    SECURITY.md
    screenshots/
```

## Installation and local setup

Requirements: Bun 1.3 or later.

```bash
git clone https://github.com/saidevaharsha07-art/MediTrace-AI.git
cd MediTrace-AI
cp .env.example .env
# Edit .env: set NODE_ENV, secrets, admin credentials.
bun server.js
```

In development, an empty database is seeded with demo users. In production
(`NODE_ENV=production`), only one administrator is created from
`ADMIN_EMAIL` and `ADMIN_PASSWORD`.

## Environment configuration

See `.env.example`. Key variables:

| Variable | Purpose |
|---|---|
| `NODE_ENV` | `production` or `development`. |
| `PORT`, `HOST` | Listen address. |
| `DATABASE_PATH` | SQLite file path. |
| `DOCUMENT_ENCRYPTION_KEY` | 64 hex chars (32 bytes). Required in production. |
| `DOCUMENT_ENCRYPTION_KEY_PREVIOUS` | Old keys during rotation. |
| `CONSENT_NOTICE_VERSION` | Version recorded with consent. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | First administrator. |
| `SEED_DEMO` | Set to `0` to disable demo data. |
| `SESSION_IDLE_HOURS` | Idle session lifetime (1 to 168). |
| `RATE_LIMIT_MAX`, `AUTH_RATE_MAX`, `ACCOUNT_FAIL_MAX` | Rate limits. |
| `BACKUP_DIR`, `BACKUP_KEEP` | Backup location and retention count. |
| `TRUST_PROXY`, `COOKIE_SECURE` | Proxy and cookie settings. |

## Running the application

```bash
bun server.js          # production-style run
bun --watch server.js  # development with reload
```

Health checks:

```bash
curl http://127.0.0.1:3000/healthz
curl http://127.0.0.1:3000/readyz
```

## Running the tests

```bash
bun build public/app.js
bun tests/e2e.mjs
bun tests/security.mjs
bun tests/audit-retention.mjs
```

Or all at once:

```bash
bun run test
```

## Demo accounts

Development only. These exist only when demo data is seeded.

| Role | Email | Password |
|---|---|---|
| Administrator | admin@meditrace.in | Admin@123 |
| Doctor | dr.mehta@meditrace.in | Doctor@123 |
| Reviewer | reviewer@meditrace.in | Reviewer@123 |
| Patient | patient@meditrace.in | Patient@123 |

## Screenshots

![Login page](docs/screenshots/login.png)

![Administrator dashboard](docs/screenshots/admin-dashboard.png)

![Doctor dashboard](docs/screenshots/doctor-dashboard.png)

![Reviewer dashboard](docs/screenshots/reviewer-dashboard.png)

![Patient dashboard](docs/screenshots/patient-dashboard.png)

![Privacy and consent](docs/screenshots/privacy-consent.png)

![Document verification](docs/screenshots/document-verification.png)

![Mobile dashboard](docs/screenshots/mobile-dashboard.png)

## Security considerations

- Passwords are hashed with bcrypt; sessions are random tokens stored hashed.
- CSRF protection uses a double-submit cookie plus Origin checks.
- Documents are encrypted at rest with AES-256-GCM and integrity-checked.
- Audit logs form a tamper-evident hash chain.
- Rate limits and account throttles reduce brute-force attacks.
- Production startup blocks weak configuration (missing encryption key, invalid
  ports, insecure cookies).
- Docker runs as a non-root user.

See `docs/SECURITY.md` for full details.

## Known limitations

- No independent penetration test or security audit.
- Rate limits and throttles are in-memory and per process.
- No HSM or KMS for the encryption key; rotation is manual.
- Single SQLite instance; not designed for horizontal scaling.
- No malware scanning of uploaded files.
- No ABDM or telemedicine integration.
- Guardian identity is not verified; no turning-18 transition.
- Approving an erasure or correction request does not delete clinical records
  automatically.

## Future improvements

- Independent security review.
- Shared rate-limit store for multi-instance deployments.
- Automatic retention scheduling.
- Malware scanning for uploads.
- ABDM integration, if required by the operator.
- Stronger key management (KMS/HSM).

## Author and repository

- Author: Sai Deva Harsha (`saidevaharsha07@gmail.com`)
- Repository: https://github.com/saidevaharsha07-art/MediTrace-AI

See also `COMPLIANCE.md`, `DEPLOYMENT.md` and `SECURITY_AUDIT.md`.

## AI service (Phase 2)

MediTrace includes a separate Python AI service under `ai-service/`. It uses Streamlit and Google Gemini. It does not replace the Bun backend; it calls the existing MediTrace REST API with the user's session.

### Python setup

```bash
python -m venv .venv
source .venv/bin/activate  # Windows: .venv\Scripts\activate
pip install -r ai-service/requirements.txt
cp .env.example ai-service/.env
# set GEMINI_API_KEY in ai-service/.env
```

### Run AI service

```bash
cd ai-service
streamlit run app.py
```

The Bun backend must be running (default http://127.0.0.1:3000). The AI service reads `MEDITRACE_BASE_URL`.

### Gemini configuration

- `GEMINI_API_KEY` (required for AI features)
- `GEMINI_MODEL` (default `gemini-3.5-flash-lite`)
- `GEMINI_FALLBACK_MODEL`
- `GEMINI_TIMEOUT_SECONDS` (per-request timeout, default 60)
- `GEMINI_MAX_RETRIES` (maximum retries for transient errors, default 2, hard cap 3)
- `GEMINI_TOTAL_TIMEOUT_SECONDS` (total deadline including retries, default 90)

Transient errors (HTTP 429, HTTP 5xx availability errors and network timeouts) are retried within these limits. HTTP 429 respects `Retry-After` when present. Invalid API keys and invalid requests are not retried.

Never commit `.env`. Model identifiers change; check https://ai.google.dev/gemini-api/docs/models.

### AI features

- Document Intelligence
- Patient Insights
- Role-aware AI Assistant
- Smart Search
- AI Analytics
- AI Activity History

### Tests

```bash
cd ai-service && python -m pytest -q
```
