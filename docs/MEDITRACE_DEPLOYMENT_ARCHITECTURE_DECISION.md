# MediTrace Deployment Architecture Decision

## 1. Current architecture
Bun/JS server (server.js) + Python AI service (ai-service, invoked via subprocess) + bun:sqlite (SQLite) + local filesystem document storage (encrypted). No Vercel config, no api/ directory, no PostgreSQL driver.

## 2. Current database and persistence
- bun:sqlite (Bun's built-in SQLite), WAL mode.
- DATABASE_PATH env var; default ./data/meditrace.db.
- Migrations run on startup from migrations/*.sql.
- Document files stored encrypted on local filesystem.
- Sessions stored in SQLite.

## 3. Vercel compatibility
NOT VIABLE. Reasons:
- Long-running Bun server (Bun.serve) is not a Vercel serverless function.
- Python AI service invoked as subprocess; Vercel serverless does not support long-running Python subprocesses reliably.
- SQLite on local filesystem is ephemeral on Vercel; data would be lost between invocations.
- File uploads and document storage require persistent filesystem.
- Camera/PDF uploads and summary generation need longer timeouts than serverless limits.

## 4. Supabase compatibility
Supabase PostgreSQL is not currently used. No PostgreSQL driver or migration exists. A migration would require rewriting db.js, all SQL dialect differences, and a new migration system. Not implemented.

## 5. Python AI service hosting
Requires a host that supports Python runtime and subprocess invocation alongside Bun. A container (Docker) on a persistent host is suitable.

## 6. Gemini integration
GEMINI_API_KEY and GEMINI_MODEL loaded server-side from environment. Python subprocess receives them via env. Reuse existing integration; no duplicate client.

## 7. Docker requirement
Dockerfile exists and was updated to include Python and ai-service. Docker daemon was unavailable during RC1 preparation. Docker is the recommended deployment artifact, not Vercel.

## 8. Security implications
Container deployment preserves all security controls. No weakening required. Use provider-side env vars for secrets.

## 9. Recommended deployment architecture
Containerized deployment on a persistent host (VPS, Render, Fly.io, Railway) with:
- Persistent volume for SQLite and encrypted documents.
- Reverse proxy with HTTPS.
- Environment variables configured in provider dashboard.
- Health check on /readyz.

## 10. Required implementation changes
- None for architecture. Dockerfile already updated.
- Optional: add a /healthz endpoint verification (already /readyz exists).

## 11. Required environment variables
See DEPLOYMENT.md: NODE_ENV, HOST, PORT, DATABASE_PATH, DOCUMENT_ENCRYPTION_KEY, ADMIN_EMAIL/PASSWORD/NAME, TRUST_PROXY, COOKIE_SECURE, etc. All via provider env, never committed.

## 12. Migration requirements
None. SQLite migrations run on startup. No PostgreSQL migration planned.

## 13. Deployment sequence
1. Build Docker image.
2. Push to container registry.
3. Deploy to host with persistent volume.
4. Set env vars.
5. Start; verify /readyz.
6. Run smoke tests.

## 14. Rollback strategy
Redeploy previous image; restore database backup from BACKUP_DIR.

## 15. Remaining external dependencies
- Container registry and host account.
- Docker daemon.
- Gemini API key for live test.
- Real device testing.

Recommendation: VERCEL ARCHITECTURE NOT VIABLE