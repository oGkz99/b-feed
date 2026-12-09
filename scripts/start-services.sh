#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"

attempt=0
until docker info >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 150 ]; then
    echo "Docker Desktopが5分以内に起動しませんでした。" >&2
    exit 1
  fi
  sleep 2
done
docker compose up -d db miniflux bfeed
