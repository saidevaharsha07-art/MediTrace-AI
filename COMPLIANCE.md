# MediTrace — Compliance Review and Privacy Notes (India)

> **This is a technical review, not legal advice and not a compliance certificate.**
> MediTrace has **not** been audited or certified by any authority. The points below map
> implemented controls to Indian requirements and list gaps that must be closed by the
> deploying organisation with legal and security advice before handling real patient data.

Reviewed: December 2026 (updated after the final security, privacy and deployment audit).

---

## 1. Laws and guidance that apply

| Source | Relevance to MediTrace |
|---|---|
| **Digital Personal Data Protection Act, 2023 (DPDP Act)** and **DPDP Rules, 2025** (phased duties; confirm current commencement dates with counsel) | MediTrace processes personal data and health data of patients and staff in India. As a data fiduciary (or a data processor for a clinic), the operator must give notice, obtain and honour consent, keep data secure, report breaches, honour data-principal rights, and apply retention and erasure rules. |
| **Information Technology Act, 2000** and **IT (Reasonable Security Practices and Procedures and Sensitive Personal Data or Information) Rules, 2011** (SPDI Rules) | Health information is sensitive personal data. The SPDI Rules require documented security practices, a privacy policy, and a grievance officer. |
| **Indian Medical Council / NMC Telemedicine Practice Guidelines, 2020** | Applies if doctors consult patients remotely through the platform. MediTrace is currently a records and document-verification system, not a teleconsultation tool. |
| **ABDM / NDHM health-data standards and the Ayushman Bharat Digital Mission Health Data Management Policy** | Applies only if the operator connects to ABDM (ABHA numbers, health information exchange). MediTrace does not integrate with ABDM today. |
| **Clinical-establishment and medical-record rules** (state Clinical Establishments Act rules, NMC professional-conduct rules and hospital record-retention policies) | Determine how long clinical records must be kept. MediTrace does not delete clinical records automatically for this reason. |

---

## 2. Controls implemented in MediTrace (with evidence)

| Requirement area | What the app does | Verified by |
|---|---|---|
| **Consent management** | Per-patient consent rows (`consents`) for `care_sharing` and `data_processing`, with notice version, grant/withdraw timestamps, source and full `consent_history` (who, when, version, source, reason). Self-registration requires an explicit choice for both purposes and the current notice version; refusing `care_sharing` is allowed and blocks doctors from the start. Patient-created consents can be withdrawn/granted from **Privacy & Consent**; withdrawal of `care_sharing` immediately blocks assigned doctors from the patient detail, records, document lists/downloads/delete, patient list and dashboard. Reviewers can still verify documents. Staff-registered patients are marked `source: staff_registration` and the patient can change the choice later. Every change is audited (`consent_updated`). | `tests/security.mjs` consent sections; `tests/e2e.mjs` consent section |
| **Minors / guardian consent** | Patient records carry guardian name, relation and contact. The server rejects creating or editing a patient under 18 without guardian details (self-registration and staff forms). A minor's consent change is rejected unless the request includes explicit guardian confirmation (`guardian_confirmed: true`); the history records source `guardian_portal` and the guardian's name, and the UI asks for guardian confirmation before any change. Minors are flagged in the patient detail view. | `tests/security.mjs` minor registration and guardian consent tests |
| **Right to access / portability** | Patients see who opened their record or documents (`access_events`) and can download their data as JSON (`/api/v1/privacy/export`), including profile, guardian details, records, document metadata, consent history, data requests and access history (audit action `data_exported`). | `tests/e2e.mjs`, `tests/security.mjs` |
| **Correction and deletion requests** | Patients can raise correction, erasure or data-copy requests from **Privacy & Consent** (`data_requests` table). Each request is stored with type, target, description, status and timestamps. Administrators see them on the **Data Requests** page, add a resolution note and mark them open / in review / approved / rejected. Patients see the response. All actions are audited. Clinical records and documents are **not** deleted automatically by approving a request; the clinic must apply the legal retention policy and handle deletion through an approved procedure. | `tests/security.mjs` data request tests |
| **Purpose limitation & access control** | Four roles with server-side checks. Patients see only their own record. Doctors only see assigned patients with active `care_sharing` consent — on every endpoint, list, dashboard count and document action. Administrators manage accounts and metadata but **cannot open clinical documents**. Reviewers only verify documents. Consent withdrawal excludes the patient from doctor dashboards, patient lists, records, documents and pending-document deletion. | `tests/e2e.mjs`, `tests/security.mjs` |
| **Security safeguards** | Passwords hashed with bcrypt (constant-time dummy check for unknown emails). Sessions are random 256-bit tokens stored hashed, in `HttpOnly; SameSite=Lax` cookies (with `Secure` on HTTPS), checked against the database on each request; 7-day absolute expiry, 12-hour idle expiry (`SESSION_IDLE_HOURS`), rotation on sign-in, revocation on suspension/password reset/change. CSRF double-submit token plus Origin/Sec-Fetch-Site checks on every state-changing API call. Login/API/per-IP/per-email+IP and account-wide failed-login throttles. Request bodies capped at 12 MB; uploads verified by file content and limited to 10 MB. Document responses carry `nosniff`, `no-store` and a sandbox CSP. Security headers (CSP, `X-Frame-Options`, HSTS on HTTPS, etc.). Production refuses `COOKIE_SECURE=false` and invalid keys/ports. | `tests/e2e.mjs` CSRF/session/upload/rate-limit sections; `tests/security.mjs` |
| **Encryption at rest for documents** | New documents use AES-256-GCM (`MTE2` blob with key id), stored with a SHA-256 checksum of the plaintext. Downloads verify the checksum and decrypt only for authorised users; tampered rows are not served; a wrong/missing key fails closed. Old `MTE1` blobs and plaintext rows stay readable. Key rotation/backfill is done with `scripts/rotate-key.js`, using `DOCUMENT_ENCRYPTION_KEY_PREVIOUS` for old keys, with checksum verification before and after each row and an audit record. | `tests/e2e.mjs` document/restart sections; `tests/security.mjs` rotation, fallback, key-loss tests |
| **Auditability** | Audit log with a SHA-256 hash chain over the previous hash and row fields, written inside an `IMMEDIATE` transaction so a second process (backup script) cannot fork the chain. A stored `audit_head_hash` and purge `audit_anchor_hash` detect tampering, deletion of the newest rows and wrong anchors. Audit rows include actor, role, action, entity, details, IP and time. | `tests/e2e.mjs`; `tests/audit-retention.mjs` (tamper, tail deletion, concurrent writers) |
| **Retention controls** | Administrators set retention days (7–3650) for audit logs and access history and run cleanup to remove old audit events, old access history and expired sessions. Audit-chain verification keeps working after cleanup. | `tests/e2e.mjs`; `tests/audit-retention.mjs` |
| **Backup and recovery** | Verified backups (`VACUUM INTO` + integrity check + checksum + manifest + rotation) and verified restore with integrity checks. Disaster recovery was tested end to end on a restored file (start server, sign in, verify audit chain, decrypt normal and backfilled documents). | `tests/e2e.mjs`; `tests/security.mjs` DR section |
| **Deployment** | Docker image builds and runs as non-root `bun` (uid 1000), healthcheck on `/readyz`, `/data` and `/backups` volumes, `.dockerignore` excludes secrets/data/tests. Verified with Docker Engine 29.10.1: build, `/readyz`, demo login rejected, admin login, backup inside container, healthy status. | Audit run (see `SECURITY_AUDIT.md`) |
| **Breach detection support** | Structured JSON logs with request IDs, error logs, tamper-evident audit chain, access history, `/healthz` and `/readyz`. A breach-reporting process and owner are still needed (below). | Code review; logs |
| **Demo data separation** | Production startup (`NODE_ENV=production`) never seeds demo users. Only one administrator is created from environment variables. Demo accounts are hidden on the sign-in page unless demo mode is active. Tests use separate temporary databases. | `tests/e2e.mjs` production section; Docker run |

---

## 3. Known gaps — close these before real patient data

1. **Consent notice text and legal review.** The software now requires explicit, versioned consent and records the notice version, but the notice text itself (purposes, rights, grievance contact, retention) must be written and legally reviewed. Changing the notice requires bumping `CONSENT_NOTICE_VERSION`.
2. **Children's data / guardian verification.** Guardian fields and guardian confirmation are enforced in software, but there is no identity verification of the guardian, no age-transition process when a minor turns 18, and no separate consent for a minor reaching adulthood. The operator must define and run this process with legal advice.
3. **Erasure / correction execution.** Patients can raise requests and administrators can record resolutions, but approving an erasure or correction does not automatically change or delete clinical records or documents. A documented operator procedure (and legal retention schedule) is needed for applying them, including backups.
4. **Privacy policy and grievance officer.** Publish a privacy notice, purpose list, contact details and a grievance officer as required by the SPDI Rules and DPDP. Not included in the software.
5. **Breach playbook.** Define who detects, assesses, notifies the Data Protection Board and affected patients, and within what time (DPDP Rules timelines to be confirmed with counsel). Logs and audit chain help investigation but are not a notification process.
6. **Data Processing Agreements** with clinics/hospitals and vendors, and a mapping of who is data fiduciary vs processor.
7. **Independent security review.** This code has automated tests (143 + 10 + 85 checks) and an internal audit, but no third-party penetration test, vulnerability scan or secure-code audit. Do one before go-live.
8. **Key management.** Rotation and legacy encryption are implemented and tested, but the key is still an environment secret with no HSM/KMS integration and no automatic schedule. Document who rotates it; keep old keys until rotation is verified.
9. **Transport and hosting.** TLS is provided by your reverse proxy; hosting location, network isolation, OS patching, disk encryption and access to the server are the operator's responsibility.
10. **ABDM / telemedicine.** Not implemented. Do not claim ABDM or telemedicine compliance. If added later, review the Health Data Management Policy and Telemedicine Guidelines again.
11. **Clinical record retention.** Keeping records for the legally required period is a policy decision. The automated retention job only cleans audit logs, access history and expired sessions, never clinical records or documents.
12. **Rate limits** are in-memory per process (single-instance deployment). Account-wide failure throttling is also in process memory. Behind a proxy, overwrite `X-Forwarded-For`; add proxy-level rate limiting for defence in depth.
13. **Document format/legacy limits.** The audit wraps review of `MTE2`/`MTE1`; documents are not bound to their row id with additional authenticated data, and there is no automatic malware scan of uploaded PDFs/images. Add an AV/scanning step at the proxy or application before accepting real clinical files if required.
14. **No independent compliance certification.** Nothing here is a certification or legal opinion. Do not state that MediTrace is "DPDP compliant" or "ABDM ready".

---

## 4. Minimum operator checklist (India, real patients)

- [ ] Written notice and purpose statement; explicit consent captured with version (now enforced in software); notice text legally reviewed.
- [ ] Signed DPAs and roles clarified (fiduciary / processor).
- [ ] Privacy policy published; grievance officer named and reachable.
- [ ] Minor / guardian process defined, including guardian identity checks and turning-18 transition.
- [ ] Access, correction, erasure and consent-withdrawal request procedure defined and staffed (use the Data Requests page).
- [ ] Breach response plan with contact persons and timelines confirmed by counsel.
- [ ] Retention schedule for clinical records approved by the clinic; backups expire on schedule too.
- [ ] Independent security assessment completed; findings fixed.
- [ ] Encryption key stored in a secret manager; rotation and key-loss procedures documented and rehearsed.
- [ ] Staff training on patient privacy and account sharing.
