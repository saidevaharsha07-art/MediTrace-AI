# MediTrace AI — P2 Audit Findings Extraction & Remediation Analysis

Date: December 23, 2026
Branch: `feature/longitudinal-healthcare-summary`
Commit: `7a87547e5e21f0c1964332b04bdb12c2e1f9376d`
Type: Read-only analysis. No application code changed.

## 1. Executive summary

The completed audit report (`docs/MEDITRACE_COMPLETE_APPLICATION_AUDIT.md`) labels six items as P2. Its summary line states "P2: 4", which does not match the six P2 labels in the body. This analysis covers all six P2-labeled items so no technical detail is lost.

P1 clinical-verification remediation (commit 7a87547) is in place and verified: treating-doctor-only verification, assignment, consent, revocation, and denial of admin/reviewer/patient all pass tests.

Of the six P2 items:
- 1 (client-side scan PDF) — Unresolved.
- 1 (voice patient reporting not persisted) — Unresolved / missing feature.
- 1 (no browser automation tests) — Unresolved / missing.
- 1 (no CSP headers) — Fully resolved (CSP now set globally).
- 1 (API key in .env) — Partially resolved (gitignored; no prod secrets management).
- 1 (voice transcripts in logs) — Partially resolved (audit logs record language only).

## 2. P2 finding 1 — Client-side PDF generation for multi-page scans

1. ID/Title: P2-1 "Client-side PDF generation for multi-page scans uses hardcoded scaling and fragile binary embedding."
2. Module: Smart Scan / document upload (`public/app.js`).
3. Original description: `buildPdfFromJpegs` embeds JPEGs with placeholder dimensions and a hardcoded `612 0 0 792` content transform; dimensions read from JPEG are not used for scaling.
4. Current behavior: Scanned pages are converted to JPEG and combined into a PDF in the browser. The PDF places each image with a fixed 612x792 transform, ignoring actual image dimensions. Large or portrait images may be clipped or distorted.
5. Expected behavior: Each page image should be scaled to fit the PDF page while preserving aspect ratio; output should be readable for downstream Gemini extraction.
6. Root cause: `buildPdfFromJpegs` computes `dims` via `jpegDimensions` but does not use `dims.w`/`dims.h` in the content stream or MediaBox. The transform `612 0 0 792` is a placeholder.
7. Source files/functions: `public/app.js` lines 1124 (call site), 1162-1225 (`buildPdfFromJpegs`), `jpegDimensions`.
8. API endpoints: None (client-side). Upload uses existing `/api/v1/documents` (or smart-scan upload path).
9. DB tables: documents (metadata after upload).
10. Security implications: Low. Client-side only; no new attack surface. Risk is data quality, not exposure.
11. Clinical reliability: Medium. Distorted/clipped scans reduce extraction accuracy.
12. UX implications: Scanned PDFs may be unreadable; users may need to rescan.
13. Reproduction: Scan multiple pages of different sizes; export PDF; inspect rendering.
14. Existing tests: None for smart scan PDF.
15. Missing tests: Visual/render checks for multi-page scan PDF; dimension correctness.
16. Recommended solution: Use `dims.w`/`dims.h` to compute a scale factor fitting 612x792; emit correct cm transform; consider server-side PDF generation for reliability.
17. Dependencies: Smart Scan, document extraction.
18. Complexity: Medium.

Status: Unresolved (code unchanged since audit).

## 3. P2 finding 2 — Voice patient health reporting not persisted

1. ID/Title: P2-2 "Voice patient health reporting not persisted to a patient-reported store."
2. Module: Voice AI / patient portal (`public/app.js`, `server.js`).
3. Original description: Modal exists but submits nothing to backend; no patient-reported provenance.
4. Current behavior: No dedicated patient voice health-reporting modal exists. The patient voice assistant (`openVoiceAssistantModal`) is Q&A only. The `voice_notes` table supports a `mode` column but no endpoint stores patient-reported notes.
5. Expected behavior: Patient can dictate health information; transcript stored with `role='patient'`, `mode='reporting'`, `status='patient_reported'`; doctor can review; provenance preserved.
6. Root cause: Feature not implemented. `voice_notes` table exists but no `/api/v1/voice/report` endpoint or UI.
7. Source files: `server.js` (voice endpoints at ~1445-1495), `public/app.js` (voice modals), `migrations/009_voice_notes.sql`.
8. API endpoints: Missing. Existing: `/api/v1/voice/dictate`, `/api/v1/voice/ask`.
9. DB tables: `voice_notes` (supports mode/status).
10. Security implications: Medium. Patient-reported data must be isolated and labeled; must not be treated as verified clinical fact.
11. Clinical reliability: High. Unlabeled patient-reported info could be misused if not clearly marked.
12. UX implications: Patients cannot report symptoms by voice; feature advertised but absent.
13. Reproduction: Log in as patient; no voice reporting entry point exists.
14. Existing tests: None.
15. Missing tests: Patient report submission, provenance, doctor review, consent.
16. Recommended solution: Add `/api/v1/voice/report` endpoint (patient role), store with provenance, add UI modal, mark as patient-reported in summaries.
17. Dependencies: Voice AI, longitudinal summary (patient-reported labeling), consent.
18. Complexity: Medium.

Status: Unresolved (missing feature).

## 4. P2 finding 3 — No browser automation tests

1. ID/Title: P2-3 "No browser automation tests for new features (smart scan, voice)."
2. Module: Testing / QA.
3. Original description: No Playwright/Cypress; smart scan and voice UI not E2E tested.
4. Current behavior: Test suite uses Bun HTTP-level tests only (`tests/*.mjs`). No browser automation. Verified by `package.json` (no playwright/cypress dependency) and `node_modules`.
5. Expected behavior: Critical UI workflows (smart scan, voice) covered by browser E2E tests.
6. Root cause: No browser test framework installed or configured.
7. Source files: `package.json`, `tests/`.
8. API endpoints: All UI-driven endpoints.
9. DB tables: N/A.
10. Security implications: Medium. UI authorization bypass and XSS regressions may go undetected.
11. Clinical reliability: Low direct impact.
12. UX implications: UI regressions (modals, camera, mic) not caught.
13. Reproduction: `ls node_modules/.bin | grep playwright` returns nothing.
14. Existing tests: Bun HTTP tests (340 checks) + Python (45).
15. Missing tests: Playwright E2E for scan, voice, summary, auth.
16. Recommended solution: Add Playwright, write E2E for login, document upload, summary, smart scan (with fake camera), voice (with mocked SpeechRecognition).
17. Dependencies: All UI features.
18. Complexity: High.

Status: Unresolved (missing).

## 5. P2 finding 4 — No Content-Security-Policy headers on HTML responses

1. ID/Title: P2-4 "No Content-Security-Policy headers on HTML responses (only on document downloads)."
2. Module: Security headers (`server.js`).
3. Original description: Audit claimed CSP only on document downloads.
4. Current behavior: `SECURITY_HEADERS` (line 2008) includes a CSP applied globally via `finalize()` (line 2018), with route-specific override preserved. CSP is present on HTML responses.
5. Expected behavior: CSP on all responses.
6. Root cause: Audit finding was inaccurate or was resolved after audit. Code evidence shows CSP present.
7. Source files/functions: `server.js` lines 2004-2020 (`SECURITY_HEADERS`, `finalize`).
8. API endpoints: All.
9. DB tables: N/A.
10. Security implications: Resolved. CSP mitigates XSS.
11. Clinical reliability: N/A.
12. UX implications: None (CSP compatible with app).
13. Reproduction: `curl -I http://.../` shows Content-Security-Policy.
14. Existing tests: Security tests (85 passed) may check headers.
15. Missing tests: Explicit CSP assertion in tests.
16. Recommended solution: None needed; optionally add test assertion.
17. Dependencies: None.
18. Complexity: Low (already done).

Status: Fully resolved.

## 6. P2 finding 5 — Gemini API key stored in ai-service/.env

1. ID/Title: P2-5 "Gemini API key stored in `ai-service/.env` (acceptable for dev; needs secrets management for prod)."
2. Module: Configuration / secrets.
3. Original description: API key in .env; needs secrets management for production.
4. Current behavior: `ai-service/.env` exists locally and is gitignored (`.gitignore` lines 2-3: `.env`, `.env.*`; `!.env.example`). `git ls-files` shows no .env tracked. `.env.example` provided.
5. Expected behavior: Secrets managed via vault/secrets manager in production; .env only for dev.
6. Root cause: No production secrets management implemented; dev uses .env.
7. Source files: `.gitignore`, `ai-service/.env`, `ai-service/.env.example`, `ai-service/config.py`.
8. API endpoints: All AI endpoints.
9. DB tables: N/A.
10. Security implications: Medium for production. Dev-safe (gitignored). Risk if .env committed or shared.
11. Clinical reliability: N/A.
12. UX implications: None.
13. Reproduction: `git ls-files | grep .env` returns nothing.
14. Existing tests: None for secrets.
15. Missing tests: Secret-leak scanning in CI.
16. Recommended solution: Document production secrets management; add CI secret scanning; keep .env dev-only.
17. Dependencies: Deployment.
18. Complexity: Low (docs) / Medium (vault integration).

Status: Partially resolved (dev-safe; prod secrets management pending).

## 7. P2 finding 6 — Voice transcripts and AI prompts may contain sensitive data in logs

1. ID/Title: P2-6 "Voice transcripts and AI prompts may contain sensitive data in process env/logs; logging reviewed but not fully audited."
2. Module: Voice AI / logging.
3. Original description: Logging not fully audited for sensitive data.
4. Current behavior: Audit logs record only language, not transcript content (`server.js` lines 1466, 1494). Python voice CLI prints structured JSON (not transcript echoed beyond original_transcript field in response). Gemini client logs model errors, not prompts/transcripts.
5. Expected behavior: No sensitive transcript or prompt content in logs.
6. Root cause: Audit logs are clean; Python error logging may include model error details but not transcript. Partially addressed.
7. Source files: `server.js` 1466, 1494; `ai-service/services/voice_cli.py`; `ai-service/gemini/client.py`.
8. API endpoints: `/api/v1/voice/dictate`, `/api/v1/voice/ask`.
9. DB tables: `voice_notes` (stores transcript — intended).
10. Security implications: Medium. Transcript in DB is intended; logs should not contain it.
11. Clinical reliability: N/A.
12. UX implications: None.
13. Reproduction: Trigger voice dictation; check server logs for transcript text.
14. Existing tests: None for log content.
15. Missing tests: Log-scanning test for sensitive data.
16. Recommended solution: Add log review / redaction; ensure Python logs exclude prompts; add test.
17. Dependencies: Voice AI.
18. Complexity: Low.

Status: Partially resolved (audit logs clean; Python logging not fully audited).

## 8. P1 remediation regression check

Verified against commit 7a87547:
- Treating doctor verification: pass (test "treating doctor can verify summary").
- Doctor assignment: enforced via `isDoctorAssigned` in verify endpoint.
- Care-sharing consent: enforced via `hasConsent` in verify endpoint.
- Consent revocation: marks summaries stale; verify returns 403 (test "revoked consent prevents verification").
- Administrator denial: 403 (test "admin cannot verify summary").
- Reviewer denial: 403 (test "reviewer cannot verify summary").
- Patient denial: 403 (test "patient cannot verify summary").
- Direct API authorization: all unauthorized roles return 403 at backend.
- Verification audit records: `verified_by` stores doctor user id (test "verification stores doctor identity").
- Version history, stale detection, PDF export: tests pass (35/35).

No regressions detected. Full suite: Bun 295 passed, Python 45 passed, frontend build passed.

## 9. Priority ranking

| Rank | Finding | Priority rationale |
|---|---|---|
| 1 | P2-2 Voice patient reporting not persisted | Patient safety + data integrity; feature advertised; missing provenance. |
| 2 | P2-1 Client-side scan PDF fragile | Clinical reliability; scanned docs drive extraction. |
| 3 | P2-6 Voice transcripts in logs | Privacy; partial; low effort to harden. |
| 4 | P2-5 API key secrets management | Security for production; dev already safe. |
| 5 | P2-3 No browser automation tests | Quality; high effort; enables regression detection. |
| 6 | P2-4 CSP headers | Already resolved; no action. |

## 10. Cross-feature dependencies

- P2-1 ↔ Smart Scan, document extraction, Gemini.
- P2-2 ↔ Voice AI, longitudinal summary (patient-reported labeling), consent, document management.
- P2-3 ↔ All UI features.
- P2-4 ↔ Security headers (resolved).
- P2-5 ↔ Deployment.
- P2-6 ↔ Voice AI, audit logging.

## 11. Proposed implementation sequence

1. Phase 5a: Harden voice logging (P2-6) — low effort.
2. Phase 5b: Implement patient voice reporting (P2-2) — medium effort.
3. Phase 5c: Fix scan PDF generation (P2-1) — medium effort.
4. Phase 5d: Add Playwright E2E (P2-3) — high effort.
5. Phase 5e: Production secrets management docs/tooling (P2-5) — low-medium.
6. P2-4: No action needed.

## 12. Acceptance criteria

P2-1: Scanned multi-page PDF renders each page without clipping; dimensions respected; extraction still works.
P2-2: Patient can submit voice report; stored with patient role/mode/status; doctor can review; provenance preserved; not treated as verified fact.
P2-3: Playwright suite runs in CI; covers login, upload, summary, scan (fake camera), voice (mocked STT).
P2-4: CSP header present on all HTML responses (verified).
P2-5: .env gitignored (verified); production secrets documented.
P2-6: No transcript/prompt content in logs (verified by test).

## 13. Required regression tests

- Smart scan PDF dimension/render test.
- Patient voice report submission + provenance test.
- Log content scan test.
- E2E smoke tests for scan and voice.

## 14. Remaining uncertainties

- Whether `jpegDimensions` correctly parses all JPEG variants (not tested).
- Browser SpeechRecognition Telugu/Hindi accuracy unverified.
- No production deployment tested.
- Smart scan not tested on real mobile devices.
- Whether patient voice reporting UI should be a separate modal or part of assistant (product decision).