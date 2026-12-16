#!/usr/bin/env bash
set -eo pipefail
cd "$(dirname "$0")"

export APP_PORT="${APP_PORT:-3000}"
export APP_HOSTNAME="${APP_HOSTNAME:-0.0.0.0}"

cd backend
exec node dist/server.cjs 2>&1
