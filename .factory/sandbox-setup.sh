#!/usr/bin/env bash
set -euo pipefail

NODE_VERSION=22.19.0
PNPM_VERSION=11.22.0
NODE_DIR="$HOME/node"

if [ ! -x "$NODE_DIR/bin/node" ] || [ "$("$NODE_DIR/bin/node" --version)" != "v$NODE_VERSION" ]; then
  rm -rf "$NODE_DIR"
  mkdir -p "$NODE_DIR"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.gz" \
    | tar -xz -C "$NODE_DIR" --strip-components=1
fi
export PATH="$NODE_DIR/bin:$PATH"

if [ ! -x "$NODE_DIR/bin/pnpm" ] || [ "$("$NODE_DIR/bin/pnpm" --version)" != "$PNPM_VERSION" ]; then
  npm install -g --prefix "$NODE_DIR" --cache "$HOME/.npm" "pnpm@$PNPM_VERSION"
fi

# The repository's .git may point at a host path the sandbox does not mount, so run git
# from $HOME, outside the repository. The suite makes real commits without an identity.
(
  cd "$HOME"
  git config --global user.name >/dev/null 2>&1 || git config --global user.name flowline-ci
  git config --global user.email >/dev/null 2>&1 || git config --global user.email flowline-ci@example.com
)

pnpm install --frozen-lockfile --store-dir "$HOME/.pnpm-store"

# test/project-root.test.ts clones the repository itself (file://$PWD). When the checkout's
# .git points at a host path the sandbox does not mount, snapshot the working tree into a
# git dir under $HOME and point that clone URL at it. Nothing is written inside the repository.
REPO="$PWD"
if ! git -C "$REPO" rev-parse --git-dir >/dev/null 2>&1; then
  SNAP="$HOME/repo-snapshot.git"
  rm -rf "$SNAP"
  git init -q --bare -b main "$SNAP"
  git --git-dir="$SNAP" --work-tree="$REPO" add -A
  git --git-dir="$SNAP" --work-tree="$REPO" -c user.name=flowline-ci -c user.email=flowline-ci@example.com \
    commit -q -m "working tree snapshot"
  (
    cd "$HOME"
    git config --global --unset-all "url.file://$SNAP.insteadOf" >/dev/null 2>&1 || true
    git config --global --add "url.file://$SNAP.insteadOf" "file://$REPO"
  )
fi
