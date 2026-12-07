#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"

if [ ! -f .env ]; then
  echo ".env がありません。README.md の起動手順を参照してください。" >&2
  exit 1
fi

set -a
. ./.env
set +a

PYTHON=${BFEED_PYTHON:-.venv/bin/python}
if [ ! -x "$PYTHON" ]; then
  PYTHON=python3
fi
exec "$PYTHON" -m b_feed rss --port "${BFEED_PORT:-8765}"
