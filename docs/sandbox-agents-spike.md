# Coding agents inside a sandbox (spike for spec-agent-knowledge §7)

**Run on an unsupported host.** This spike ran on the developer laptop: Omarchy 4.5.0, kernel `7.2.15-1-omarchy`, x86_64. Docker's installation requirements list Ubuntu 24.04 or later for Linux, so nothing here is evidence about a supported worker (compare [sandboxes.md](sandboxes.md)). `sbx version v0.54.1` was installed and signed in; `sbx diagnose` reported 15 passed, one warning (`update available: v0.55.0`). Global policy was already `default-deny-all`. All sandboxes were local, named `fx-spike-*`, and mounted throwaway workspaces from a scratch directory. No factory code was changed.

The human ran `sbx secret set anthropic` (global) partway through. No OpenAI or other model key was stored. No key value was read or printed; only whether variables are set, their length, and whether they equal the sentinel.

## Summary

| Question | Result |
| --- | --- |
| 1. Headless agent via `sbx exec` | **Partly verified.** All three CLIs are present and accept their headless flags. No model call succeeded (see 2). |
| 2. Model key via proxy only | **Failed on this host.** Agents get the sentinel `proxy-managed`; the proxy did not swap in the stored Anthropic key. |
| 3. Custom secret (`set-custom`) | **Verified**, with caveats: local mode rejects `--header`; substitution is in headers only; env var only if scoped before create. |
| 4. MCP gateway to a host loopback URL | **Verified** by curl from inside the sandbox; header secret reached the host and not the sandbox. Agent-driven call not tested. |
| 5. Tool restriction | **Recorded.** Claude Code has `--tools`/`--allowedTools`/`--disallowedTools`; the kits default to full permission bypass. |
| 6. Timings | Single samples below. |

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

Also observed: the first Claude sandbox had `GH_TOKEN` set (length 40) although `sbx secret ls` listed no GitHub secret and other kits reported `SBX_CRED_GITHUB_MODE=none`. Its value was not inspected.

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
