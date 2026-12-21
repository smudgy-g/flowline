---
title: "Docker Sandboxes: test notes"
sidebar:
  order: 1
---

What we found running Docker Sandboxes (`sbx`) for Flowline: where it runs, what offline acceptance needs, and what worked for coding agents inside a sandbox. Each finding is one sample on one machine, not a benchmark.

## Support

Docker's [installation requirements](https://docs.docker.com/ai/sandboxes/install/) list Ubuntu 24.04 or later for Linux, Apple-silicon macOS and Windows 11. Three hosts were used:

- **A disposable Ubuntu 24.04.5 guest** (QEMU with KVM, 4 vCPUs, 4 GiB RAM), sbx 0.54.1. The first `apt-get install docker-sbx` failed with 404s on Ubuntu dependencies; `apt-get -o Acquire::ForceIPv4=true -o Acquire::Retries=2 -o APT::Update::Error-Mode=any update` and a second install worked. A fresh worker needs `sbx policy init deny-all` before the first `create`. Without a keychain, login warns that secrets are stored with file permissions only.
- **The development laptop, running Omarchy.** Docker does not support this OS. `sbx` (0.54.1, then 0.55.0) runs on it and Flowline uses it there day to day, but nothing seen on it is evidence about a supported host.
- **An Apple-silicon Mac** (macOS 26.6.2, 8 cores, 16 GB RAM), sbx 0.57.0 from Docker's Homebrew tap, Node 22.19.0 ([below](#behaviour-checked-on-macos)).

## Behaviour checked on Ubuntu

- **Headless:** after login, fresh non-interactive SSH sessions could run `sbx --no-input list`, `create` and `exec`. Boot persistence was not tested.
- **Exec:** `sbx exec` passes stdout, stderr and the exit code through unchanged. `timeout -k` run inside `sbx exec` kills an ordinary process group, including a child that ignores TERM (exit 137); detached sessions and services started through Docker were not tested.
- **Mount:** the sandbox sees the workspace at the host's absolute path; files the agent (UID 1000) creates appear as the host user's.
- **Services:** nested Docker and Compose work: a Node HTTP fixture and a Playwright/Chromium container in the same sandbox ran a browser check against it.

Timings, single samples on the two Linux hosts: a `create` that pulls its kit took 18 s to 1 min 45 s, a warm `create` 2–6 s, and `sbx exec` on a running sandbox 0.2–1.1 s.

## Behaviour checked on macOS

Tested 2026-12-20 on the Mac, with Flowline's own code on a throwaway project with a local bare `origin`. Flowline needed no change for macOS.

- **The daemon** was already running after the install and `sbx login`; nothing had to start it.
- **A sandbox** (shell kit `docker.io/sbx/shell:1.0.3`) is Linux on arm64. The first `create` took 37.8 s, a later one 3.3 s, and an `exec` that restarted a stopped sandbox 1.4 s. Exit codes came through, a file written by the agent (UID 1000) belonged to the Mac user (UID 501), and a write to a read-only mount was refused.
- **Network:** an allowlisted host answered 200 and any other got 403, listed by `sbx policy log`. In a sandbox created with `--deny-network '**'` both got 403.
- **A whole fast-lane item,** a formatting change with no dependencies, on Claude models through Pi with an Anthropic subscription: template build, plan, coder, checks in a fresh sandbox, review, offline acceptance on the pushed commit and delivery with the local tracker, with no errors, retries or blocked hosts. Both approvals were given on the board.
- **A project secret from the keychain:** `flowline secret set` stored a dummy value with `security`. The sandbox's environment held only the placeholder, and the value was not in its environment or in files under its home, `/tmp`, `/etc` or `/run`. `https://postman-echo.com/basic-auth` answered 200 to the placeholder and 401 to a wrong login. `flowline secret rm` removed the keychain entry.
- **Claude Code:** `pnpm run test:live` passed in 46 s ([what it covers](#claude-code-from-a-project-template)). sbx needed its own `/login`.
- **Not tried:** the standard lane, a stack, `full` acceptance, GitHub delivery, the `flowline setup` agent steps, and a project whose setup installs a toolchain or dependencies.

## Offline acceptance

**Removing allow rules is not the same as starting offline.** Removing a sandbox's network rules blocks new requests (HTTP 200 became 403), but a keep-alive connection opened before the removal kept working. So acceptance runs in a separate sandbox created with no network (`--deny-network '**'`), never in the build sandbox with its rules removed.

What worked: a staging sandbox with only registry access pulled the browser and Node images and wrote them with `docker save` (957 MiB); a new sandbox created with `--deny-network '**'` and the archive mounted read-only loaded it (`docker load`, about 30 s) and ran Compose and Chromium against the local page. From inside, the registry failed to resolve in Chromium, `curl` got 403 and an uncached `docker pull` got 403. Staging is a trusted kit-preparation step, not something the code under test produces.

**Sizing:** on the 4 GiB Ubuntu worker, available memory fell from about 3.3 GiB to 1 GiB with Compose and Chromium running. Start with one running sandbox there (`sandbox.maxConcurrent: 1`), and stop an item's build sandbox before its acceptance sandbox starts; a real project may need a bigger worker.

**Isolation:** two sandboxes listening on the same port (127.0.0.1:3300) each reached only their own server, so a sandbox's ports are private to it. Publishing ports to the host was not tested. No network is evidence about egress, not about the integrity of the verdict: keep the trusted test runner apart from the application's files, processes and Docker socket, never give the application a writable report directory, and never run project scripts in the runner's process.

## Coding agents inside a sandbox

Tested on the laptop (sbx 0.55.0, Claude Code 2.1.335 in the `claude` kit), so these hold for that host only. Flowline runs Pi by default and Claude Code when this machine's settings say so, in its sandboxes ([below](#pi-inside-a-sandbox), [how](../reference/internals.md#how-it-works)).

**What worked:**

- **Sign-in with a Claude subscription:** run `sbx run --name <any> claude <dir>`, do `/login` inside Claude Code once and exit. `sbx secret ls` then shows a global `anthropic` secret, `(oauth configured)`, which every later claude-kit sandbox uses. The sandbox's `~/.claude/.credentials.json` holds only fixed placeholders compiled into `sbx`; the real access and refresh tokens stay with the host proxy, which swaps them into inspected `api.anthropic.com` traffic.
- **A headless call:** `sbx --no-input exec <sandbox> -- timeout <n> claude --dangerously-skip-permissions -p "<prompt>" --output-format stream-json --verbose </dev/null` edited the workspace and exited 0. The final `result` event carries the status and timing. Keep an outer `timeout`: with a bad API key Claude Code retries a 401 for minutes.
- **Tool restriction:** `--disallowedTools Bash` and `--tools Read,Write` are honoured next to `--dangerously-skip-permissions`. `--tools` limits built-in tools only; MCP tools stay.
- **The MCP gateway reaches a host loopback server:** `sbx mcp add <name> --url http://127.0.0.1:<port>/mcp --skip-ssrf-check`, then create the sandbox with `--static-mcp <name>`. Inside, the agent sees the host's tools as `mcp__mcp-gateway__<tool>`, next to two of the gateway's own (`code-mode`, `mcp-exec`). A header secret for the server (`sbx secret set mcp:<name>:<key>`) reached the host and never appeared in the sandbox.
- **Only Flowline's MCP server:** a subscription login also loads the account's claude.ai connectors. `--strict-mcp-config --mcp-config <file>`, with the file listing only the gateway (`{"mcpServers":{"mcp-gateway":{"type":"http","url":"http://mcp-gateway.docker.internal/mcp","headers":{"Authorization":"Bearer proxy-managed"}}}}`), drops them and keeps the host tool. `ENABLE_CLAUDEAI_MCP_SERVERS=false` also works but is undocumented, so it is only a second guard. Keep the file outside the target's worktree.

**What did not work, or misleads:**

- **An API key or token through the proxy:** _Re-checked 2026-12-19 (sbx 0.55.0, the `claude` kit of that day): a made-up key stored for one sandbox with `sbx secret set anthropic --sandbox <name>` was injected as `x-api-key` on every `api.anthropic.com` request (`proxy: injected header` in sbx's daemon log at debug, `sbx daemon log-level set all debug`), and Anthropic answered 401, so what follows no longer holds; a real key was not tried._ Earlier: a stored `anthropic` API key never reached Anthropic from a claude-kit sandbox (the kit's own `api.anthropic.com` rule bypasses inspection, so the sentinel `proxy-managed` is sent as is). A `claude setup-token` token stored as a custom secret failed too: whenever a claude-kit sandbox's Anthropic traffic is inspected, the proxy strips `Authorization` and `x-api-key`. A shell-kit sandbox leaves those headers alone; a real token there was not tried.
- **`SBX_CRED_*_MODE` says nothing about whether a login works:** it was `none` with a working subscription. Check with `claude auth status` or a first cheap call.
- **`GH_TOKEN` is always set** in local sandboxes, to a fixed placeholder compiled into `sbx`. It does not mean GitHub access works.
- **Codex and OpenCode** start headless (`codex exec`, which needs a git repository or `--skip-git-repo-check`; `opencode run`), but no model call succeeded: no OpenAI key was stored, and the Anthropic key failed as above.

**Other findings:**

- Custom secrets (`sbx secret set-custom --host <host> --env <VAR> --value-stdin`) are substituted in any request header, `Bearer ` prefix included, but not in the query string or body. The variable is set only when the secret is scoped to the sandbox's name before `sbx create`, and `sbx rm` deletes custom secrets scoped to that sandbox.
- **A `--command` secret's environment variable reaches the sandbox, and is swapped on the named header** (sbx 0.55.0, 2026-12-08, shell kit, a sandbox created after the secret was set). `--sandbox fl-probe --host postman-echo.com --env PROBE_KEY --header Authorization --placeholder 'flprobe-{rand}' --command '/usr/bin/cat <file>' --refresh 15m`, then `sbx create shell <dir> --name fl-probe` and `sbx policy allow network --sandbox fl-probe postman-echo.com`. Inside, `$PROBE_KEY` held the placeholder, `curl -H "Authorization: Basic $PROBE_KEY" https://postman-echo.com/basic-auth` answered 200 (the file held `cG9zdG1hbjpwYXNzd29yZA==`) and a wrong literal answered 400. So a command source behaves like `--value-stdin` for the environment variable, and the swap works inside a longer header value. `sbx rm` removed the sandbox and its secret.
- **`--env`, `--command` and `--header` combine** (sbx 0.55.0, 2026-12-08, tested with a fake command secret on a sandbox that was never created, then removed). `sbx secret set-custom --sandbox <name> --host <host> --env <VAR> --header <header> --placeholder '<prefix>-{rand}' --command <cmd> --refresh 15m` stored one secret, `secret ls --json` showing `kind: command`, the named header and the env var. Locally `--header` is accepted (an older finding said it was refused); without it the headers come from `secret.custom.defaultHeaders` (`Authorization`, `X-Api-Key`, `Api-Key`, `X-Auth-Token`, `Private-Token`, `X-Goog-Api-Key`, `DD-API-KEY`). `--ref` takes a 1Password `op://` reference or an AWS Secrets Manager ARN as the source. Whether the env var reaches a sandbox created afterwards with a command source was not tried; the `--value-stdin` case above was.
- After upgrading `sbx`, a non-interactive caller must run `sbx daemon restart` itself (it stops every running sandbox); otherwise each command fails asking to restart.
- A workspace under `/tmp/claude-1000/` makes Claude Code refuse its temp directory; `-e CLAUDE_CODE_TMPDIR=/home/agent/tmp` avoids it. Flowline's worktrees under `~/.local/state` don't hit it.

### Claude Code from a project template

The harness spike (2026-12-18, the [roadmap](../community/roadmap.md#bring-your-own-agent-harness)'s build step 3), on the laptop: sbx 0.55.0, the `claude` kit (`docker.io/sbx/claude:latest`, Claude Code 2.1.352), a Claude Pro subscription signed in as above, and a throwaway project (one module, a lint script that refuses semicolons, no secrets) under `~/.local/state`. The Flowline checkout, built, was mounted read-only at its own path, as the install is.

- **The template:** `sbx create --skills off --static-mcp none claude <project> <flowline>:ro`, Node installed into the sandbox home, `sbx stop`, then `sbx --no-input template save` (18 s). `sbx create --pull never -t <template> claude …` started from it in 7 s, with Node there and `claude auth status` showing the subscription.
- **The subscription login survives the template:** a first call (`claude -p … --model haiku`) answered in 4.5 s. The sandbox's `~/.claude/.credentials.json` still held only the `proxy-managed` placeholders, as in the stock kit, so no per-harness credential integration was needed.
- **The image is not the `shell` kit:** no Node (Claude Code is a native binary, while `submit` and `role-tools.mjs` need Node) and no `xz`; `curl`, `tar`, `gzip`, `git`, GNU `timeout`, `python3` and passwordless `sudo` are there. Node's `.tar.gz` from nodejs.org, unpacked into `~/.local` and linked into `~/.local/bin` (already on the kit's `PATH`), worked; the `.tar.xz` did not. The project's setup script has to do this on that base.
- **The coder:** `roleInstruction` from `scripts/role-tools.mjs`, run with `node` in the sandbox, built the prompt and piped it to `claude -p` on stdin (`--tools Read,Grep,Glob,Edit,Write,Bash --strict-mcp-config --dangerously-skip-permissions`, Sonnet). The prompt ended with one line naming `node <install>/scripts/role-tools.mjs check <worktree>`. Claude Code made the change, ran the command, got the lint failure, fixed it and ran it again to `Project checks passed`: 4 turns, 8 s, $0.06 against the subscription. The `FACTORY_*` variables `pi()` sets were enough for `check`.
- **A reviewer submits:** with `--tools Read,Grep,Glob,Bash`, `FLOWLINE_SUBMISSION` set and `submitPrompt`'s instruction at the end of the prompt, it piped `{"findings":[],"proposedPrs":[]}` to `node <install>/dist/submit.js review` and changed no file. Bash can still write, so `guarded()` stays the guarantee, as for Pi.
- **No reply hook is needed:** with `--output-format text` (the default), stdout is the final answer only and the exit status is 0 on success. `--output-format stream-json --verbose` also gives every tool call and a final `result` event with `is_error`, turns, timing and cost, for when history should say more.
- **The kit opens its own hosts:** a sandbox-scoped `kit` policy allows `api.anthropic.com`, `platform.claude.com`, `downloads.claude.ai`, `claude.com`, `mcp-proxy.anthropic.com`, `bridge.claudeusercontent.com`, `deb.debian.org` and `dhi.io`, beside the global deny-all that Flowline's `create` checks for. An item sandbox on this kit can reach those whatever the project's allowlist says.
- A sandbox that sat idle was stopped, and the next `sbx exec` started it again, printing `✓ sandbox … — started` on stderr only.
- **Not tried:** a run longer than the token's refresh, a fallback model, the tester's and setup's write scopes under Claude Code, and the same on Codex or opencode.

`pnpm run test:live` is Flowline's conformance test for every harness (`test/live/harness.test.ts`, outside `pnpm run check` and CI), and the credentials check to run by hand when a harness pin moves ([the rule](../community/contributing.md#bumping-a-harness-pin)). It builds `dist`, then, for `pi` and `claude-code` in turn, drives a throwaway project under `~/.local/state/flowline-live/<run>` (a lint that refuses semicolons, a local bare repository as `origin`) through Flowline's own functions rather than a hand-written command: the logins check, the template build (on the claude kit with Flowline's Node mixin for Claude Code), the item sandbox from `prepareSandbox` and the kit's host check; the coder through `pi()` and `guarded()`, which must end with the check passing; a reviewer that hands in a valid review through `submit`; the tester writing its check; and the setup role writing only its own files. It prints per call whether the agent submitted first time or on the retry, a first data point and not a threshold, and removes its sandboxes, template, image and project whatever happens. A harness with no login on the machine is skipped with a line saying so; `FLOWLINE_LIVE_HARNESS=pi` (or `claude-code`) runs one, and `FLOWLINE_LIVE_MODEL` (a `provider/model` id, `anthropic/claude-sonnet-5-5` by default) chooses the model for every role. It needs real logins (Pi's, or sbx's `anthropic` login from `flowline login`) and spends a few cents of a subscription and a couple of minutes per harness.

### Pi inside a sandbox

Tested 2026-12-07 on the laptop (sbx 0.55.0, shell kit `docker.io/sbx/shell:1.0.3`, which has Node 24; Pi 1.8.0 installed in the sandbox with `npm install -g --prefix $HOME/.npm-global`). Pi ran headless (`pi -p --no-session --model <provider/id>`), answered a one-line prompt, ran `node --version` through its bash tool and wrote files into the mounted workspace (on the host they belong to the host user). No real credential was in the sandbox; a search of its files and environment found none.

- **Subscriptions (Anthropic, OpenAI Codex OAuth):** before `sbx create`, one sandbox-scoped command secret per provider: `sbx secret set-custom --sandbox <name> --host api.anthropic.com|chatgpt.com --placeholder <p> --command "/usr/bin/pi auth print-bearer-token --provider <provider> --min-expiry 30m" --refresh 15m`. sbx runs the command on the host, where Pi refreshes an expired login, and swaps the token into the request's auth header. Inside, `~/.pi/agent/auth.json` holds only placeholders, with `refresh: "none"` and an expiry far in the future so Pi never tries to refresh. A run longer than the 15-minute refresh was not tried.
- **Placeholders must look like the real token:** Pi reads the login type from the token's shape. An Anthropic placeholder without `sk-ant-oat` is sent as an API key (401 invalid x-api-key); a Codex placeholder must be a JWT whose payload has `https://api.openai.com/auth.chatgpt_account_id` (otherwise "Failed to extract accountId from token"). `sk-ant-oat01-<random>` and an unsigned JWT carrying the account id worked.
- **API key (OpenRouter):** before create, `sbx secret set-custom --sandbox <name> --host openrouter.ai --env OPENROUTER_API_KEY --value-stdin`. The sandbox's environment had only the placeholder, and Pi needed no login. Pi asks for each model's full maximum output as `max_tokens`, so a key with a spending limit is refused up front (402) on a model with a very large maximum; a model with a smaller one worked.
- `sbx rm` removed the sandbox-scoped secrets and network rules.
- **Checking a swap against an echo server misleads:** the proxy masks the real value back to the placeholder in the response, so an echo shows the placeholder either way. A login check shows the swap instead: `https://postman-echo.com/basic-auth` answers 200 when `Authorization: Basic <placeholder>` is swapped for `cG9zdG1hbjpwYXNzd29yZA==`, and 400 otherwise (sbx 0.55.0, 2026-12-07, with a fake command secret, through Flowline's own `secretArgs`, `create` and placeholder `auth.json`). The host must be on the sandbox's allowlist (a plain TCP rule is enough); without it the request is refused (403).
- A `--command` containing a double quote was saved but could not be read back (`unexpected end of JSON input`); single quotes worked.
- **Not tried:** Pi reaching a host MCP server through the gateway.

### Flowline's runner inside a sandbox

Tested 2026-12-07 on the laptop (sbx 0.55.0, shell kit `docker.io/sbx/shell:1.0.3`: Node v24.22.2, git 2.47.3; Pi 1.8.0 needs Node 22.19 or newer), on a throwaway project with no credentials, from a template. The Flowline checkout, the item's records and the project's `.git` were mounted read-only (`sbx list` shows them in `workspaces` with a `:ro` suffix). The runner (then `scripts/factory-pi.mjs`, now `scripts/factory.mjs` with Pi's adapter) ran from the mounted install and loaded Pi; the coder role read the changed files with git and stopped at "Pi model/auth unavailable", as no credential was there. Inside, `git status` worked through the worktree's `.git` pointer, `git commit` failed on the read-only index lock, and writing to the install failed. `runCheck` ran the check commands with `commands.env`.

### Sandbox templates

Tested 2026-12-07 on the laptop, on a clone of a pnpm project with no credentials in the sandbox.

- **Cold:** create 5.9 s, setup 17.5 s (it downloads Node and pnpm into the sandbox home, then runs `pnpm install`), Pi's npm install 23.1 s: about 47 s.
- **Saving:** `sbx template save` took about 65 s, and prompts when stdin is not a terminal; with `--no-input` it fails instead. The prompt asks to stop the running sandbox: `sbx stop` first, and `sbx --no-input template save` then saves without asking (sbx 0.55.0, 2026-12-07). Removing the sandbox afterwards keeps the template. No flag or environment variable skips the prompt, and `script -qc` is not needed.
- **From the template:** create 5.7 s, setup 5.3 s (about 11 s), with Pi already installed. Setup succeeded with no network allowed, from the warm pnpm store. A gates-style reset (`git clean -fdX`, then setup) took 5.1 s.
- **Size:** the template itself was about 880 MB (Node 263 MB, Pi 171 MB, the pnpm store 116 MB); each sandbox created from it about 6.5 MB.
- Local templates need `--pull never`. Name the pinned kit with `-t`, or the shell kit resolves to latest. `sbx template rm` needs `--force` while sandboxes or images reference it. The first `create` from a template leaves an assembled kit image (`sandbox-kit-assembled:<hash>`) with the template's image ID; remove it with the template. A sandbox created from a template that was then removed still stopped, started and ran.

### Gates in a fresh sandbox

Tested 2026-12-07 on the laptop (sbx 0.55.0, shell kit `docker.io/sbx/shell:1.0.3`) with Flowline's `runGates` on a throwaway project, no credentials. The first run built the template, then cleaned a planted ignored file, kept `AGENTS.md`, ran setup, autofix, check and gates in `fx-<item>-gates` (`git status` worked there through the read-only `.git`) and removed it: 29 s. A second run reused the template, failed at check and still removed the sandbox: 13 s. A 63-character sandbox name (`fx-` + 54 + `-gates`) was accepted.

### The tester in its own sandbox

Tested 2026-12-07 on the laptop (sbx 0.55.0, shell kit `docker.io/sbx/shell:1.0.3`) with Flowline's `writeCheck` on a throwaway project, with a fake provider login (no credential, no model call). The first run built the template, created `fx-<item>-tester` from it on a `tester-<time>` checkout with Flowline's install and the project's `.git` read-only and no item records, set one sandbox-scoped command secret for the tester's provider and wrote Pi's placeholder `auth.json`. Inside, `git status` worked and `git commit` failed on the read-only index lock. The runner, with `FACTORY_SANDBOXED=1`, stopped at "Pi model/auth unavailable"; the sandbox, its secret and the checkout were removed: 38 s. sbx refuses a sandbox name over 63 characters (`sandbox name cannot exceed 63 characters`), and secrets set before a refused `create` stay until removed with `sbx secret rm --sandbox <name> --placeholder <p> -f`.

### The stack's reviewers and the setup agent

Tested 2026-12-07 on the laptop (sbx 0.55.0, shell kit `docker.io/sbx/shell:1.0.3`) with Flowline's `withReviewCheckout` and `withSetupCheckout` on a throwaway project, with a fake provider login (no credential, no model call). The setup agent's `fx-setup-<time>` was created from the bare kit (no `-t`), on its `setup-<time>` checkout with Flowline's install and the project's `.git` read-only, one sandbox-scoped command secret for the planner's provider and that provider's host allowed; the runner stopped at "Pi model/auth unavailable" and the sandbox was removed: 13 s. Then the template was built and `fx-<stack>-review` created from it on a `review-<time>` checkout with the same read-only mounts; inside, the worktree was there, `git commit` failed on the read-only index lock, writing to the install failed, `auth.json` held only the placeholder and no environment variable held the fake key. The runner stopped as before; the sandbox and checkout were removed: 23 s with the template build.
