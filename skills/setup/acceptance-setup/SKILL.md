---
name: acceptance-setup
description: Write a Flowline project's offline acceptance plumbing - a staging script that downloads the toolchain and packages into the assets directory, and a starter adapter that builds and smoke-tests a pushed commit with no network. Use when setting up acceptance for a project, or when acceptance fails because assets are missing or stale. `flowline setup acceptance` runs this and tries the result in real sandboxes.
---

# Acceptance setup

After review, Flowline judges the pushed commit with `.factory/acceptance/run.sh`, taken from the base branch, in a fresh sandbox with **no network at all** and without running `commands.setup`. Everything it needs must already be in the assets directory, which is staged beforehand by `.factory/acceptance/stage.sh`. Read the sandbox setup (`.factory/sandbox-setup.sh` and `commands` in `.factory/config.json`) first: acceptance needs the same toolchain, obtained differently.

Both scripts run in the same kind of sandbox: Linux x86_64, user `agent` (home `/home/agent`), bash, curl, tar, gzip, git, python3, GNU coreutils, a Docker engine and Node 24 with npm (Flowline needs Node), but no other package manager and no `xz`. You work in a sandbox of the bare kit with bash and only the project's current allowlist; Flowline runs the scripts you write in their own sandboxes and tells you what failed.

## 1. `.factory/acceptance/stage.sh`

Runs with network (the hosts you list in the proposal, on top of the sandbox allowlist) and the repository as the working directory, with `$ASSETS` an empty or previously staged directory it may write. It must:

- download into `$ASSETS` the runtimes and package managers the project needs, as Linux x86_64 `.tar.gz` builds, at the versions the sandbox setup pins (pnpm 10 and later ship no `bin/pnpm.cjs`: install the npm package with `npm install --prefix` and run `node_modules/.bin/pnpm`);
- fill offline package stores from the lockfiles into `$ASSETS`, without running project code: for example `pnpm fetch --store-dir "$ASSETS/pnpm-store" --cache-dir "$ASSETS/pnpm-cache"` for each pnpm workspace (pnpm 10 and later also need the metadata cache offline: without `--cache-dir` an offline install fails with `ERR_PNPM_NO_OFFLINE_META`), `npm ci --ignore-scripts --cache "$ASSETS/npm-cache"`, `uv sync --locked` with `UV_CACHE_DIR="$ASSETS/uv-cache"` and `UV_PYTHON_INSTALL_DIR="$ASSETS/python"`, `go mod download` with `GOMODCACHE="$ASSETS/gomod"`;
- if the project has a web UI, pull a browser image (for example `mcr.microsoft.com/playwright:v<version>-noble`, matching any Playwright version in the lockfile) and `docker save` it into `$ASSETS`, so checks can drive a real browser offline;
- finish by writing `$ASSETS/lockfiles.sha256` with `sha256sum` of every lockfile it staged from (paths relative to the repository root);
- be safe to run again: skip what is already there and current;
- write nothing inside the repository.

## 2. `.factory/acceptance/run.sh`

Runs offline in its own directory (`$INPUTS`, read-only). It gets `$PROJECT_ARCHIVE` (a tar of the exact commit), `$COMMIT`, `$REF`, `$ASSETS` and `$CHECKS` (all read-only). `$CHECKS` holds one directory per acceptance check to run, each with an executable `run` (a work item's own check, written by Flowline's tester from its acceptance criteria, or a merged one from `.factory/acceptance/checks/` run again as a regression check; ignore any other file beside `run`, such as `covers`); it is empty when there are none. It must:

1. `set -euo pipefail`; work in `work=$(mktemp -d "$HOME/acceptance-XXXXXX")`; unpack the project and the toolchain there; copy any package store it must write to out of `$ASSETS` first.
2. Compare the project's lockfiles with `$ASSETS/lockfiles.sha256` (`cd` into the project and `sha256sum -c`). On a mismatch, print `Assets are stale: run flowline assets` to stderr and **exit 2**.
3. Install offline (`pnpm install --offline --frozen-lockfile` with the same `--store-dir` and `--cache-dir` copies, `npm ci --offline`, `uv sync --offline --locked`, `GOFLAGS=-mod=mod GOPROXY=off`). An install failure is a staging problem: exit 2, not a verdict.
4. Build, then smoke-test what users get: start the server or serve the built site on localhost and fetch a page or health endpoint; for a library or CLI, run it once on a real input. With a browser image staged, `docker load` it and open the main page in it with `docker run --network none --user "$(id -u):$(id -g)"`, so it leaves no root-owned files in the work directory that the cleanup cannot remove.
5. Keep the app running and, in a clearly marked section, `# --- Checks for this project's work items ---`, run each check: for every `"$CHECKS"/*/run`, run it (from its own directory, output to stderr and kept for the detail) with `APP_URL` set to the running app's URL and `PROJECT_DIR` to the unpacked, built project, plus the toolchain on `PATH` (and the browser image loaded, for a web UI). Record each one by its directory name: exit 0 is `pass`, 1 is `fail`, anything else is `error`. The verdict passes only when the smoke test and every check pass; put each failing check's name and the end of its output in the detail.
6. Print exactly one JSON object on stdout, and logs only to stderr: `{"commit": "$COMMIT", "pass": true|false, "detail": "what was checked or what failed", "checks": {"<name>": "pass"|"fail"|"error"}}`, with `checks` naming every check it ran (`{}` when `$CHECKS` is empty). Use python3 or the staged runtime to print it so the detail is escaped. **Exit 0** for any verdict, pass or fail; nonzero only when the adapter itself could not run.

Do not re-run the unit test suite here; the gates already did. Acceptance is the outside view: does the commit build and run offline, and does it do what was asked.

## 3. `.factory/acceptance-proposal.json`

```json
{
  "allowlist": ["nodejs.org", "registry.npmjs.org", "mcr.microsoft.com"],
  "notes": "What you staged, what the smoke test checks, and what the human must decide."
}
```

`allowlist` holds the bare hostnames `stage.sh` downloads from, including redirect targets. Container registries redirect blob downloads to regional hosts (for example `westeurope.data.mcr.microsoft.com` for a pull from `mcr.microsoft.com`), which must be listed by exact name, as the blocked-host list names them. No schemes, paths or wildcards. Write only these three files.

## 4. When a try fails

You get the failing step: staging (with the hosts the sandbox blocked) or the offline run (with its output). The offline run must pass on the base branch; a failing verdict there means the adapter is wrong, not the project. Fix the scripts and write them again.
