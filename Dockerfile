FROM oven/bun:1.4-slim

WORKDIR /app

# Application files only. Data, backups, .env and local docs are not baked in.
COPY package.json ./
COPY db.js server.js ./
COPY lib ./lib
COPY migrations ./migrations
COPY public ./public
COPY scripts ./scripts

# Create the persistent folders and hand ownership to the unprivileged user
# before switching to it, otherwise mkdir in / fails during the build.
RUN mkdir -p /data /backups && chown -R bun:bun /app /data /backups

USER bun

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATABASE_PATH=/data/meditrace.db \
    BACKUP_DIR=/backups \
    TRUST_PROXY=1 \
    COOKIE_SECURE=auto

VOLUME ["/data", "/backups"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "const r = await fetch('http://127.0.0.1:3000/readyz'); process.exit(r.ok ? 0 : 1)"

CMD ["bun", "server.js"]
