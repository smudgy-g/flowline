#!/usr/bin/env bash
# Stages everything the offline acceptance run needs into $ASSETS: Node and pnpm at the versions
# .factory/sandbox-setup.sh pins, an offline pnpm store and metadata cache filled from pnpm-lock.yaml,
# and a Playwright browser image for opening the board. Writes nothing inside the repository.
set -euo pipefail

: "${ASSETS:?ASSETS must be set}"
NODE_VERSION=22.19.0
PNPM_VERSION=11.22.0
PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1.55.0-noble

REPO="$PWD"
mkdir -p "$ASSETS"
ASSETS="$(cd "$ASSETS" && pwd)"

log() { echo "stage: $*" >&2; }

# Node, as a Linux x86_64 .tar.gz.
NODE_TGZ="$ASSETS/node-v$NODE_VERSION-linux-x64.tar.gz"
if [ ! -s "$NODE_TGZ" ] || ! tar -tzf "$NODE_TGZ" >/dev/null 2>&1; then
  log "downloading node $NODE_VERSION"
  rm -f "$NODE_TGZ.part"
  curl -fsSL -o "$NODE_TGZ.part" "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.gz"
  mv "$NODE_TGZ.part" "$NODE_TGZ"
fi

NODE_DIR="$ASSETS/node"
if [ ! -x "$NODE_DIR/bin/node" ] || [ "$("$NODE_DIR/bin/node" --version)" != "v$NODE_VERSION" ]; then
  rm -rf "$NODE_DIR"
  mkdir -p "$NODE_DIR"
  tar -xzf "$NODE_TGZ" -C "$NODE_DIR" --strip-components=1
fi
export PATH="$NODE_DIR/bin:$PATH"

# pnpm, as an npm package (pnpm 10+ ships no bin/pnpm.cjs).
PNPM_DIR="$ASSETS/pnpm"
PNPM="$PNPM_DIR/node_modules/.bin/pnpm"
if [ ! -x "$PNPM" ] || [ "$("$PNPM" --version 2>/dev/null)" != "$PNPM_VERSION" ]; then
  log "installing pnpm $PNPM_VERSION"
  rm -rf "$PNPM_DIR"
  mkdir -p "$PNPM_DIR"
  npm install --prefix "$PNPM_DIR" --cache "$ASSETS/npm-cache" --no-audit --no-fund "pnpm@$PNPM_VERSION" >&2
fi

# Offline package store and metadata cache, from the lockfile, without running project code.
log "fetching packages from pnpm-lock.yaml"
(
  cd "$REPO"
  "$PNPM" fetch --store-dir "$ASSETS/pnpm-store" --cache-dir "$ASSETS/pnpm-cache" >&2
)

# A real browser, for opening the board offline.
IMAGE_TAR="$ASSETS/browser-image.tar"
if [ ! -s "$IMAGE_TAR" ] || [ "$(cat "$ASSETS/browser-image.name" 2>/dev/null)" != "$PLAYWRIGHT_IMAGE" ]; then
  log "pulling $PLAYWRIGHT_IMAGE"
  docker pull "$PLAYWRIGHT_IMAGE" >&2
  docker save -o "$IMAGE_TAR.part" "$PLAYWRIGHT_IMAGE"
  mv "$IMAGE_TAR.part" "$IMAGE_TAR"
  echo "$PLAYWRIGHT_IMAGE" > "$ASSETS/browser-image.name"
fi

(cd "$REPO" && sha256sum pnpm-lock.yaml) > "$ASSETS/lockfiles.sha256"
log "done"
