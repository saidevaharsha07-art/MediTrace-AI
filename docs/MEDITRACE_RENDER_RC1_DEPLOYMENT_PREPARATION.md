# MediTrace Render RC1 Deployment Preparation

## Deployment settings
- Service type: Docker Web Service.
- Dockerfile: ./Dockerfile.
- Health check path: /readyz.
- Persistent disk: /data (1 GB).
- Start command: bun server.js (Dockerfile CMD).

## Persistent paths
- DATABASE_PATH=/data/meditrace.db (SQLite).
- BACKUP_DIR=/data/backups.
- Documents stored as encrypted BLOBs in SQLite; no separate file storage.

## Required environment variables
NODE_ENV=production, HOST=0.0.0.0, PORT=10000, DATABASE_PATH=/data/meditrace.db, BACKUP_DIR=/data/backups, TRUST_PROXY=1, COOKIE_SECURE=auto, DOCUMENT_ENCRYPTION_KEY (secret), ADMIN_EMAIL/PASSWORD/NAME (first start), GEMINI_API_KEY (secret, optional for AI), GEMINI_MODEL.

## Health-check endpoint
GET /readyz returns 200 when DB and encryption ready; 503 otherwise. No sensitive data exposed.

## Startup command
bun server.js (via Dockerfile CMD). Bun serves on HOST:PORT.

## Test results
- Playwright: 27 passed.
- Bun: 338 passed.
- Python: 45 passed.
- Frontend build: passed.

## Remaining manual steps
- Create Render account and service.
- Mount persistent disk at /data.
- Set secret env vars in dashboard.
- Deploy image.
- Verify /readyz and login.
- Run smoke tests with synthetic data.

Final status: READY WITH MANUAL CONFIGURATION REQUIRED