# MediTrace — Security

## Scope

This document describes the security controls implemented in MediTrace, the
evidence for them, and the known limitations. MediTrace has not been certified
or independently audited. See `COMPLIANCE.md` for the India-specific review.

## Implemented controls

### Authentication

- Passwords hashed with bcrypt (`Bun.password`).
- Dummy bcrypt check for unknown emails to reduce timing differences.
- Sessions are 256-bit random tokens, stored only as SHA-256 hashes.
- Session cookie `mt_session`: `HttpOnly`, `SameSite=Lax`, `Secure` when HTTPS.
- CSRF cookie `mt_csrf`: double-submit token, checked on every state-changing
  API call.
- Origin and `Sec-Fetch-Site` checks on state-changing requests.
- 7-day absolute session expiry and configurable idle timeout.
- Sessions revoked on suspension, role change, password change and sign-out.
- Account status checked on every request.

### Authorisation

- Four roles with server-side checks on every route.
- Patients only access their own record.
- Doctors only access assigned patients with active `care_sharing` consent.
- Reviewers only verify documents.
- Administrators cannot open clinical documents.
- Consent withdrawal filters lists, dashboards, records, documents and deletion.

### Rate limiting and throttling

- Per-IP API limit (default 600 per minute).
- Per-IP auth limit (default 100 per 10 minutes).
- Per-account failed-login limit across all IPs (default 20 per 15 minutes).
- Per email+IP failed-login limit (5 per 10 minutes).
- Request bodies capped at 12 MB.

### Transport and headers

- Security headers including Content-Security-Policy, `X-Frame-Options`, and HSTS
  on HTTPS.
- Document download responses carry `nosniff`, `no-store` and a sandbox CSP.
- Malformed URL parameters return 400 instead of 500.

### Encryption at rest

- Documents encrypted with AES-256-GCM.
- SHA-256 checksum of plaintext stored and verified on download.
- Key id in `MTE2` format selects the right key during rotation.
- Legacy `MTE1` and plaintext rows remain readable.
- Missing or wrong key fails closed.

### Consent and privacy

- Explicit, versioned consent with history.
- Guardian fields and guardian confirmation for minors.
- Patient data export and data requests.
- Access history shown to patients.

### Audit integrity

- SHA-256 hash chain over audit rows.
- `IMMEDIATE` transactions to avoid concurrent forks.
- Stored head hash to detect tail deletion.
- Retention cleanup preserves chain verification.

### Backup and recovery

- Verified backups with checksum and manifest.
- Verified restore with integrity checks.
- Disaster recovery tested end to end.

### Deployment

- Docker image runs as non-root user `bun` (uid 1000).
- `.dockerignore` excludes secrets, data and tests.
- Health check on `/readyz`.
- Production startup refuses weak configuration.

## AI service security

- No second user database; authentication reuses MediTrace sessions.
- Authorization enforced by Bun backend; Python never trusts client-supplied patient IDs.
- Consent checks remain on the server.
- Document decryption happens in Bun; Python receives decrypted bytes only after access checks.
- Gemini API key stored only in server-side environment; never in frontend.
- Uploaded files validated by type and size.
- Prompt-injection patterns are detected and logged.
- AI activity logs store metadata only, not raw medical content or prompts.
- AI-generated content is clearly labeled and requires human review.

## Testing evidence

- `bun tests/e2e.mjs` — 143 passed, 0 failed.
- `bun tests/security.mjs` — 85 passed, 0 failed.
- `bun tests/audit-retention.mjs` — 10 passed, 0 failed.
- `bun build public/app.js` — bundle succeeded.
- Docker image built and run; `/readyz` returned 200; healthcheck became
  `healthy`.

## Known limitations

- No independent penetration test or vulnerability scan.
- Rate limits are in-memory and per process.
- Encryption key is an environment secret; no HSM or KMS.
- Key rotation is manual.
- Single SQLite instance; no horizontal scaling.
- No malware scanning of uploaded files.
- No ABDM or telemedicine integration.
- Guardian identity is not verified; no turning-18 transition.
- Approving erasure or correction requests does not delete clinical records
  automatically.
- Suspended-account login returns 403 and duplicate registration returns 409,
  which can reveal account status or existence.
- Document blobs are not bound to their row id as additional authenticated data.

## Planned improvements

- Independent security review.
- Shared rate-limit store.
- Automatic retention scheduling.
- Malware scanning for uploads.
- Stronger key management.
