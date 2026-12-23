#!/bin/sh
# Volumes are mounted owned by root. Hand /data to the unprivileged `bun` user,
# then drop root for good before the application starts.
set -eu

if [ "$(id -u)" = "0" ]; then
  chown -R bun:bun /data
  export HOME=/home/bun
  exec setpriv --reuid=bun --regid=bun --init-groups --no-new-privs "$@"
fi

exec "$@"
