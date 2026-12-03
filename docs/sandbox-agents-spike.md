# Coding agents inside a sandbox (spike for spec-agent-knowledge §7)

**Run on an unsupported host.** This spike ran on the developer laptop: Omarchy 4.5.0, kernel `7.2.15-1-omarchy`, x86_64. Docker's installation requirements list Ubuntu 24.04 or later for Linux, so nothing here is evidence about a supported worker (compare [sandboxes.md](sandboxes.md)). `sbx version v0.54.1` was installed and signed in; `sbx diagnose` reported 15 passed, one warning (`update available: v0.55.0`). Global policy was already `default-deny-all`. All sandboxes were local, named `fx-spike-*`, and mounted throwaway workspaces from a scratch directory. No factory code was changed.

The human ran `sbx secret set anthropic` (global) partway through. No OpenAI or other model key was stored. No key value was read or printed; only whether variables are set, their length, and whether they equal the sentinel.

## Summary

| Question | Result |
| --- | --- |
| 1. Headless agent via `sbx exec` | **Verified for Claude Code** with a subscription stored by `/login` (see the last section): `claude -p` edited the workspace, exit 0. Codex and OpenCode: CLIs and headless flags present, no model call succeeded. |
| 2. Model key via proxy only | **Failed on this host**, on v0.54.1 and again on v0.55.0. Agents get the sentinel `proxy-managed`; the proxy did not swap in the stored Anthropic key. On v0.55.0 the daemon logs the stored credential as empty (see re-run). |
| 3. Custom secret (`set-custom`) | **Verified**, with caveats: local mode rejects `--header`; substitution is in headers only; env var only if scoped before create. |
| 4. MCP gateway to a host loopback URL | **Verified**, by curl and (last section) by Claude Code calling the host's `ping` tool and getting `pong-from-host`. Header secret reached the host and not the sandbox. |
| 5. Tool restriction | **Verified for Claude Code**: `--disallowedTools Bash` and `--tools Read,Write` are accepted next to `--dangerously-skip-permissions` and remove Bash. `--tools` does not remove MCP tools. |
| 6. Timings | Single samples below. |
| 7. `GH_TOKEN` in sandboxes | **Placeholder, not a real token** (v0.55.0 re-run): a fixed 40-character `gho_`-shaped value compiled into `sbx`, the same in every local sandbox. |
| 8. Claude subscription via custom secret | **Failed** (v0.55.0, see the 2026-12-03 section): the placeholder and OAuth mode are in place, but in a claude-kit sandbox the proxy strips `Authorization` and `x-api-key` from inspected `api.anthropic.com` traffic. A shell-kit sandbox passes them; not tested with the real token. |
| 9. Claude subscription via `sbx` `/login` | **Verified** (v0.55.0, 2026-12-03 `/login` section): after `/login` in one sandbox, the global `anthropic` secret is `oauth configured` and a fresh claude-kit sandbox runs `claude -p` headless with it. |
| 10. Credentials file in the sandbox | **Placeholder** (v0.55.0, last section): `accessToken` and `refreshToken` are 26-character `sk-ant-oat`/`sk-ant-ort`-shaped literals compiled into `sbx`, identical in every sandbox. The proxy holds the real credential. |
| 11. Blocking claude.ai connectors | **Verified** (v0.55.0, last section): `--strict-mcp-config --mcp-config <gateway file>` leaves only `mcp-gateway`, and the host `ping` still works. `ENABLE_CLAUDEAI_MCP_SERVERS=false` and `--settings '{"disableClaudeAiConnectors":true}'` also drop the connectors. |

## 1. Creating an agent sandbox and running it headless

`sbx create AGENT [PATH...]` creates without attaching; `sbx run` creates and attaches (`--detach` only prints the ID). Built-in agents: `claude, codex, copilot, cursor, devin, docker-agent, droid, kiro, opencode, shell`. Each now resolves to a kit (`claude — now ships as a kit; resolving docker.io/sbx/claude:latest`). Used:

```console
$ sbx --no-input create --name fx-spike-claude --memory 2g --cpus 2 --skills off --static-mcp fx-spike --no-progress claude "$ws"
  ✓ Created sandbox fx-spike-claude
```

What each kit contains (observed with `sbx exec`; the process runs as `agent`, UID 1000, in the host workspace path):

| Kit | Binary | Kit config |
| --- | --- | --- |
| claude | `/home/agent/.local/bin/claude`, 2.1.335 | `~/.claude/settings.json`: `"permissions": {"defaultMode": "bypassPermissions"}`, `"apiKeyHelper": "echo proxy-managed"`, notification hooks. `~/.claude.json`: MCP server `mcp-gateway`. |
| codex | `/home/agent/.local/bin/codex`, 0.173.0 | `$CODEX_HOME/config.toml`: `approval_policy = "never"`, `sandbox_mode = "danger-full-access"`, `[mcp_servers.mcp-gateway]`. |
| opencode | `/usr/local/bin/opencode`, v2.4.4 | `OPENCODE_CONFIG_CONTENT={"permission":{"*":"allow"}}`; `~/.config/opencode/opencode.json`: remote MCP `mcp-gateway`. |

All three point their MCP client at `http://mcp-gateway.docker.internal/mcp` with header `Authorization: Bearer proxy-managed`.

Headless runs (`sbx --no-input exec <name> …`, stdin `/dev/null`):

- **Claude, sandbox created before any key was stored:** `claude -p "create hello.txt containing hi"` exited 1 immediately with `Temp directory /tmp/claude-1000 is owned by uid 0, expected 1000. Refusing to use it`. This is an artefact of the spike's workspace living under `/tmp/claude-1000/…`: the mount created that parent as root inside the VM. `-e CLAUDE_CODE_TMPDIR=/home/agent/tmp` avoids it; Flowline's default worktrees under `~/.local/state` would not hit it. With that set: `Not logged in · Please run /login`, exit 1, in 1.6 s. That sandbox had `SBX_CRED_ANTHROPIC_MODE=none`.
- **Claude, sandbox created after `sbx secret set anthropic`:** `SBX_CRED_ANTHROPIC_MODE=apikey`. `claude -p` did not exit by itself: `timeout 240` killed it (exit 124) and no `hello.txt` appeared. `--output-format stream-json --verbose` showed `api_retry` events with `"error_status":401,"error":"authentication_failed"`; the debug log showed `API error (attempt 1/11): 401 … "invalid x-api-key"`. A 401 is retried up to 10 times with backoff, so a headless step needs its own timeout.
- **OpenCode:** `opencode run -m anthropic/claude-haiku-4-5 "create hello.txt containing hi"` printed `> build · claude-haiku-4-5` then `Error: invalid x-api-key`.
- **Codex:** `codex exec "…"` refused: `Not inside a trusted directory and --skip-git-repo-check was not specified.` (the scratch workspace was not a git repo; a Flowline worktree is). With `--skip-git-repo-check`: WebSocket attempts, then `401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses`. Expected: no OpenAI key was stored.

Not verified: a successful headless edit by any agent, its exit status, and an agent invoking an MCP tool.

## 2. Model key via the proxy

| Sandbox | `SBX_CRED_*_MODE` | Key variables |
| --- | --- | --- |
| claude, no key | `ANTHROPIC=none` | `ANTHROPIC_API_KEY` unset |
| claude, key | `ANTHROPIC=apikey` | `ANTHROPIC_API_KEY` unset; key comes from `apiKeyHelper` = `echo proxy-managed` |
| opencode, key | `ANTHROPIC=apikey`, others `none` | `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` set, length 13, equal to `proxy-managed` |
| codex | `OPENAI=none` | `OPENAI_API_KEY` length 13, equal to `proxy-managed` |

`MCP_SENTINEL_TOKEN_NAME=proxy-managed` in every kit. A sandbox created before the key was stored stays at `none`; recreating it picked up `apikey`. The real key never appeared in the sandbox.

**Why the call failed.** The claude kit adds its own network policy (`sbx policy inspect <id>`: source `kit`, `allow api.anthropic.com:443 … tcp`, plus seven other hosts; not editable). `sbx policy log` showed `api.anthropic.com:443 forward-bypass`, and inside the sandbox `curl -v https://api.anthropic.com/v1/models` showed the real certificate (`issuer: C=US; O=Google Trust Services; CN=WE1`). So the proxy tunnelled TLS without inspecting it and could not replace the sentinel: Anthropic received `proxy-managed` and answered `invalid x-api-key`. Codex showed the same `forward-bypass` for `api.openai.com:443`.

One attempt to force inspection: `sbx policy allow network --sandbox fx-spike-claude api.anthropic.com --method ANY` (an HTTP rule). The log then showed `forward … l7-required` and the certificate became `O=Docker Sandboxes; CN=Docker Sandboxes Proxy CA`, but `claude -p` now failed with `401 … "x-api-key header is required"`: the proxy removed the sentinel and added nothing. Not tried: v0.55.0, `sbx secret set anthropic --sandbox <name>`, a supported OS. Whether the stored key itself is valid was not checked (that would mean reading it).

Also observed: the first Claude sandbox had `GH_TOKEN` set (length 40) although `sbx secret ls` listed no GitHub secret and other kits reported `SBX_CRED_GITHUB_MODE=none`. Its value was not inspected. The v0.55.0 re-run shows it is a fixed placeholder (see below).

## 3. Custom secret

```console
$ printf '%s' fx-spike-dummy-0000 | sbx secret set-custom --sandbox fx-spike-shell --host httpbin.org --env FX_DUMMY --header Authorization --value-stdin
error: --header is only supported with --cloud: local custom secrets replace the placeholder wherever the sandbox sends it
$ printf '%s' fx-spike-dummy-0000 | sbx secret set-custom --sandbox fx-spike-shell --host httpbin.org --env FX_DUMMY --value-stdin
Saved custom secret sbx-cs-aBZav5D4Dd50kqPI for target httpbin.org env FX_DUMMY (fx-spike-shell)
You may need to update environment variable FX_DUMMY inside sandbox "fx-spike-shell" to "sbx-cs-aBZav5D4Dd50kqPI" (the placeholder value).
```

`httpbin.org` was allowed with `sbx policy allow network --sandbox fx-spike-shell httpbin.org` and was TLS-inspected (`Docker Sandboxes Proxy CA`).

- On the already-running sandbox `FX_DUMMY` was empty, also after `sbx stop` and a new `exec`. With the placeholder typed literally, httpbin echoed `"Authorization": "Bearer fx-spike-dummy-0000"` and `"X-Other": "fx-spike-dummy-0000"`. **`Bearer ` survives**; substitution applies in any header. The same placeholder in the query string and form body came back unchanged.
- Scoping the secret to a name **before** `sbx create` (`--sandbox fx-spike-shell2`, then create): inside, `FX_DUMMY` had length 23 and prefix `sbx-cs-`, and `curl -H "Authorization: Bearer $FX_DUMMY"` reached httpbin as `Bearer fx-spike-dummy-0000`.
- `sbx secret ls` masks values by showing their first six characters (`fx-spi*************`).

## 4. MCP gateway to a host loopback server

Host: a stateless streamable-HTTP server (`@modelcontextprotocol/sdk` 1.32.2, Node 22) on `127.0.0.1:47123/mcp`, one tool `ping` → `pong-from-host`, logging request headers.

```console
$ sbx mcp add fx-spike --url http://127.0.0.1:47123/mcp --skip-ssrf-check --header 'Authorization: Bearer ${token}'
WARN: mcpruntime: remote endpoint probe dialing a private/metadata address; proceeding anyway
Registered MCP server fx-spike (remote)
$ printf '%s' fx-spike-dummy-0000 | sbx secret set mcp:fx-spike:token
Saved secret mcp:fx-spike:token (global)
$ sbx mcp ls
fx-spike   remote http   ready    LOCAL, managed by you   custom headers
```

`sbx secret set mcp:fx-spike:token` also created `mcp:fx-spike:token:endpoint`. Sandboxes were created with `--static-mcp fx-spike` (`sbx mcp load` was not tried). From inside a shell sandbox, curl to `$MCP_GATEWAY_URL` (`http://mcp-gateway.docker.internal/mcp`):

- `initialize` returned `serverInfo` `mcp-gateway-fx-spike-shell` and an `Mcp-Session-Id`.
- `tools/list` returned `['code-mode', 'mcp-exec', 'ping']`: the gateway adds two tools of its own.
- `tools/call ping` returned `{"content":[{"type":"text","text":"pong-from-host"}]}`. **The gateway reaches a host loopback URL.**
- `initialize` without any `Authorization` header also returned 200: the sentinel is not required by the gateway.
- Host log: every gateway request carried `"authorization":"Bearer fx-spike-dummy-0000"` (65 requests across two sandboxes, user agents `Go-http-client/1.1`, `docker-mcp-gateway/1.0.0`, `docker-mcpruntime-gateway-backend/1.0`). Inside the sandbox, `env` and `grep -r fx-spike-dummy /home /etc /tmp` found nothing.

In the Claude sandbox `claude mcp list` reported `mcp-gateway: http://mcp-gateway.docker.internal/mcp (HTTP) - ✔ Connected`. The agent calling `ping` was not tested because no model call succeeded.

## 5. Tool restriction (recorded only)

`claude --help` lists `--tools` (built-in tools to make available), `--allowedTools`, `--disallowedTools`, `--permission-mode`, `--settings`, `--mcp-config`, `--strict-mcp-config`. The kit sets `defaultMode: bypassPermissions`, so an allow list only takes effect if Flowline passes `--tools`/`--disallowedTools` or overrides the mode. Codex runs with `approval_policy = "never"` and `danger-full-access`; OpenCode with `{"permission":{"*":"allow"}}`. Whether these restrictions hold was not tested.

## 6. Timings (one sample each, this laptop)

- `sbx create … claude` with kit pull: 1 min 44.9 s. Same kit, warm: 4.03 s.
- `sbx create … shell` with kit pull: 1 min 0.7 s. Warm: 2.37 s.
- `sbx exec` of a short shell probe on a running sandbox: 1.13 s.
- Codex and OpenCode create times were not captured.

## Cleanup

`sbx rm --force` removed all five sandboxes; both custom secrets were removed by placeholder; `sbx mcp rm fx-spike -f`, `sbx secret rm mcp:fx-spike:token -f` and `sbx secret rm mcp:fx-spike:token:endpoint -f` removed the registration and its secrets; the host server was stopped. Afterwards `sbx list` reported `No sandboxes found`, `sbx mcp ls` `No MCP servers registered`, `sbx secret ls` only the human's `anthropic`, and `sbx policy ls` only `default-deny-all` and `local-policy`. The human's Anthropic secret was kept.

## Re-run on sbx 0.55.0 (2026-12-03)

Same laptop and caveat: Omarchy is not a supported OS for Docker Sandboxes, so none of this is evidence about a supported worker. The human upgraded with mise (`~/.local/share/mise/installs/github-docker-sbx-releases/0.55.0/sbx`). The workspace this time was `~/.local/state/flowline-spike/ws` (a fresh `git init`), not `/tmp`. The global `anthropic` service secret was present (`sbx secret ls`: `(global) service anthropic (stored)`); its value was not read.

### Daemon

`sbx version` reported the v0.55.0 client, but the running daemon was still `Server Version: v0.54.1`, and every command failed with `Docker Sandboxes has been updated and needs to restart … cannot prompt for restart: stdin is not a terminal`. `sbx daemon restart` (which stops all running sandboxes) fixed it. **After an upgrade a non-interactive caller must run `sbx daemon restart` itself.**

### 1. Key via proxy: failed again

```console
$ sbx --no-input create --name fx-spike-claude --skills off --static-mcp none --no-progress claude ~/.local/state/flowline-spike/ws
  ✓ Created sandbox fx-spike-claude
$ sbx --no-input exec -e CLAUDE_CODE_TMPDIR=/home/agent/tmp fx-spike-claude timeout 120 claude -p "create hello.txt containing hi" </dev/null
exit=124   (120.5 s; no hello.txt in the workspace)
```

Inside: `SBX_CRED_ANTHROPIC_MODE=apikey`, `ANTHROPIC_API_KEY` unset (length 0), `apiKeyHelper` = `echo proxy-managed`. A `--output-format stream-json --verbose` run showed only `"error_status":401` / `"error":"authentication_failed"` retries. `sbx policy log fx-spike-claude`: `api.anthropic.com:443 forward-bypass` (15 connections), i.e. TLS not inspected, as on v0.54.1.

Comparison in a `shell` kit sandbox (same workspace): `ANTHROPIC_API_KEY` unset there too, and `api.anthropic.com` is denied by default (`HTTP 403`, policy log `No matching allow rule (default deny)`).

- With `sbx policy allow network --sandbox fx-spike-shell api.anthropic.com` (TCP rule): `forward-bypass`, real certificate (`O=Google Trust Services`), `HTTP 401` with `x-api-key: proxy-managed`. No substitution.
- Adding `--method ANY` (HTTP rule): `forward … l7-required`, certificate `O=Docker Sandboxes; CN=Docker Sandboxes Proxy CA`, `HTTP 401` `"x-api-key header is required"` with or without the sentinel. The daemon log names the cause:

```text
"msg":"proxy: removing sandbox sentinel (empty credential)","vm_id":"fx-spike-shell","service":"anthropic","header":"x-api-key"
```

So on v0.55.0 the proxy does recognise the Anthropic sentinel when it inspects the traffic, but resolves the stored `anthropic` credential to **empty** and strips the header. Two things stay open: why the claude kit's own `api.anthropic.com` rule bypasses inspection (so no substitution can happen at all), and why the stored credential resolves empty (stored empty, stored in a form the proxy cannot resolve, or a defect on this unsupported host). Checking the second would mean inspecting the secret, which this spike does not do; re-storing it with `sbx secret set anthropic` and retrying is the next step for the human. `sbx secret set` on v0.55.0 also accepts `--ref` (1Password, AWS Secrets Manager) and `--command` sources.

**Verdict: failed** (no successful model call on v0.55.0).

### 2. Agent calling a host MCP tool: not tested

Skipped because step 1 failed. The gateway-to-loopback path itself was verified on v0.54.1 (section 4).

### 3. `GH_TOKEN`: a fixed placeholder

| Sandbox | `GH_TOKEN` | `GITHUB_TOKEN` | `SBX_CRED_GITHUB_MODE` | starts with `gh`+letter+`_` |
| --- | --- | --- | --- | --- |
| claude kit | set, length 40 | unset | unset | true |
| shell kit | set, length 40 | unset | unset | true |

`sbx secret ls` listed only `anthropic`; the host shell has no `GH_TOKEN`/`GITHUB_TOKEN`, nor does the `sbx daemon start` process; `sbx settings ls` has no GitHub setting. Inside the VM `GH_TOKEN` is in PID 1's environment. Comparing SHA-256 digests only (no value printed):

- the value is identical in both sandboxes (and a third claude sandbox also had length 40);
- it does **not** equal the host's `gh auth token`;
- it **is** the single `gh?_` + 36-character literal embedded in the `sbx` v0.55.0 binary.

The kit's setup hook explains it: `# Local sandboxes always carry GH_TOKEN and say via the mode var whether a credential backs it; cloud sets GH_TOKEN only when one does and no mode var.` The hook then writes the token into the agent's auth config only when `SBX_CRED_GITHUB_MODE` is not `none`. So `GH_TOKEN` is a format-valid placeholder for the proxy to replace, not a credential; with no `github` secret stored nothing backs it. Flowline must not treat "`GH_TOKEN` is set" as "GitHub access works"; on v0.55.0 local sandboxes `SBX_CRED_GITHUB_MODE` was not set at all, so its absence has to be read as `none`.

**Verdict: verified** (placeholder, not a real token).

### 4. Timings (one sample each)

- `sbx create … claude`, first on v0.55.0 (kit resolved): not captured (timer failed). A second claude create, warm: 6.01 s.
- `sbx create … shell`, warm: 4.20 s.
- `sbx exec … true` on a fresh sandbox: 0.38 s.
- `claude -p` call: killed by `timeout 120` at 120.5 s (401 retries), so no successful-call timing.

### Cleanup

`sbx rm --force` removed `fx-spike-claude`, `fx-spike-claude2` and `fx-spike-shell` (with their sandbox-scoped policy rules); the workspace was deleted. No MCP registration, dummy secret or host server was created in this re-run. Afterwards `sbx list`: `No sandboxes found`; `sbx mcp ls`: `No MCP servers registered`; `sbx secret ls`: only the human's `anthropic`; `sbx policy ls`: `default-deny-all` and `local-policy`.

## Claude subscription via custom secret (2026-12-03)

Same laptop and caveat: Omarchy is not a supported OS for Docker Sandboxes, so none of this is evidence about a supported worker. `sbx version v0.55.0`, daemon running v0.55.0. The workspace was a fresh `git init` in `~/.local/state/flowline-spike/ws`.

**Setup by the human.** The `anthropic` service secret was removed. The human ran `claude setup-token` and stored the long-lived OAuth token as a custom secret scoped to a sandbox name that did not exist yet:

```console
$ sbx secret set-custom --sandbox fx-spike-oauth --host api.anthropic.com --env CLAUDE_CODE_OAUTH_TOKEN --value-stdin
```

`sbx secret ls` showed only this custom secret (placeholder `sbx-cs-c6OdywEZx1yIpUFZ`, default headers). The token value was never read, printed or re-set.

### 1. Create and environment

```console
$ sbx --no-input create --name fx-spike-oauth --skills off --static-mcp none --no-progress claude ~/.local/state/flowline-spike/ws
  ○ claude — now ships as a kit; resolving docker.io/sbx/claude:latest
  ✓ Created sandbox fx-spike-oauth
```

Inside (booleans and lengths only):

| Check | Result |
| --- | --- |
| `CLAUDE_CODE_OAUTH_TOKEN` equals the placeholder | true (length 23) |
| `ANTHROPIC_API_KEY` | unset |
| `apiKeyHelper` in `~/.claude/settings.json` | absent (the kit only adds `echo proxy-managed` when an `anthropic` secret exists) |
| `SBX_CRED_ANTHROPIC_MODE` | `none` |
| `claude auth status` | `"loggedIn": true, "authMethod": "oauth_token"` (it reads the env var; no network check) |

So the placeholder reaches Claude Code exactly as intended, and the kit does not force API-key mode.

### 2. Headless call: failed

```console
$ sbx --no-input exec -e CLAUDE_CODE_TMPDIR=/home/agent/tmp fx-spike-oauth timeout 120 claude -p "create hello.txt containing hi" </dev/null
Not logged in · Please run /login
exit=1   (6.0 s including the auto-stopped sandbox restarting; no hello.txt)
```

`--output-format stream-json --verbose` showed two `api_retry` events with `"error_status":401,"error":"authentication_failed"`, then a synthetic reply. The debug log (`~/.claude/debug/latest`): `Policy limits: fetch failed (auth 401) from api.anthropic.com` and `OAuth 401: keeping the user-supplied CLAUDE_CODE_OAUTH_TOKEN instead of adopting the stored credential`. Unlike the API-key case, a 401 on OAuth ends the run in seconds instead of retrying for minutes.

**Traffic is inspected this time.** The claude kit's own rule is still a TCP allow for `api.anthropic.com:443` (`sbx policy ls --wide`, source `kit`), but `sbx policy log fx-spike-oauth` showed `api.anthropic.com:443 forward` (not `forward-bypass`), and `curl -v` inside saw `O=Docker Sandboxes; CN=Docker Sandboxes Proxy CA`. A custom secret that targets a host makes the proxy inspect that host even under a TCP rule.

**The proxy strips the auth headers.** Direct `curl` to `/v1/messages` from inside `fx-spike-oauth`, with `anthropic-beta: oauth-2025-04-20`:

| Header sent | Anthropic's answer |
| --- | --- |
| `Authorization: Bearer $CLAUDE_CODE_OAUTH_TOKEN` (placeholder) | 401 `x-api-key header is required` |
| `Authorization: Bearer sbx-cs-nonexistent0000` | 401 `x-api-key header is required` |
| `Authorization: Bearer foo` | 401 `x-api-key header is required` |
| `x-api-key: foo` | 401 `x-api-key header is required` |

Anthropic received no auth header at all, whatever was sent. Controls, each a separate sandbox on the same workspace (dummy values only):

| Sandbox | Inspected? | `x-api-key: foo` | `Authorization: Bearer foo` |
| --- | --- | --- | --- |
| shell kit, `--method ANY` rule, no custom secret | yes | `invalid x-api-key` | `Invalid bearer token` |
| shell kit, TCP rule, dummy custom secret on `api.anthropic.com` scoped before create | yes (custom secret forces it) | `invalid x-api-key` | `Invalid bearer token` (also with the dummy placeholder) |
| claude kit, no custom secret, kit rule only | no (`O=Google Trust Services`) | `invalid x-api-key` | `Invalid bearer token` |
| claude kit, no custom secret, `--method ANY` rule | yes | `x-api-key header is required` | `x-api-key header is required` |

So the stripping belongs to the **claude kit**, not to the custom secret: whenever a claude-kit sandbox's `api.anthropic.com` traffic is inspected, the proxy removes `Authorization` and `x-api-key` (with no `anthropic` service secret, `SBX_CRED_ANTHROPIC_MODE=none`). It matches the `removing sandbox sentinel (empty credential)` behaviour seen in the re-run above, though this time the daemon log had no such line. The custom secret's substitution, if it happens, is undone by that step. A shell-kit sandbox leaves the headers alone.

Not tried, and why:

- Forcing inspection with `--method ANY` in `fx-spike-oauth`: traffic was already inspected, and the claudex control shows that rule produces the same stripping.
- `claude --settings '{"apiKeyHelper":null}'`: the kit set no `apiKeyHelper` and Claude Code already chose `oauth_token`; the failure is in the proxy.
- The real token in a shell-kit sandbox: the secret is bound to the name `fx-spike-oauth`, and **`sbx rm` deletes custom secrets scoped to that sandbox** (observed with the dummy secret: removing `fx-spike-shelly` removed its custom secret too). Recreating `fx-spike-oauth` as a shell sandbox would have needed the token stored again, which this spike does not do. The shell kit also has no `claude` binary.
- `sbx secret set anthropic --sandbox <name>` with the OAuth token: would mean re-setting the token. Local `sbx secret set --oauth` is documented as "openai/global only"; Anthropic OAuth is only offered with `--cloud`.

**Verdict: failed.** A Claude subscription token stored as a custom secret does not reach Anthropic from a claude-kit sandbox on v0.55.0: the placeholder is in place and Claude Code picks OAuth mode, but the proxy strips the auth headers. Open, and the next thing to test: a shell-kit (or custom-kit) sandbox with Claude Code installed and the same custom secret scoped before create. Its headers pass through inspection; whether the placeholder is then replaced by the real token was not observed with a real credential.

### 3. Agent calling a host MCP tool: not tested

Skipped because step 2 failed. No MCP registration or host server was started.

### 4. Timings (one sample each)

- `sbx create … claude` for `fx-spike-oauth`: not captured (the timer failed again). Another warm claude create: 5.07 s.
- Failed `claude -p` call, including the auto-stopped sandbox starting: 6.00 s, exit 1.

### Cleanup

`sbx secret rm --placeholder sbx-cs-c6OdywEZx1yIpUFZ --sandbox fx-spike-oauth -f` removed the human's test-scoped custom secret (`Removed 1 custom secret … (fx-spike-oauth)`); the dummy custom secret went with `fx-spike-shelly`. `sbx rm --force` removed `fx-spike-oauth`, `fx-spike-shelly`, `fx-spike-shellx`, `fx-spike-claudex` and `fx-spike-claudey`, with their sandbox-scoped rules; the workspace was deleted. Afterwards `sbx list`: `No sandboxes found`; `sbx mcp ls`: `No MCP servers registered`; `sbx secret ls`: `No secrets found`; `sbx policy ls`: `default-deny-all` and `local-policy`. To use the subscription for real, the human has to store the token again under whatever scope Flowline settles on.

## Claude subscription via sbx /login (2026-12-03)

Same laptop and caveat: Omarchy is not a supported OS for Docker Sandboxes, so none of this is evidence about a supported worker. `sbx version v0.55.0` (mise), daemon running. The workspace was a fresh `git init` in `~/.local/state/flowline-spike/ws`.

**Setup by the human.** Following Docker's Claude Code page, the human ran `sbx run --name fx-login claude ~/tmp/sbx-login`, did `/login` with their Claude subscription inside Claude Code, and exited. `sbx secret ls` then showed one secret: scope `(global)`, type `service`, name `anthropic`, `(oauth configured)`. `fx-login` was left in place (stopped). No token was read, printed or copied in this run.

### 1. Fresh sandbox and environment

```console
$ sbx --no-input create --name fx-spike-sub --skills off --static-mcp none --no-progress claude ~/.local/state/flowline-spike/ws
  ○ claude — now ships as a kit; resolving docker.io/sbx/claude:latest
  ✓ Created sandbox fx-spike-sub
```

Inside (booleans and sentinel names only):

| Check | Result |
| --- | --- |
| `SBX_CRED_ANTHROPIC_MODE` | `none` |
| `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_AUTH_TOKEN` | all unset |
| `apiKeyHelper` in `~/.claude/settings.json` | absent |
| `~/.claude/.credentials.json` | present (286 bytes; not read) |
| `claude auth status` | `"loggedIn": true`, `"authMethod": "claude.ai"` |

So the subscription does not arrive as an environment variable or `apiKeyHelper`; the kit puts a credentials file in place and Claude Code treats the sandbox as logged in to claude.ai. `SBX_CRED_ANTHROPIC_MODE=none` despite the stored OAuth secret, so Flowline cannot use that variable to tell whether a model credential is available. Whether the file holds the real token or a placeholder the proxy swaps was not checked (that would mean reading it).

### 2. Headless call: worked

```console
$ sbx --no-input exec -e CLAUDE_CODE_TMPDIR=/home/agent/tmp fx-spike-sub -- timeout 120 claude --dangerously-skip-permissions -p "create hello.txt containing hi" </dev/null
I created `hello.txt` containing `hi` in `/home/smudgee/.local/state/flowline-spike/ws`.
exit=0
```

`hello.txt` appeared in the host workspace containing `hi` and a newline. `sbx policy log fx-spike-sub`: `api.anthropic.com:443 forward` (30 connections) and `mcp-proxy.anthropic.com:443 forward` (2), i.e. inspected, not `forward-bypass`. Blocked: `http-intake.logs.us5.datadoghq.com:443` (Claude Code telemetry, default deny), which did not affect the run.

**Machine-readable output.** The same call with `--output-format stream-json --verbose` (writing `hello2.txt`, also correct) produced these event types: `system`/`init` (1), `assistant` (3), `rate_limit_event` (2), `user` (1, the tool result), `result`/`success` (1, `is_error: false`, `num_turns: 2`, `duration_ms: 2948`). `init` reported `apiKeySource: none` and `mcp_servers: [mcp-gateway connected]`. A step runner can read the final `result` event for status and timing.

**Verdict: verified.** A Claude subscription stored by `/login` in one sandbox is used by a fresh claude-kit sandbox for headless `claude -p`.

### 3. Tool restriction next to the kit defaults

Prompt: run `echo x` with the Bash tool, or say `BASH_UNAVAILABLE`. Both runs also had `--dangerously-skip-permissions`.

| Flag | Ran | Bash in `init` tools | Result |
| --- | --- | --- | --- |
| `--disallowedTools Bash` | yes, exit 0, 4.2 s | no (38 tools) | `BASH_UNAVAILABLE`, no tool call |
| `--tools Read,Write` | yes, exit 0, 3.4 s | no (4 tools) | `BASH_UNAVAILABLE`, no tool call |

With `--tools Read,Write` the four tools were `Read`, `Write`, `mcp__mcp-gateway__code-mode` and `mcp__mcp-gateway__mcp-exec`: `--tools` limits built-in tools only, so MCP tools stay unless they are restricted separately.

**Verdict: verified** (flags accepted; Bash withheld).

### 4. Agent calling a host MCP tool: worked

The host server from section 4 ran on `127.0.0.1:47124/mcp` (no auth header this time).

```console
$ sbx mcp add fx-spike --url http://127.0.0.1:47124/mcp --skip-ssrf-check
Registered MCP server fx-spike (remote)
$ sbx --no-input create --name fx-spike-mcp --skills off --static-mcp fx-spike --no-progress claude ~/.local/state/flowline-spike/ws
  ✓ Created sandbox fx-spike-mcp
$ sbx --no-input exec -e CLAUDE_CODE_TMPDIR=/home/agent/tmp fx-spike-mcp -- timeout 180 claude --dangerously-skip-permissions -p "Call the MCP tool named ping … and print exactly the text it returns." --output-format stream-json --verbose </dev/null
```

The agent called `ToolSearch` for `mcp__mcp-gateway__ping`, then `mcp__mcp-gateway__ping`, which returned `pong-from-host`; the final result was `pong-from-host` (exit 0, 3 turns). The gateway exposes the host's tool directly as `mcp__mcp-gateway__ping`, next to its own `code-mode` and `mcp-exec`. The host log showed 7 POSTs from the gateway's user agents and no `Authorization` header.

**Also loaded:** the `init` event listed a second MCP server, `claude.ai Claude Docs` (source `claudeai`), with eight tools. These are connectors on the human's claude.ai account, which come with the subscription login (`mcp-proxy.anthropic.com` in the policy log). A Flowline agent would see the account owner's connectors unless they are turned off; how to do that (for example `--strict-mcp-config` with an explicit `--mcp-config` for the gateway) was not tested.

**Verdict: verified.**

### 5. Timings (one sample each)

- `sbx create … claude` for `fx-spike-sub`: not captured (the timer failed again). `fx-spike-mcp`, warm: 4.03 s.
- First `claude -p` (file edit): succeeded; wall time not captured. The stream-json repeat, including the auto-stopped sandbox starting: 5.75 s wall, 2.95 s reported by Claude Code.
- Restricted runs: 4.22 s and 3.38 s. MCP `ping` run: 5.20 s.

### What this means for Flowline

- A subscription works on this host when the human logs in once with `/login` in any claude-kit sandbox; the result is a global `anthropic` OAuth secret that later sandboxes pick up. Setup can guide the human through that instead of asking for an API key or a `setup-token` custom secret.
- Do not judge credentials by `SBX_CRED_ANTHROPIC_MODE` (it was `none` here); `claude auth status` (`authMethod`) or a first cheap call is the check.
- Headless steps can use `claude --dangerously-skip-permissions -p … --output-format stream-json` with an outer `timeout`, restrict built-ins with `--tools`/`--disallowedTools`, and reach host MCP tools through `--static-mcp`. Account connectors from claude.ai also load and need handling.

### Cleanup

`sbx rm --force` removed `fx-spike-sub` and `fx-spike-mcp`; `sbx mcp rm fx-spike -f` removed the registration; the host server was stopped and the workspace deleted. Afterwards `sbx list` showed only the human's `fx-login`; `sbx mcp ls`: `No MCP servers registered`; `sbx secret ls`: only `(global) service anthropic (oauth configured)`; `sbx policy ls`: `default-deny-all`, `local-policy` and one `kit` policy (from `fx-login`). Removing `fx-login` was not tried. The secret is global, and the earlier finding that `sbx rm` deletes secrets was only about custom secrets scoped to that sandbox, so removing `fx-login` should leave it in place; checking `sbx secret ls` afterwards confirms it.

## Connectors and the credentials file (2026-12-03)

Same laptop and caveat: Omarchy is not a supported OS for Docker Sandboxes, so none of this is evidence about a supported worker. `sbx version v0.55.0` (mise). `sbx secret ls` showed only the human's `(global) service anthropic (oauth configured)`; `fx-login` no longer existed. The workspace was a fresh `git init` in `~/.local/state/flowline-spike/ws`. The host `ping` server from section 4 ran on `127.0.0.1:47124/mcp` (no auth header), registered with `sbx mcp add fx-spike --url http://127.0.0.1:47124/mcp --skip-ssrf-check`. Two sandboxes were created the same way:

```console
$ sbx --no-input create --name fx-spike-c1 --skills off --static-mcp fx-spike --no-progress claude ~/.local/state/flowline-spike/ws
```

### 1. The credentials file holds placeholders

Only sizes, key names, value types and lengths, prefix booleans and digest comparisons were taken; no value was printed, and the host's own `~/.claude/.credentials.json` was not read.

| Key (`~/.claude/.credentials.json`) | Type | Length | Prefix |
| --- | --- | --- | --- |
| `claudeAiOauth.accessToken` | string | 26 | starts with `sk-ant-oat`: true; `proxy-managed`, `sbx-`, `sbx-cs-`: false |
| `claudeAiOauth.refreshToken` | string | 26 | starts with `sk-ant-ort`: true; `proxy-managed`, `sbx-`, `sbx-cs-`: false |
| `claudeAiOauth.expiresAt` | number |  |  |
| `claudeAiOauth.scopes` | array of 7 strings | 12 to 27 |  |

- Both sandboxes: file size 286 bytes, same keys. SHA-256 of the whole file, of `accessToken` and of `refreshToken`: **equal** between `fx-spike-c1` and `fx-spike-c2`.
- A real Claude OAuth access token is far longer than 26 characters. The `sbx` v0.55.0 binary contains exactly one 26-character `sk-ant-oat…` literal and one 26-character `sk-ant-ort…` literal; their digests **equal** the sandbox's `accessToken` and `refreshToken`.

So, like `GH_TOKEN`, these are format-valid placeholders compiled into `sbx`, and the inspected `api.anthropic.com` traffic (`forward`, not `forward-bypass`) is where the proxy swaps in the stored subscription. **Verdict: the real long-lived credential (access and refresh token) stays with the proxy on the host; the sandbox only holds placeholders.** A process in the sandbox can still _use_ the subscription through the proxy, but cannot take the token out. The fixed `expiresAt` also means Claude Code inside never has to refresh; whether that holds past the placeholder's expiry date was not checked (its value was not read).

### 2. Blocking claude.ai connectors

Prompt in every run: `List the names of the MCP tools you have, one per line, and call none of them. Do not call any tool at all.` Command: `sbx --no-input exec -e CLAUDE_CODE_TMPDIR=/home/agent/tmp <sandbox> -- timeout 180 claude --dangerously-skip-permissions -p "$P" --output-format stream-json --verbose [flags] </dev/null`, each a separate call. Results are from the `system`/`init` event. No connector tool was called in any run.

| Run | `mcp_servers` (source) | MCP tools | All tools | Exit, wall |
| --- | --- | --- | --- | --- |
| Baseline (kit defaults) | `mcp-gateway` (user), `claude.ai Claude Docs` (claudeai) | 8 `mcp__claude_ai_Claude_Docs__*` + `code-mode`, `mcp-exec`, `ping` | 40 | 0, 6.19 s |
| (a) `--strict-mcp-config --mcp-config '{"mcpServers":{}}'` | none | none | 25 | 0, 3.66 s |
| (b) `--strict-mcp-config --mcp-config gw.json` | `mcp-gateway` (dynamic) | `code-mode`, `mcp-exec`, `ping` | 31 | 0, 2.35 s |
| (c1) `-e ENABLE_CLAUDEAI_MCP_SERVERS=false` | `mcp-gateway` (user) | `code-mode`, `mcp-exec`, `ping` | 31 | 0, 2.66 s |
| (c2) `--settings '{"disableClaudeAiConnectors":true}'` | `mcp-gateway` (user) | `code-mode`, `mcp-exec`, `ping` | 31 | 0, 2.56 s |

`gw.json` sat in the workspace and copies the kit's own entry from `~/.claude.json`:

```json
{
  "mcpServers": {
    "mcp-gateway": {
      "type": "http",
      "url": "http://mcp-gateway.docker.internal/mcp",
      "headers": { "Authorization": "Bearer proxy-managed" }
    }
  }
}
```

Neither (c) option appears in `claude --help` (Claude Code 2.1.335 in the kit). Both names come from the binary's strings, whose message reads `Automatic loading of claude.ai connectors is disabled in this Claude Code session (disableClaudeAiConnectors setting or ENABLE_CLAUDEAI_MCP_SERVERS env var)`; the runs above confirm both work. `--strict-mcp-config` is documented in `--help` and, as (a) shows, also drops the account's connectors.

**`ping` under (b).** In `fx-spike-c2`, with `--strict-mcp-config --mcp-config gw.json` and the prompt to call `ping` and nothing else: `ToolSearch`, then `mcp__mcp-gateway__ping`; result `pong-from-host`, exit 0, 3 turns, 5.49 s wall (including the auto-stopped sandbox starting). The host log showed the gateway's POSTs. `sbx policy log fx-spike-c2` (only strict runs) had no `mcp-proxy.anthropic.com` connection at all; `fx-spike-c1` had one, from the baseline run.

**Verdict: verified.** The minimal reliable way for Flowline to run Claude Code with only its own MCP server is `--strict-mcp-config --mcp-config <file>` naming only the gateway, with the server attached to the sandbox by `--static-mcp`:

```console
$ sbx --no-input exec <sandbox> -- timeout <n> claude --dangerously-skip-permissions -p "<prompt>" --output-format stream-json --verbose --strict-mcp-config --mcp-config <file with only mcp-gateway> </dev/null
```

It is a documented flag, it does not depend on the kit's `~/.claude.json`, and the connectors are never fetched. Adding `ENABLE_CLAUDEAI_MCP_SERVERS=false` is a cheap second guard but is undocumented. The gateway still adds its own `code-mode` and `mcp-exec` next to Flowline's tools; hiding those (for example with `--disallowedTools`) was not tested. The config file should live outside the target's worktree in practice; the spike kept it in the workspace for convenience.

### 3. Timings (one sample each)

- `sbx create … claude`, warm: 3.90 s (the first two creates were not timed: `bc` is not installed). `sbx exec … true` on a fresh sandbox: 0.20 s.
- Tool-listing runs: 6.19 s baseline, 2.35 to 3.66 s with connectors blocked. `ping` run: 5.49 s wall, 2.62 s reported by Claude Code.

### Cleanup

`sbx rm --force` removed `fx-spike-c1`, `fx-spike-c2` and `fx-spike-c3`; `sbx mcp rm fx-spike -f` removed the registration; the host server was stopped and the workspace deleted. Afterwards `sbx list`: `No sandboxes found`; `sbx mcp ls`: `No MCP servers registered`; `sbx secret ls`: only `(global) service anthropic (oauth configured)`; `sbx policy ls`: `default-deny-all` and `local-policy`.
