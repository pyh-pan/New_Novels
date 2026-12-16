#!/usr/bin/env bash
set -eo pipefail
cd "$(dirname "$0")"

echo "[install] step: start"
cd backend

if [ -f package.json ]; then
  echo "[install] step: npm ci --omit=dev in $(pwd)"
  npm ci --omit=dev 2>&1
fi

echo "[install] step: init_db"
node dist/init_db.cjs 2>&1

echo "[install] step: seed_db"
node dist/seed_db.cjs 2>&1

echo "[install] done"
