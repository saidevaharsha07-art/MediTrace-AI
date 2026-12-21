# MediTrace — Production Deployment Guide

This guide covers running MediTrace as a single-instance production service with SQLite,
encrypted document storage, TLS behind a reverse proxy, backups and monitoring.

MediTrace uses **zero external npm packages**. It needs only **Bun** (1.3 or later; tested with 1.4).

---

## 1. Files you need on the server

```
server.js  db.js  package.json  .env.example
migrations/   lib/   public/   scripts/
```

Do **not** copy `data/`, `backups/`, `.env`, or demo files to production. The `.gitignore`
already excludes them.

---

## 2. Secrets and configuration

Copy `.env.example` to `.env` and fill in real values. Bun loads `.env` automatically.
Never commit `.env`.

| Variable | Required | Meaning |
|---|---|---|
| `NODE_ENV` | Yes | Must be `production`. This disables demo data and enables production checks. |
| `HOST` | Yes | Use `127.0.0.1` behind a reverse proxy, or `0.0.0.0` inside a container. |
| `PORT` | Yes | Default `3000`. |
| `DATABASE_PATH` | Yes | SQLite file path on persistent storage, e.g. `/var/lib/meditrace/meditrace.db`. |
| `DOCUMENT_ENCRYPTION_KEY` | Yes | Active key, 64 hex characters (32 bytes). The server refuses to start without it in production. |
| `DOCUMENT_ENCRYPTION_KEY_PREVIOUS` | Rotation only | Old key(s), comma-separated, kept so old documents can be read during key rotation. Remove after rotation is verified. |
| `CONSENT_NOTICE_VERSION` | Optional | Version string recorded with every patient consent (default `2026-12-20`). Change it when the privacy notice text changes. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | First start only | Creates the first administrator when the database has no users. Password must be at least 12 characters. |
| `TRUST_PROXY` | Behind proxy | Set to `1` so the real client IP and HTTPS state come from `X-Forwarded-For` / `X-Forwarded-Proto`. Leave unset when clients connect directly. |
| `COOKIE_SECURE` | Optional | `auto` (default) marks cookies `Secure` on HTTPS requests. `false` is refused in production. |
| `SESSION_IDLE_HOURS` | Optional | Idle session lifetime in hours, 1–168. Default `12`. Sessions also end 7 days after sign-in. |
| `RATE_LIMIT_MAX` | Optional | API requests per minute per IP. Default `600`. |
| `AUTH_RATE_MAX` | Optional | Login/register/password requests per 10 minutes per IP. Default `100`. |
| `ACCOUNT_FAIL_MAX` | Optional | Failed sign-ins per account across all IPs in 15 minutes. Default `20`. |
| `BACKUP_DIR`, `BACKUP_KEEP` | Optional | Backup folder and number of snapshots to keep. Defaults `./backups`, `14`. |

Generate the encryption key:

```bash
openssl rand -hex 32
# or
bun -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

**Store the key separately from the database and backups** (secret manager or password
manager). If the key is lost, encrypted documents cannot be opened. The key is not stored in
backups. Key rotation is supported with `scripts/rotate-key.js` (see section 7).

---

## 3. First start

```bash
cd /opt/meditrace
bun server.js
```

On the first production start MediTrace:

1. Creates the schema by running `migrations/*.sql` in order and records them in `schema_migrations`.
2. Creates **one administrator** from `ADMIN_EMAIL` / `ADMIN_PASSWORD`. No demo users, patients or records are created.
3. Writes a JSON startup log line. The seed mode appears as `bootstrap-admin`.

Check the service:

```bash
curl -s http://127.0.0.1:3000/healthz   # {"status":"ok",...}
curl -s http://127.0.0.1:3000/readyz    # {"status":"ready","database":"ok","documentEncryption":"enabled"}
```

Sign in as the bootstrap administrator, create staff accounts (doctors, reviewers), and
remove or change the bootstrap password from the Profile page. The bootstrap password is
never shown in logs.

### Demo mode (development only)

In development (`NODE_ENV` not set or `development`) with an empty database, MediTrace seeds
the demo accounts shown on the sign-in page. Demo data is never created when
`NODE_ENV=production`. Set `SEED_DEMO=0` to disable demo seeding in development too.

To reset local development data: stop the server, delete the `data/` folder, and start again.

---

## 4. HTTPS reverse proxy

Terminate TLS at a reverse proxy. Example for **nginx**:

```nginx
server {
    listen 443 ssl http2;
    server_name meditrace.example.in;

    ssl_certificate     /etc/letsencrypt/live/meditrace.example.in/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/meditrace.example.in/privkey.pem;

    client_max_body_size 12m;   # 10 MB document limit plus form fields

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        # Overwrite (do not append) so clients cannot spoof the address.
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

With this setup set `TRUST_PROXY=1` and `COOKIE_SECURE=auto`. MediTrace then:

- marks the session and CSRF cookies `Secure`;
- adds `Strict-Transport-Security`;
- reads the client IP from `X-Forwarded-For` (only when `TRUST_PROXY=1`).

MediTrace reads the **right-most** `X-Forwarded-For` entry when `TRUST_PROXY=1`, because that
is the address the single trusted proxy saw. The example above overwrites the header with
`$remote_addr`. If your proxy uses `$proxy_add_x_forwarded_for`, the right-most entry is still
the real client, but prefer overwriting. Do not set `TRUST_PROXY=1` when clients connect
directly to MediTrace.

---

## 5. Run as a service

### Option A — systemd (Linux host)

`/etc/systemd/system/meditrace.service`:

```ini
[Unit]
Description=MediTrace healthcare records platform
After=network.target

[Service]
Type=simple
User=meditrace
Group=meditrace
WorkingDirectory=/opt/meditrace
EnvironmentFile=/opt/meditrace/.env
ExecStart=/usr/local/bin/bun server.js
Restart=on-failure
RestartSec=3
# hardening
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/meditrace /var/backups/meditrace
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now meditrace
sudo journalctl -u meditrace -f
```

### Option B — Docker

```bash
docker build -t meditrace:1.1.0 .
docker run -d --name meditrace --restart unless-stopped \
  --env-file .env \
  -p 127.0.0.1:3000:3000 \
  -v /var/lib/meditrace:/data \
  -v /var/backups/meditrace:/backups \
  meditrace:1.1.0
```

The image runs as the non-root `bun` user (uid 1000), stores the database in `/data`,
writes backups to `/backups`, and has a `HEALTHCHECK` on `/readyz`. In Docker set
`HOST=0.0.0.0` and `DATABASE_PATH=/data/meditrace.db` (the image sets these defaults).

Verified during the security audit (Docker Engine 29.10.1): image build succeeded; the
container reported `/readyz` 200 with `documentEncryption: "enabled"`; the demo login was
rejected (401); the bootstrap admin login worked (200); `bun scripts/backup.js` wrote a
verified backup to `/backups`; `/data` and `/backups` were owned by uid 1000; and the
container health status became `healthy`. `.dockerignore` keeps `.env`, `data/`, `backups/`,
`*.db` and `tests/` out of the build context.

---

## 6. Upgrades and migrations

- Migrations are SQL files in `migrations/`, applied in name order at startup inside a
  transaction and recorded in `schema_migrations`.
- Existing databases created before the migration system are detected and marked as
  `001_initial.sql` automatically.
- **Before every upgrade:** run a backup. Then replace the files and restart.
- Never edit the production database by hand. The audit log uses a hash chain; manual
  changes to audit rows are detected by the integrity check.

---

## 7. Backup and recovery

### Backup

```bash
cd /opt/meditrace
bun scripts/backup.js
```

The script uses `VACUUM INTO` to write a consistent snapshot (including WAL data), runs
`PRAGMA integrity_check`, checks required tables, writes a `.sha256` checksum and a `.json`
manifest, rotates old snapshots (`BACKUP_KEEP`), and records `backup_created` in the audit log.
Output is one JSON line on success.

Daily cron example (02:00) with an off-site copy:

```cron
0 2 * * * cd /opt/meditrace && /usr/local/bin/bun scripts/backup.js >> /var/log/meditrace-backup.log 2>&1
30 2 * * * rsync -a --delete /var/backups/meditrace/ backup-host:/srv/meditrace-backups/ >> /var/log/meditrace-backup.log 2>&1
```

Backups contain encrypted document blobs and patient data. Protect the backup folder like
the live database. Keep `DOCUMENT_ENCRYPTION_KEY` in a separate secret store.

### Restore

```bash
sudo systemctl stop meditrace
cd /opt/meditrace
bun scripts/restore.js /var/backups/meditrace/meditrace-<timestamp>.db
# or to another path first: --to /tmp/restored.db
sudo systemctl start meditrace
curl -s http://127.0.0.1:3000/readyz
```

The restore script verifies the checksum file, `PRAGMA integrity_check` and required
tables, then atomically swaps the file and removes stale WAL/SHM files. It refuses to
overwrite an existing database without `--force`. Test a restore at least once before
go-live and after any upgrade. `tests/security.mjs` covers the full recovery path: backup,
restore to a new file, start the server against the restored file, sign in, verify the audit
chain and decrypt both normal and backfilled documents.

### Key rotation

New documents use the `MTE2` blob format: `"MTE2" | key id (8 hex) | iv | tag | ciphertext`.
The key id is derived from the key with SHA-256 and lets the server pick the right key from
the active key plus `DOCUMENT_ENCRYPTION_KEY_PREVIOUS`. `MTE1` blobs and old plaintext rows
remain readable.

```bash
# 1. Backup first
bun scripts/backup.js
# 2. Put the old key in DOCUMENT_ENCRYPTION_KEY_PREVIOUS and generate a new
#    DOCUMENT_ENCRYPTION_KEY in .env. Restart. /readyz shows previousKeyConfigured: true.
# 3. Stop the server, then re-encrypt old/plaintext documents:
sudo systemctl stop meditrace
bun scripts/rotate-key.js --dry-run   # optional: count what will change
bun scripts/rotate-key.js
# 4. Remove DOCUMENT_ENCRYPTION_KEY_PREVIOUS from .env, start the server, sign in
#    and open several documents. Check GET /api/v1/admin/audit/verify.
```

The script verifies the SHA-256 of each document before and after re-encryption, aborts on
any mismatch, does not change a row it cannot open, and records `documents_reencrypted` in
the audit log. Tasks that were still plaintext (`encrypted = 0`) are encrypted in the same
run. Keep the old key in the secret store until you are sure the rotation is complete.

---

## 8. Monitoring and logging

- **Logs:** JSON lines on stdout/stderr. API requests log `requestId`, `method`, `path`,
  `status`, `durationMs`, `ip`. Server errors log `request_failed` with a stack trace and
  the same `requestId` that is returned to the client in the error body (`reference: ...`).
  Ship logs to your log system and alert on `level: "error"`.
- **Health:** `GET /healthz` (process + DB check) and `GET /readyz` (DB + document encryption
  configured). Use `/readyz` for load balancers and uptime checks.
- **Audit integrity:** Administrators can click the audit page check or call
  `GET /api/v1/admin/audit/verify`. A mismatch means audit rows were changed outside the app.
- **Graceful shutdown:** `SIGINT`/`SIGTERM` stops accepting requests, checkpoints the WAL and
  closes the database.

---

## 9. Operational limits to know

- **One server process.** SQLite (WAL) handles many readers and one writer, which fits a
  clinic-sized workload. Rate limits and login throttles live in process memory, so they
  reset on restart and are not shared between instances. Do not run several app instances
  against the same SQLite file. For horizontal scaling, move to a server database and a
  shared rate-limit store (not implemented).
- **Session store** is the `sessions` table in SQLite. Sessions last 7 days and are checked
  against the user's current status on every request.
- **Upload size limit:** 10 MB per document (PDF, PNG, JPEG, WebP, verified by file content).
- **Retention:** audit logs, patient access history and expired sessions can be cleaned from
  the Audit Log page (administrators). Clinical records and documents are **not** deleted
  automatically by the retention job; medical-record retention is a policy decision.
- **Key rotation:** not automatic. Changing `DOCUMENT_ENCRYPTION_KEY` makes existing
  encrypted documents unreadable until they are re-encrypted with the new key.

---

## 10. Go-live checklist

- [ ] `NODE_ENV=production`, strong `ADMIN_PASSWORD`, no demo accounts exist.
- [ ] `DOCUMENT_ENCRYPTION_KEY` set, stored off-box, and backed up separately.
- [ ] Key rotation rehearsed on a copy with `scripts/rotate-key.js`.
- [ ] TLS active, `TRUST_PROXY=1`, cookies show `Secure` in the browser, HSTS header present.
- [ ] `/readyz` returns `documentEncryption: "enabled"`.
- [ ] Scheduled backups run and a test restore succeeded.
- [ ] Logs are collected; alerts on `/readyz` failures and `level: "error"`.
- [ ] Bootstrap password changed; real accounts created with least privilege.
- [ ] `bun tests/e2e.mjs`, `bun tests/audit-retention.mjs` and `bun tests/security.mjs` pass against a copy of the release.
- [ ] Privacy notice text reviewed; `CONSENT_NOTICE_VERSION` updated to match it.
- [ ] Grievance officer named; correction/deletion request process staffed (Data Requests page).
- [ ] Guardian consent process for minors defined and followed (see `COMPLIANCE.md`).
- [ ] Independent security review completed (see `COMPLIANCE.md`).
