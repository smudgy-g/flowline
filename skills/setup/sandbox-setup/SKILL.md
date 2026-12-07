---
name: sandbox-setup
description: Work out how a repository's toolchain and dependencies get installed in a Flowline sandbox, and write the sandbox setup script and the config settings for it. Use when setting up a project for Flowline, or when `commands.setup` or the gates fail in a fresh sandbox. `flowline setup sandbox` runs this and then tries the result in a real sandbox.
---

# Sandbox setup

Every project command (setup, check, gates) runs in a fresh Linux microVM (x86_64 unless told otherwise) with the repository mounted as the working directory. The default `shell` kit runs as user `agent` (home `/home/agent`) and has bash, curl, tar, gzip, git, python3, GNU coreutils and Node 24 with npm (Flowline needs Node), but **no** other package manager and no `xz`. The network is closed except for the hostnames you list. You work in a sandbox of the bare kit with bash, whose network reaches only the project's current allowlist, so a download may be blocked there; Flowline then tries what you write in a fresh sandbox and tells you what failed.

## 1. Find out what the project needs

Read, in this order, whatever exists:

- CI workflows (`.github/workflows/*`, `.gitlab-ci.yml`, `.circleci/`, `Jenkinsfile`, `azure-pipelines.yml`): runtime versions, install commands and the checks that actually gate a merge. This is the best source.
- Version files: `.nvmrc`, `.node-version`, `.tool-versions`, `.python-version`, `mise.toml`, `rust-toolchain.toml`, `go.mod`'s `go` line, the `engines` and `packageManager` fields of `package.json`.
- Lockfiles: `pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lock`, `uv.lock`, `poetry.lock`, `requirements*.txt`, `Pipfile.lock`, `go.sum`, `Cargo.lock`, `Gemfile.lock`. A lockfile decides the package manager.
- Manifests and task runners: `package.json` scripts, `pyproject.toml`, `Makefile`, `justfile`, `Taskfile.yml`.
- Dockerfiles and `docker-compose.yml`: useful for versions and system packages, but they describe the app image, not the sandbox. Do not try to run Docker.
- The README and contributing guide for build and test instructions.

A monorepo has several parts (for example a pnpm client and a uv server): each needs its tools and dependencies.

## 2. Write `.factory/sandbox-setup.sh`

One bash script, `set -euo pipefail`, that:

- installs the pinned runtimes and package managers into `$HOME` (for example Node into `$HOME/node`, uv into `$HOME/.local/bin`), skipping any already present so a re-run is quick;
- downloads Linux x86_64 builds; prefer `.tar.gz` over `.tar.xz` (the kit has no `xz`);
- installs dependencies from the lockfiles with locked/frozen installs (`pnpm install --frozen-lockfile`, `npm ci`, `uv sync --locked`, `go mod download`);
- keeps every cache and store **outside the repository** (for example `pnpm install --store-dir "$HOME/.pnpm-store"`, `UV_CACHE_DIR="$HOME/.cache/uv"`): Flowline treats any untracked, unignored file in the repository as part of the change and refuses symlinks;
- does not need root, Docker, a database server or credentials.

Corepack is not shipped with current Node; install a pinned pnpm with `npm install -g --prefix "$HOME/node" pnpm@<version>`. Node 26 needs a library the `shell` kit lacks; use Node 24 unless the project requires otherwise.

## 3. Write `.factory/sandbox-proposal.json`

```json
{
  "setup": [["bash", ".factory/sandbox-setup.sh"]],
  "check": [["pnpm", "run", "lint"]],
  "gates": [["pnpm", "test"]],
  "env": { "CI": "true", "PATH": "/home/agent/node/bin:/home/agent/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" },
  "allowlist": ["nodejs.org", "registry.npmjs.org"],
  "notes": "What you found, what you assumed, and anything the human must decide."
}
```

- Each command is an argv array, never a shell string. Every command is a separate sandbox exec: exporting PATH in the script does not carry over, so `env.PATH` must name every directory the script installs executables into, followed by the system directories. Use absolute paths; `$HOME` is not expanded there.
- `check` is the fast feedback a coder gets (lint, typecheck). `gates` must include the test suite. Take both from what CI runs. Never drop or weaken a check to make it pass; if the project's own tests fail on its base branch, say so in `notes`.
- `allowlist` holds bare hostnames, no scheme, path, port or wildcard: every host the script downloads from, the package registries, and the hosts their downloads redirect to (for example `objects.githubusercontent.com` for GitHub releases, `files.pythonhosted.org` beside `pypi.org`). Nothing else.
- Write only these two files.

## 4. When a try fails

You get the failing command, the end of its output and the hosts the sandbox blocked. Fix the script or the proposal and write both files again. A blocked host the install needs goes in `allowlist`; a `command not found` usually means a missing `env.PATH` entry; `Unsafe task path` or "left files in the repository" means a cache inside the repository.
