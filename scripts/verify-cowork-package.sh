#!/usr/bin/env sh
set -eu

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
COWORK_DIR="$ROOT_DIR/apps/targets/cowork"
SKILL_DIR="${HOME}/.codex/skills/cowork-publish"

echo "[verify:cowork] Running prepack..."
sh "$COWORK_DIR/prepack.sh"

if [ -f "$SKILL_DIR/cowork.py" ]; then
  echo "[verify:cowork] Running official cowork.py precheck..."
  python3 -B "$SKILL_DIR/cowork.py" precheck "$COWORK_DIR"
fi

if [ -d "$SKILL_DIR/transform/verifiers" ]; then
  for v in \
    verify_entry_scripts.sh \
    verify_frontend_built.sh \
    verify_db_props_keys.sh \
    verify_db_url_safe.sh \
    verify_no_external_infra.sh \
    verify_no_file_db.sh \
    verify_no_migrations_tool.sh \
    verify_sso_correct.sh \
    verify_css_no_abs_url.sh \
    verify_app_env_naming.sh \
    verify_npm_lock_sync.sh \
    verify_no_dev_artifacts.sh \
    verify_zip_layout.sh
  do
    SCRIPT="$SKILL_DIR/transform/verifiers/$v"
    if [ -f "$SCRIPT" ]; then
      echo "[verify:cowork] verifier: $v"
      bash "$SCRIPT" "$COWORK_DIR"
    fi
  done
fi

echo "[verify:cowork] ALL CHECKS PASSED"
