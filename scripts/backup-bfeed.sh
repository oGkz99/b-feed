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
GALAXY_ARCHIVE="$ROOT/backups/galaxy-$STAMP.sqlite3"
# sqlite3.backup is consistent even if the reader is saving a layout.
if ! docker compose exec -T bfeed python -c '
import sqlite3
import sys
from pathlib import Path

source_path = Path("/app/data/galaxy.sqlite3")
if source_path.is_file():
    with sqlite3.connect(source_path.as_uri() + "?mode=ro", uri=True) as source:
        target = sqlite3.connect(":memory:")
        source.backup(target)
        sys.stdout.buffer.write(target.serialize())
' > "$GALAXY_ARCHIVE"; then
  rm -f "$GALAXY_ARCHIVE"
  echo "銀河配置のバックアップに失敗しました。Minifluxのバックアップは保存済みです。" >&2
  exit 1
fi
if [ ! -s "$GALAXY_ARCHIVE" ]; then rm -f "$GALAXY_ARCHIVE"; fi
printf '%s\n' "$ARCHIVE"
