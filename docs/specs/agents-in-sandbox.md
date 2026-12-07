# Agents in the sandbox

Agreed 2026-12-07. This spec is deleted once built; its content moves into the user docs and [limits.md](../limits.md).

## What and why

The core of Flowline is that agents run in isolation. Today Pi runs on the host (`pi()` in `src/ops.ts` runs `node scripts/factory-pi.mjs` on the host) and only project commands run in the sandbox; the boundary is the runner's tool filter. After this, the sandbox is the boundary.

## Decisions

1. Built first, before project secrets, guided setup and replacing Mastra.
2. Pi stays the only harness (MIT licence). An MCP server for other agents comes only when another agent must connect.
3. Flowline itself (workflow, board, MCP, git commits, item records) stays on the host. Only the runner, `scripts/factory-pi.mjs` with Pi, moves into a sandbox, started with `sbx exec`.
4. **Sandboxes per item, by what each must not touch.** The item's sandbox (`fx-<item>`) is shared by planner, coder and review, which all work on the item's worktree. The tester has its own, for independence: it must not see the plan or the code. The gates have a fresh one, for trust: no agent may have touched it. Acceptance trials keep theirs.
5. **One sbx template per project** (`sbx template save`), built during sandbox setup from the base branch's tracked files before any agent runs. It holds the kit, whatever the project's setup puts outside the worktree (Node and pnpm, for example) and a warm package store. Every sandbox (item, tester, gates) starts from it with `--pull never -t <template>`, always naming the pinned kit, or the shell kit resolves to latest. It is named `flowline-<project>:<hash>` and rebuilt when the kit, the `commands.setup` arguments, the content of tracked files they name, `commands.env` or a lockfile changes; files a setup script loads in turn don't count. Lockfiles are a fixed list of names, matched anywhere in the tree, with no setting: `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`, `deno.lock`, `Cargo.lock`, `go.sum`, `Gemfile.lock`, `poetry.lock`, `uv.lock`, `Pipfile.lock`, `pdm.lock`, `requirements*.txt`, `composer.lock`, `mix.lock`, `pubspec.lock`, `Podfile.lock`, `Package.resolved`, `packages.lock.json`, `gradle.lockfile`, `flake.lock`. It is built by `flowline setup sandbox` (once the setup is pushed) or by the first item that needs it; a lock on the host lets one build per project run at a time, and an item that waited reuses the template just built. Old templates are pruned. Pi is not in the template: it comes from the Flowline install, mounted read-only (decision 10), so agent sandboxes need no npm registry access for it.
6. Pi is a dependency of Flowline, pinned to an exact version in `package.json`, and found through Flowline's own install whatever package manager installed it. An update to Pi comes only through Flowline. Pi's CLI is reached through Flowline too (`flowline pi …`, for sign-in, models and the command secret), so there is one pinned Pi. The kit must have Node; setup checks and says so.
7. **Credentials** are sandbox-scoped sbx secrets, set before create. A subscription uses a command secret run on the host (`--command "flowline pi auth print-bearer-token --provider <p> --min-expiry 30m" --refresh 15m`); Pi's `auth.json` inside the sandbox holds token-shaped placeholders (Anthropic `sk-ant-oat01-…`; Codex an unsigned JWT carrying `chatgpt_account_id`), with refresh `none` and a far expiry. An API key uses an env placeholder (`--env <VAR> --value-stdin`). The real credential never enters a sandbox. Project secrets reuse this later.
8. **Tools:** all four roles get bash. Planner and review keep no edit, write or delete; the role tool lists and the tool filter stay for those tools. Because bash bypasses the filter, the host's after-step `inspect` (`src/ops.ts`) is extended with the filter's rules: item history unchanged, the tester changes only the check folder, read-only roles change nothing, setup steps change only their own files, no new symlinks, protected paths unchanged.
9. Sandbox and project setup move to the start of the run, before the planner.
10. **Mounts:** the Flowline install, the `readable` paths and the item history are mounted read-only, never copied. The runner no longer imports `config` inside the sandbox (at import it runs git on the project checkout, which is not mounted); the host passes everything the runner needs as environment variables, including the check and autofix commands, `commands.env` and the changed-code globs.
11. **Git:** the project's `.git` is mounted read-only at its own path, so the worktree's `.git` pointer resolves and git status, diff and log work for the runner and agents. Commits fail, and the host commits as now. Rejected: no git inside; calling the host's git through a channel (a new way out of the sandbox). Setup refuses or warns when a git remote URL carries a token, since agents can read `.git/config`.
12. `check` inside the sandbox runs the commands directly (no `sbx exec`, no `config`), with the changed files from git. The host keeps `projectCommands` for setup, autofix and gates.
13. **Gates in a fresh sandbox:** the host runs `git clean -fdX` on the worktree (keeping `AGENTS.md`, which Flowline copies in when the project gitignores it), creates `fx-<item>-gates` from the template (same kit and allowlist, no Pi, no credentials), runs setup, autofix, check, gates and `inspect`, then removes it. Check always runs. `checked-tree` is removed entirely (the runner's write and the gates' skip), since a pass from the agent's sandbox can't be trusted.
14. **Tester:** its own `fx-<item>-tester` from the template, on its checkout of the base branch, with its own scoped credentials. It gets the read-only mounts (install, readable, `.git`) but no item history. Setup runs so it can try its own check. The check is stored on the host as today, after `inspect` confirms only the check folder changed; the sandbox and checkout are removed afterwards.
15. **Output limit:** the runner caps each model's `maxTokens` at the smaller of the model's maximum and 64,000, fixed, with no setting. Pi otherwise asks for the model's maximum, and providers with a spending cap refuse the call (402) on the worst case.

## Limits it adds

These go to [limits.md](../limits.md) once built.

- Ignored files put in a worktree by hand (a `.env`, for example) are deleted before each gate run.
- The gates sandbox has no project secrets until project secrets are built; tests should use fake values.
- Secrets the code uses itself, rather than sends over HTTP, can't be proxied.
- An agent can still tamper with its own sandbox outside the worktree; that only fools its own `check`, not the gates.

## Costs

From the [spike](../sandboxes.md#sandbox-templates): about 11 s to start a sandbox from the template, against about 47 s cold; about 65 s to build a template once; about 880 MB of disk per template.

## Build order

Confirmed by the developer 2026-12-07. Each slice is its own commit and ends with `pnpm run check` passing.

1. Pi as a pinned dependency of Flowline, and the project template (decisions 5, 6): the template built in sandbox setup, rebuild triggers, pruning, a non-interactive save, and the check that the kit has Node.
2. The runner inside the item's sandbox (decisions 3, 10, 11, 12, 15): read-only mounts (install, readable, history, the project's `.git`), settings passed as environment variables instead of importing `config`, `check` running commands directly, the 64,000 output cap, and the remote-URL token check.
3. Credentials through sandbox-scoped sbx secrets (decision 7).
4. Bash for all roles and the extended host `inspect` (decision 8).
5. Gates in a fresh sandbox, removing `checked-tree` (decision 13).
6. The tester's own sandbox (decision 14).
7. Sandbox and project setup at the start of the run, before the planner (decision 9).

Trying a real run end to end needs a working model. The projects' configured models may be empty, so ask the developer which model and credentials to use before any end-to-end try; never pick a stored login yourself.

## Open

No design points are open. `sbx template save` runs non-interactively once the sandbox is stopped ([findings](../sandboxes.md#sandbox-templates)).

From slice 2, for the developer to confirm:

- The remote-URL check refuses (never only warns) when a remote URL has a password, or a user name of 20 characters or more, or the local config has an `extraheader`; it runs before each item's sandbox is prepared.
- An item sandbox whose mounts differ from the expected ones (one made before this slice) is removed and recreated.
- The runner no longer writes `checked-tree`: inside the sandbox its `git add` and the records are read-only. The gates' skip stays until slice 5 and never matches. The coder's `check` tool itself has not been registered with Pi since November; `runCheck` is ready for it.
- Still on the host: the tester (slice 6), the stack's reviewers (`withReviewCheckout`), the setup agent (`flowline setup sandbox|acceptance|docs`) and the skills check.
