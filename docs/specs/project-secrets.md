# Project secrets

This spec is deleted once built; its content moves into the user docs and [limits.md](../limits.md).

## What and why

A project's own commands and tests may need a credential: a Supabase key, a Stripe test key, an API token. Today no sandbox has one, so tests that need a real credential cannot run ([limits](../limits.md#agents-in-sandboxes)). Project secrets give the project's commands a credential without the credential ever entering the sandbox, reusing the sandbox-scoped `sbx secret` mechanism agents' model credentials already use ([how](../internals.md#how-it-works)).

## Decisions

Decided 2026-12-08:

- What sbx can do bounds this feature. `sbx secret set-custom` swaps a placeholder for the real value **only in named HTTP request headers to declared hosts** (by default `Authorization`, `X-Api-Key`, `Api-Key`, `X-Auth-Token`, `Private-Token`, `X-Goog-Api-Key`, `DD-API-KEY`, else `--header`). Inside the sandbox the environment variable holds the placeholder.
- `--env`, `--command` and `--header` combine in one secret, so one declaration covers the whole design; `--ref` takes a 1Password `op://` reference or an AWS Secrets Manager ARN directly. Tried on sbx 0.55.0 ([finding](../sandboxes.md)).
- Agents must not be able to read a project secret, so no design that puts a real value in the sandbox (an `sbxenv.yaml` `env:` block, a mounted `.env`) is used.
- Three kinds of value, and where each belongs:
  - Not a secret (a site URL, `NODE_ENV`): `commands.env` in `.factory/config.json`, which already works; nothing to build.
  - A secret sent as an HTTP header (Supabase, Stripe, API tokens): what this spec builds.
  - A secret that is not sent as an HTTP header (a database password, an SSH or signing key): out of reach of sbx's proxy, and out of scope. Tests use fake values; the limit is written in [limits.md](../limits.md). Supporting it would mean writing our own proxy.
- A secret is declared in `.factory/config.json`, committed and reviewed like `sandbox.allowlist`: the environment variable's name, the host(s) it may be sent to, and the header when it is not one sbx swaps by default. Nothing is automatic: an undeclared secret has no effect anywhere.
- The value comes from the host, never from Flowline. The documented path is a **command per secret** that prints the value to stdout, which sbx runs itself and refreshes, as it already does for model credentials: `op read op://…`, `pass show …`, `gh auth token`, `secret-tool lookup …` (libsecret), `security find-generic-password -w …` (macOS), PowerShell SecretManagement or DPAPI (Windows). The fallback, for a machine with no credential store, is a gitignored `.env`-style file in `~/.local/state/flowline/<project>/`, looked up by the secret's name when it declares no command.
- Flowline does not ship a secret store of its own: that would mean owning key management, an unlock story and a master password for a job the operating system already does.
- Setup probes this machine for a credential store (the candidates above, in order), says which it found, and `flowline secret set <NAME>` prompts for the value, stores it there and writes the matching lookup command into this machine's settings. Flowline sees the value once, as it is typed, and never again. With no store found it falls back to the gitignored file and says so.
- A secret goes by default to the sandboxes that run the project's own commands: the item's (`fx-<item>`, the coder's `check`, and `flowline preview`, which runs in that same sandbox) and the gates' (`fx-<item>-gates`). A declaration may name its sandboxes instead when a project needs something else. The acceptance sandbox has no network, so it never gets one whatever is named.
- Not the tester's sandbox by default: the check it writes is later run offline in the acceptance sandbox, so a check that depends on a secret passes in front of the tester and fails in acceptance.
- An agent in the item's sandbox cannot read a secret's value, but it can spend it: requests it makes to the declared host are swapped like any other. That is the cost of the coder's `check` running the project's real test suite.
- A declared secret with no value on this machine stops the sandbox before it is created, the way a missing model login does (`signedIn` in `src/sandbox.ts`): the run waits as an error naming the secret and `flowline secret set <NAME>`, rather than failing later inside the project's tests with an unexplained 401. No value means no command declared, no entry in the fallback file, or a command that fails.
- Three commands: `flowline secret set <NAME>` (prompt, store in the detected credential store, write the lookup command into this machine's settings), `flowline secret list` (each declared secret, where its value comes from, and whether it resolves here, ✓/✗ like `flowline setup`'s checks) and `flowline secret rm <NAME>` (forget this machine's value). Declaring a secret stays a hand edit of `.factory/config.json`, like `sandbox.allowlist`: it is reviewed team config, not something a command writes.
- `flowline setup secrets` is not built here. Guided setup adds it as one more entry in its step list, the slot [guided-setup.md](guided-setup.md) left open for it.

## Build order

One slice per subagent, each shippable on its own.

0. ~~**Spike:** prove a `--command` secret's environment variable reaches a sandbox created afterwards, and that the swap happens on the named header.~~ Done 2026-12-08: it does, and the swap works inside a longer header value ([finding](../sandboxes.md)).
1. **Declaration and resolution, no sandbox wiring.** `secrets` in the config schema (`src/config.ts`): per secret the env var name, `hosts`, optional `header`, optional `sandboxes`. This machine's value source (a command, or the gitignored fallback file) read from the state folder. One function turning a declaration plus its source into `sbx secret set-custom` arguments, beside `secretArgs` in `src/sandbox.ts`, and one that reports which secrets resolve here. Unit tests only.
2. **Into the sandboxes.** Set the secrets before create and remove them when create fails, as `createAgentSandbox` already does for model credentials (`src/ops.ts`), for the item's sandbox and the gates' (`runGates`, which creates its sandbox directly and passes no hosts today). The declared hosts join the sandbox's allowlist. An unresolved secret throws before anything is created, like `signedIn`.
3. **The commands.** `flowline secret set|list|rm`, with the credential-store probe, tested at two levels: unit tests with a faked command runner (the probe's order and its fallback when nothing is found), and Flowline's first GitHub Actions workflow, a matrix of `ubuntu-latest`, `macos-latest` and `windows-latest` running `pnpm run check` and the probe against each platform's real store (libsecret, the macOS keychain, PowerShell). A headless runner needs its store unlocked first: `gnome-keyring` started with a dummy password on Linux, a temporary unlocked keychain on macOS. `sbx` is not available on hosted runners (it needs KVM or nested virtualisation), so nothing sandboxed runs there; sandbox behaviour stays a manual spike written into [sandboxes.md](../sandboxes.md).
4. **Docs.** `config.md` (the declaration), `setup.md` (the commands and the probe), `internals.md` (one line beside the model-credential one), `limits.md` (the three limits below, and the removal of the "no project secrets" limit). Delete this spec.

## Limits it adds

- A secret that is not sent as an HTTP request header (a database password, an SSH or signing key) cannot be used in a sandbox; tests use fake values.
- The acceptance sandbox has no network, so it never has a project secret.
- The Windows credential-store path (SecretManagement, DPAPI) is checked only by the CI probe: Flowline's sandboxes have only been run on Linux, so no project secret has reached a sandbox on macOS or Windows.
