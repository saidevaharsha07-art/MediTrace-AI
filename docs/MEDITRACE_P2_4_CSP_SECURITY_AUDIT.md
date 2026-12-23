# MediTrace P2-4 CSP Security Audit

## Existing implementation
SECURITY_HEADERS in server.js applied via finalize() to all responses. Route-specific stricter CSP on document download (sandbox).

## Actual policy
default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'

## HTTP header verification
CSP present on main page, API responses. Permissions-Policy corrected to allow camera=(self), microphone=(self) to support Smart Scan and voice.

## Unsafe directive findings
- style-src 'unsafe-inline' required because inline style attributes are used throughout the frontend. Safer alternative (hashes) impractical.
- No unsafe-eval.
- img-src data: and blob: required for previews/thumbnails.

## Browser compatibility
2 CSP Playwright tests pass: no CSP violations on dashboard, header present.

## Nonce/hash
Not used. Protection via 'self' script-src and no inline scripts.

## Deployment
CSP set by application server. No proxy/CDN duplicate identified in repo.

## Changes made
- Permissions-Policy camera/microphone changed from () to (self).

## Test counts
Playwright: 27 passed.
Bun: 338 passed.
Python: 45 passed.
Frontend build: passed.

## Remaining risks
- 'unsafe-inline' styles reduce strictness.
- Production deployed CSP not inspected (local only).

## Commit SHA
To be recorded.