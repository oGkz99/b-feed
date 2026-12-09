#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"
mkdir -p backups
umask 077
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
ARCHIVE="$ROOT/backups/miniflux-$STAMP.dump"
if ! docker compose exec -T db pg_dump --format=custom --no-owner --username=miniflux --dbname=miniflux > "$ARCHIVE"; then
  rm -f "$ARCHIVE"
  echo "バックアップに失敗しました。" >&2
  exit 1
fi
chmod 600 "$ARCHIVE"
printf '%s\n' "$ARCHIVE"
