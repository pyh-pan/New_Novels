#!/usr/bin/env sh
set -eu

COWORK_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$COWORK_DIR/../../.." 2>/dev/null && pwd || echo "")"

# Standalone pack copy mode (already pre-built before zip)
if [ ! -f "$REPO_ROOT/apps/web/package.json" ]; then
  if [ -f "$COWORK_DIR/frontend/dist/index.html" ] && [ -f "$COWORK_DIR/backend/dist/server.cjs" ]; then
    echo "[prepack] Prebuilt frontend/dist and backend/dist detected — skipping rebuild."
    exit 0
  fi
  echo "[prepack] FAIL: Missing prebuilt artifacts and monorepo root not found." >&2
  exit 1
fi

echo "[prepack] 1/4 Building frontend (@new-novels/web)..."
(cd "$REPO_ROOT" && pnpm --filter @new-novels/web build)
test -f "$REPO_ROOT/apps/web/dist/index.html" || {
  echo "[prepack] FAIL: apps/web/dist/index.html not produced" >&2
  exit 1
}

rm -rf "$COWORK_DIR/frontend/dist"
mkdir -p "$COWORK_DIR/frontend/dist"
cp -R "$REPO_ROOT/apps/web/dist/." "$COWORK_DIR/frontend/dist/"

echo "[prepack] 2/4 Copying canonical CaseV2 seed files..."
rm -rf "$COWORK_DIR/seed/cases"
mkdir -p "$COWORK_DIR/seed/cases"
cp "$REPO_ROOT"/seed/cases/*.v2.json "$COWORK_DIR/seed/cases/"

echo "[prepack] 3/4 Bundling CoWork backend entrypoints with esbuild..."
mkdir -p "$COWORK_DIR/backend/dist"
ESBUILD_BIN="$REPO_ROOT/node_modules/.bin/esbuild"
if [ ! -x "$ESBUILD_BIN" ]; then
  echo "[prepack] FAIL: esbuild binary not found at $ESBUILD_BIN" >&2
  exit 1
fi

for entry in server init_db seed_db; do
  "$ESBUILD_BIN" "$COWORK_DIR/backend/src/${entry}.ts" \
    --bundle \
    --platform=node \
    --target=node20 \
    --format=cjs \
    --external:pg \
    --external:pdf-parse \
    "--outfile=$COWORK_DIR/backend/dist/${entry}.cjs"
done

echo "[prepack] 4/4 Verifying backend/package-lock.json..."
if [ ! -f "$COWORK_DIR/backend/package-lock.json" ]; then
  (cd "$COWORK_DIR/backend" && npm install --package-lock-only --no-audit)
fi

chmod +x "$COWORK_DIR/install.sh" "$COWORK_DIR/start.sh" "$COWORK_DIR/health.sh" "$COWORK_DIR/prepack.sh"

echo "[prepack] OK: frontend/dist, seed/cases, and backend/dist/*.cjs ready."
