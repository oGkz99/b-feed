#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"

# named volumeは保持し、データベースサービスを削除しない。
docker compose pull miniflux db
docker compose build bfeed
docker compose up -d db miniflux bfeed
