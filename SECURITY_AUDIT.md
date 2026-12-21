# MediTrace — Security, Privacy and Deployment Audit

Date: 20 December 2026. Scope: the existing codebase, SQLite database, migrations,
documentation and tests, after the production-readiness upgrade. This was an internal
code and test audit, not an independent penetration test or certification.

## Findings and actions

### Critical
None found after the changes in this audit.

### High
| # | Finding (risk) | Action | Regression check |
|---|---|---|---|
| H1 | **Consent model was implicit and had no history.** New patients got default-granted consent rows. A patient could not see or prove when/who/what version they agreed to, which does not meet the "explicit, versioned consent" requirement. | Added migration `003_security_audit.sql` (`consents` notice version, grant/withdraw timestamps, source; `consent_history` table). Self-registration now requires an explicit boolean choice for both purposes and the current notice version; refusing `care_sharing` is allowed. Every change records history (source, version, reason, actor). Staff registration is marked `staff_registration`. UI shows notice version and history. | `tests/security.mjs` (explicit consent, version mismatch, refusal, history); `tests/e2e.mjs` consent section |
| H2 | **Doctors could still see withdrawn or refused patients in lists and dashboards.** The detail/records/download endpoints blocked consent-withdrawn patients, but `GET /api/v1/patients`, doctor dashboard counts, recent patients, due documents and pending-document deletion did not. | Added `care_sharing` consent filtering to doctor patient list, all doctor dashboard queries, and pending-document deletion. | `tests/security.mjs` (list, dashboard, delete); `tests/e2e.mjs` additions |
| H3 | **No handling for minors.** A minor's record could be created or edited without a guardian, and a minor could change consent alone. | Added guardian name/relation/contact columns; server requires them for under-18 patients on registration and staff create/edit; minor consent changes require explicit `guardian_confirmed: true` and are recorded as `guardian_portal` with the guardian's name. UI asks for guardian confirmation. Demo seed updated with guardian for the sample minor. | `tests/security.mjs` minor registration, guardian confirmation tests |
| H4 | **No key rotation or legacy encryption path.** Changing `DOCUMENT_ENCRYPTION_KEY` made all existing documents unreadable; plaintext legacy rows stayed plaintext forever. | New `MTE2` blob format with a non-secret key id; optional `DOCUMENT_ENCRYPTION_KEY_PREVIOUS`; `scripts/rotate-key.js` re-encrypts old-key and plaintext rows, verifies SHA-256 before/after, aborts without changes on a missing key or mismatch, and writes an audit event. `MTE1` and plaintext rows still readable. | `tests/security.mjs` rotation, fallback, key-loss and plaintext backfill tests |
| H5 | **Audit chain could be forked by a second process and tail rows could be deleted silently.** `logAudit` read then inserted without a write lock, so the backup script running at the same time could create two rows with the same previous hash. Deleting the newest rows left a valid chain. | Audit writes now run in an `IMMEDIATE` transaction; a stored `audit_head_hash` (kept updated in the same transaction) detects deletion of the newest rows. Retention updates the head correctly alongside the anchor. | `tests/audit-retention.mjs` (concurrent worker processes, tail deletion) |
| H6 | **Patient correction/deletion requests had no workflow.** Only export and contact-detail edits existed. | Added `data_requests` table and endpoints: patients raise correction, erasure or data-copy requests; administrators list and resolve them on a new **Data Requests** page; patients see status and resolution. Actions are audited. Approving a request records the decision; it does not auto-delete clinical records (documented). | `tests/security.mjs` data request tests |
| H7 | **Docker image build was broken and untested.** `RUN mkdir -p /data /backups` ran after `USER bun`, which fails to write to `/`; the image had never been built. | Create and `chown` `/data`, `/backups`, `/app` before switching to `USER bun`; added `.dockerignore`; built and ran the image with Docker Engine 29.10.1 (non-root uid 1000, `/readyz` 200, demo login 401, admin login 200, backup inside container, health `healthy`). | Manual Docker build/run in this audit |

### Medium
| # | Finding (risk) | Action | Regression check |
|---|---|---|---|
| M1 | **Spoofable client IP behind a proxy.** `TRUST_PROXY=1` used the left-most `X-Forwarded-For` entry, so a client-supplied header could bypass per-IP limits; the nginx example appended headers. | Use the right-most entry (the address the single trusted proxy saw); nginx example now overwrites with `$remote_addr`; documentation warns not to enable `TRUST_PROXY` without a proxy. | `tests/security.mjs` audit IP check |
| M2 | **No account-wide failed-login throttle.** Per email+IP throttle could be bypassed by changing IP; unknown-email timing differed from known emails. | Added account-wide failed-login limit (`ACCOUNT_FAIL_MAX`, default 20 per 15 min) and a dummy bcrypt check for unknown emails. | `tests/security.mjs` account throttle multi-IP test |
| M3 | **Sessions never expired on inactivity.** A stolen session stayed valid for 7 days. | Added `last_seen_at`, `SESSION_IDLE_HOURS` (default 12, 1–168), sliding touch at most once a minute, and idle rejection. | `tests/security.mjs` idle session test |
| M4 | **Document responses could be rendered inline without a sandbox.** Reviewer preview serves PDFs/images inline on the same origin; global CSP overwrote route headers. | Added a route-level `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` and made the global header finalizer keep it. | `tests/security.mjs` download header check |
| M5 | **Request body size and malformed URL handling.** JSON bodies were unbounded (memory DoS) and malformed percent-encoding in path parameters returned 500. | Added `maxRequestBodySize` 12 MB, a `Content-Length` 413 guard for write APIs, and 400 for bad URL parameters. | `tests/security.mjs` malformed parameter test; upload limits in `tests/e2e.mjs` |
| M6 | **Weak production environment validation.** `COOKIE_SECURE=false`, invalid `COOKIE_SECURE` values, invalid ports, bad `SESSION_IDLE_HOURS` and invalid previous keys were accepted or failed late. | Startup now blocks these with clear `Startup blocked` errors; production also refuses `COOKIE_SECURE=false`. | `tests/security.mjs` environment validation |
| M7 | **Disaster recovery not proven end to end.** Backups were verified, but the restored database had not been used to start the server. | DR test: backup, restore to a new file, start server with restored DB, admin login, audit verify, decrypt normal and backfilled documents, check consent history and resolved requests. | `tests/security.mjs` DR section |

### Low
| # | Finding | Action |
|---|---|---|
| L1 | Suspended-account login returns 403 while wrong credentials return 401 (account status enumeration). Kept for usability; rate limits reduce abuse. Not changed. | Documented limitation |
| L2 | Register duplicate email returns 409 (account enumeration). Common UX trade-off; rate-limited. Not changed. | Documented limitation |
| L3 | Document blobs are not bound to their row id as AES-GCM additional authenticated data. A database-level attacker who swaps complete rows (ciphertext + checksum) is out of scope of at-rest integrity. | Documented limitation |
| L4 | In-memory rate limits and login throttles are per process and reset on restart; single-instance deployment only. | Documented in `DEPLOYMENT.md` and `COMPLIANCE.md` |
| L5 | Audit log stores failed-login email addresses and IP addresses for the retention period. Accessed by administrators only. | Documented in operator privacy review |

## Features added or changed
- Migration `003_security_audit.sql`: guardian columns, consent version/history, data requests, session idle timestamp, audit head setting.
- Versioned consent with history, explicit registration consent, guardian consent for minors.
- Patient data requests (correction, erasure, export) with admin resolution page.
- Key rotation (`scripts/rotate-key.js`), `MTE2` format, previous key fallback, plaintext backfill.
- Audit chain hardening (immediate transactions, stored head, concurrent-process test).
- Consent filtering on doctor lists/dashboards/document deletion; right-most proxy IP; account-wide throttle; dummy bcrypt check; idle sessions; request body cap; sandbox CSP on documents; startup env validation; URL parameter handling.
- Dockerfile permission fix, `.dockerignore`, updated `.env.example`, `DEPLOYMENT.md`, `COMPLIANCE.md`.
- UI (preserved design): registration consent checkboxes/notice version and optional minor/guardian fields; Privacy page notice version, guardian confirmation, consent history, data request form/list; admin **Data Requests** page; guardian fields in patient form/detail.

## Tests executed
- `bun tests/e2e.mjs` — **143 passed, 0 failed** (production startup/bootstrap, CSRF, auth/roles, consent/privacy, audit/retention, sessions, validation, rate limits, backup/restore, restart persistence).
- `bun tests/audit-retention.mjs` — **10 passed, 0 failed** (hash chain, purge, two-process concurrent writes, tamper, wrong anchor, tail deletion).
- `bun tests/security.mjs` — **85 passed, 0 failed** (env validation, explicit/versioned consent, minor/guardian, data requests, consent boundaries, headers, proxy IP, malformed URL, idle session, account throttle, key fallback/rotation/backfill/key-loss, DR restore).
- `bun build public/app.js --target=browser` — bundle succeeded.
- Docker Engine 29.10.1: image build, container run on test port with temporary volumes, `/readyz` 200, non-root user, demo login 401, bootstrap admin 200, backup inside container, healthcheck `healthy`. Test container, volumes and image were removed afterwards.
- Demo development server restarted on the updated code; migration 003 applied to the existing demo database; demo admin login verified. UI changes were not visually re-tested in a browser in this audit (only bundling and server API checks).

## Remaining limitations
- No independent penetration test, vulnerability scan or secure-code audit.
- Consent notice text, privacy policy, grievance officer, DPAs and breach playbook are operator/legal responsibilities.
- Guardian identity is not verified; no turning-18 transition; no automated erasure/correction of clinical records (request workflow only).
- Encryption key is an environment secret (no HSM/KMS); rotation is manual; old key handling is procedural.
- Single SQLite instance; in-memory rate limits; no malware scanning of uploaded files; no ABDM/telemedicine support.
- Docker deployment was tested on a workstation with temporary volumes, not on the target production host or with real TLS/proxy.

## Decision
**NO-GO for storing real patient information today.** The application now implements explicit versioned consent, guardian controls for minors, a request workflow, key rotation, stronger audit integrity and tested backup/restore/Docker deployment, and all automated checks pass. Real patient data must wait until the operator completes the legal/process items above (notice/policy/grievance, guardian verification process, correction/erasure procedures, DPAs, breach plan), runs an independent security assessment, and validates TLS, hosting, monitoring and restore on the real production environment.

A **GO for a controlled pilot with synthetic or de-identified data** on a properly configured single-instance deployment (TLS proxy, strong secrets, backups, monitoring) is reasonable, subject to the operator accepting the documented limitations.
