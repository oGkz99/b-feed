#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"
if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
  echo "使い方: ./scripts/restore-bfeed.sh backups/miniflux-YYYYMMDDTHHMMSSZ.dump" >&2
  exit 2
fi

ARCHIVE=$(realpath "$1")
CURRENT=$(./scripts/backup-bfeed.sh)
echo "現在のDBを $CURRENT に退避します。指定したバックアップへ復元します。"
docker compose stop bfeed miniflux
if ! docker compose exec -T db pg_restore --clean --if-exists --no-owner --username=miniflux --dbname=miniflux < "$ARCHIVE"; then
  echo "復元に失敗しました。現在DBの退避先: $CURRENT" >&2
  echo "B-feedとMinifluxは停止したままです。退避先を指定して再復元してください。" >&2
  exit 1
fi
docker compose up -d miniflux bfeed
