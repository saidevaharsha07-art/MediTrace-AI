FROM oven/bun:1.4-slim

# Install Python for the AI service
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv && rm -rf /var/lib/apt/lists/*

# Debian blocks system-wide pip installs (PEP 668). The venv also provides the
# `python` command that server.js uses to start the AI service.
RUN python3 -m venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH

WORKDIR /app

COPY package.json ./
COPY db.js server.js ./
COPY lib ./lib
COPY migrations ./migrations
COPY public ./public
COPY scripts ./scripts
COPY ai-service ./ai-service

# Install Python dependencies if requirements exist
RUN if [ -f ai-service/requirements.txt ]; then pip install --no-cache-dir -r ai-service/requirements.txt; fi

RUN mkdir -p /data /backups && chown -R bun:bun /app /data /backups

# No USER instruction: the entrypoint starts as root to fix volume ownership,
# then runs the application as `bun`. Kept root-owned so the app can't edit it.
COPY --chmod=0755 scripts/docker-entrypoint.sh /usr/local/bin/meditrace-entrypoint
ENTRYPOINT ["meditrace-entrypoint"]

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATABASE_PATH=/data/meditrace.db \
    BACKUP_DIR=/backups \
    TRUST_PROXY=1 \
    COOKIE_SECURE=auto

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "const r = await fetch('http://127.0.0.1:3000/readyz'); process.exit(r.ok ? 0 : 1)"

CMD ["bun", "server.js"]