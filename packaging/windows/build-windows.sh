#!/usr/bin/env bash
# Builds the Windows installer: dist/windows/Storely-POS-Setup-<version>-x64.exe
#
# Runs on Linux (Ubuntu/Debian, WSL, or the GitHub Actions ubuntu runner):
# no Windows machine is needed. It
#   1. builds the Next.js frontend (standalone server),
#   2. installs the backend's production dependencies for win32-x64 and drops
#      in the Windows builds of its two native modules (better-sqlite3, usb),
#   3. bundles node.exe (from the node-win-x64 npm package),
#   4. converts the app icon to .ico, compiles the launcher and the installer
#      with NSIS (makensis).
#
# Requirements: Node.js 24 + npm, curl, tar, python3, nsis (makensis),
# imagemagick (convert).  On Ubuntu:  sudo apt-get install nsis imagemagick
#
# Usage:  packaging/windows/build-windows.sh
# Options (environment):
#   NODE_WIN_VERSION=24.23.0   Node.js version bundled into the app
#   SKIP_FRONTEND_BUILD=1      reuse an existing frontend/.next build
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
OUT="$ROOT/dist/windows"
STAGE="$OUT/stage"
WORK="$OUT/work"
VERSION="$(node -p "require('$ROOT/backend/package.json').version")"
NODE_WIN_VERSION="${NODE_WIN_VERSION:-24.23.0}"
NODE_ABI="$(node -p "require('$ROOT/packaging/windows/node-abi.json')['${NODE_WIN_VERSION%%.*}']")"

say() { printf '\n==> %s\n' "$*"; }
need() { command -v "$1" >/dev/null || { echo "missing: $1 ($2)" >&2; exit 1; }; }
need node "Node.js 24"; need npm "Node.js 24"; need curl curl; need tar tar
need makensis "sudo apt-get install nsis"; need convert "sudo apt-get install imagemagick"

say "Storely POS $VERSION for Windows x64 (Node.js $NODE_WIN_VERSION, ABI $NODE_ABI)"
rm -rf "$STAGE" "$WORK"
mkdir -p "$STAGE"/{runtime,app,backend,frontend} "$WORK"

# ---- 1. frontend ------------------------------------------------------------
say "Building the frontend"
cd "$ROOT/frontend"
[ -d node_modules ] || npm ci --no-audit --no-fund
if [ "${SKIP_FRONTEND_BUILD:-}" != 1 ]; then
  # Rewrites are resolved at build time: the web server proxies /api to the
  # API on the same PC.
  BACKEND_URL="http://127.0.0.1:4000" npx next build
fi
cp -a .next/standalone/. "$STAGE/frontend/"
mkdir -p "$STAGE/frontend/.next"
cp -a .next/static "$STAGE/frontend/.next/static"
cp -a public "$STAGE/frontend/public"
# Next's image optimiser loads sharp, a native module: swap in its Windows build.
if [ -d "$STAGE/frontend/node_modules/@img" ]; then
  SHARP_VER="$(node -p "require('$ROOT/frontend/node_modules/sharp/package.json').optionalDependencies['@img/sharp-win32-x64']")"
  rm -rf "$STAGE"/frontend/node_modules/@img/sharp-linux* "$STAGE"/frontend/node_modules/@img/sharp-libvips-linux*
  (cd "$WORK" && npm pack --silent "@img/sharp-win32-x64@$SHARP_VER" >/dev/null)
  mkdir -p "$STAGE/frontend/node_modules/@img/sharp-win32-x64"
  tar -xzf "$WORK"/img-sharp-win32-x64-*.tgz -C "$STAGE/frontend/node_modules/@img/sharp-win32-x64" --strip-components=1
fi

# ---- 2. backend -------------------------------------------------------------
say "Installing backend production dependencies for win32-x64"
cp -a "$ROOT/backend/package.json" "$ROOT/backend/package-lock.json" "$ROOT/backend/prisma.config.js" "$STAGE/backend/"
cp -a "$ROOT/backend/src" "$ROOT/backend/prisma" "$STAGE/backend/"
cd "$STAGE/backend"
# --ignore-scripts: nothing is compiled here; the Windows binaries are added below.
npm ci --omit=dev --ignore-scripts --no-audit --no-fund --os=win32 --cpu=x64
# Drop the Prisma CLI and Prisma Studio (pulled in as a peer of @prisma/client):
# only Docker's `prisma migrate deploy` uses them; the desktop app migrates
# with src/lib/migrate.js. About 230 MB smaller.
node "$HERE/prune.js" "$STAGE/backend"

say "Generating the Prisma client"
# The client is JavaScript + WebAssembly (no platform engine). Generating it
# needs no schema-engine binary either, hence the stub.
(cd "$ROOT/backend" && [ -d node_modules ] || npm ci --no-audit --no-fund --ignore-scripts)
(cd "$ROOT/backend" && PRISMA_SCHEMA_ENGINE_BINARY="$(type -P true)" PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING=1 npx prisma generate)
rm -rf "$STAGE/backend/node_modules/.prisma"
cp -a "$ROOT/backend/node_modules/.prisma" "$STAGE/backend/node_modules/.prisma"

say "Adding Windows builds of native modules"
BSQL_VER="$(node -p "require('./node_modules/better-sqlite3/package.json').version")"
curl -fsSL "https://github.com/WiseLibs/better-sqlite3/releases/download/v$BSQL_VER/better-sqlite3-v$BSQL_VER-node-v$NODE_ABI-win32-x64.tar.gz" \
  | tar -xz -C node_modules/better-sqlite3
test -f node_modules/better-sqlite3/build/Release/better_sqlite3.node
# usb ships prebuilt binaries for every platform inside its npm package.
test -d node_modules/usb/prebuilds/win32-x64
# Nothing else native may sneak in unnoticed.
UNKNOWN="$(find node_modules -name binding.gyp -not -path '*/better-sqlite3/*' -not -path '*/usb/*' | grep -v '/node-addon-api/' || true)"
if [ -n "$UNKNOWN" ]; then echo "unexpected native modules:"; echo "$UNKNOWN"; exit 1; fi

# ---- 3. runtime + launcher scripts -------------------------------------------
say "Bundling node.exe $NODE_WIN_VERSION"
(cd "$WORK" && npm pack --silent "node-win-x64@$NODE_WIN_VERSION" >/dev/null)
tar -xzf "$WORK"/node-win-x64-*.tgz -C "$WORK"
cp "$WORK/package/bin/node.exe" "$STAGE/runtime/node.exe"
cp -a "$HERE/app/." "$STAGE/app/"
cp "$HERE/assets/logo.png" "$STAGE/app/logo.png"
cp "$ROOT/LICENSE" "$STAGE/LICENSE.txt"

# ---- 4. icon, launcher, installer -------------------------------------------
say "Compiling the launcher and installer"
convert "$HERE/assets/app-icon.png" -background none -alpha on \
  \( -clone 0 -resize 16x16 \) \( -clone 0 -resize 24x24 \) \( -clone 0 -resize 32x32 \) \
  \( -clone 0 -resize 48x48 \) \( -clone 0 -resize 64x64 \) \( -clone 0 -resize 128x128 \) \
  \( -clone 0 -resize 256x256 \) -delete 0 "$WORK/app.ico"
makensis -V2 -DVERSION="$VERSION" -DICON="$WORK/app.ico" -DOUTFILE="$STAGE/Storely POS.exe" "$HERE/launcher.nsi"
SETUP="$OUT/Storely-POS-Setup-$VERSION-x64.exe"
makensis -V2 -DVERSION="$VERSION" -DICON="$WORK/app.ico" -DSTAGE="$STAGE" -DLICENSE="$ROOT/LICENSE" -DOUTFILE="$SETUP" "$HERE/installer.nsi"

( cd "$OUT" && sha256sum "$(basename "$SETUP")" > "$(basename "$SETUP").sha256" )
say "Done: $SETUP ($(du -h "$SETUP" | cut -f1))"
