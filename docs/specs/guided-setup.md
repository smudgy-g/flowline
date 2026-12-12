# Guided setup

This spec is deleted once built; its content moves into the user docs and [limits.md](../limits.md).

## What and why

A first real setup (a pnpm client plus a uv server) took a sandbox script, PATH, allowlist, staged packages, a saved browser image and a hand-written acceptance adapter. `flowline setup sandbox` and `flowline setup acceptance` now propose and try the sandbox and offline acceptance setup. Guided setup takes the rest of the way: one command that runs every step and stops only where it needs you.

## Decisions

Decided 2026-12-03:

- `flowline setup` runs every step in order and stops only where it needs you; each step is also its own command, and the same steps are offered over MCP.
- Replaced on 2026-12-07 by "Pi is the only agent": ~~You can choose several coding agents; each role (planner, coder, review, tester) gets a model from the chosen agents' models.~~ Roles still each get a model, now from the signed-in providers' models.
- `.factory/config.json` holds the team default and each machine can override it.
- The prompts use `@clack/prompts`.
- Replaced on 2026-12-07 by "Pi is the only agent": ~~Each agent signs in with an API key or a subscription, Claude Code's subscription taking one extra `/login` step.~~

Decided 2026-12-07:

- Built after agents in the sandbox (now built) and project secrets.
- Pi is the only agent. Sign-in stays on the host (`flowline pi auth login`); sandboxes get credentials only through sandbox-scoped sbx secrets ([how](../internals.md#how-it-works)), never the credential itself.
- Sign-in and models are one flow. When the team config or the defaults name models, you sign in to the providers they need. Otherwise you choose a provider, sign in, and pick each role's model from that provider's models (`flowline pi --list-models`). Sign-in runs `flowline pi auth login <provider>` attached to the terminal, so Flowline never sees a credential (an API key is stored by Pi the same way). One tiny call per provider confirms it, only when the step runs.
- Each step is done when what it leaves is there; nothing is stored. Sign-in is done when `flowline pi auth check` passes for every provider the models in effect use, fallbacks included.
- Steps in order: machine, project, sign-in and models, sandbox, acceptance, docs, server. `flowline setup agents` and `flowline setup models` join the existing step commands; flags (`--yes`, `--model <role>=<provider/model>`) run a step without questions.
- The sandbox step builds the project's sandbox template, whose build checks that the kit has Node, and refuses a git remote URL that carries a credential, as `flowline setup sandbox` already does ([setup](../setup.md#4-the-sandbox-kit)).
- This machine's settings: `~/.local/state/flowline/<project>/settings.json`, layered over `.factory/config.json`, holding only `models` (per role) and `editor`. The models step asks whether a choice is for the team or this machine; the editor question writes here. The board and `flowline status` show when an override is in effect.
- Over MCP: `setup_status`, read-only, returns the checklist (each step done or missing, why, and the command to run). `try_setup` (`kind`: `sandbox` or `acceptance`) tries the setup files as they are in the project checkout, uncommitted edits included, in a throwaway sandbox of the base branch, the way `setup sandbox` and `setup acceptance` try a proposal; it returns pass, or the failing command, an excerpt of its output, blocked hosts and files left in the repository. It writes nothing: the developer's agent edits the files, and the developer reviews and commits them. It waits for the result at first; a long try may outlast the MCP client's timeout (`MCP_TOOL_TIMEOUT` in Claude Code). No step runs over MCP: this narrows "the same steps are offered over MCP".
- Dropped for now: deriving PATH and allowlist from a declared toolchain, and templates per stack, meaning per-language starter setups, not the project's sbx sandbox template ([setup](../setup.md#4-the-sandbox-kit)) ([limits](../limits.md#setup)).

Decided 2026-12-09:

- A project secrets step (`flowline setup secrets`), now that project secrets are built: one more entry in the step list, after sign-in and models and before sandbox, since the sandbox template build runs `commands.setup` with the item's secrets. It stores a value per declared secret with `flowline secret set`, and declares nothing: `secrets` in `.factory/config.json` stays hand-edited, reviewed team config ([how](../config.md#a-secret-the-projects-commands-need)). Done when every declared secret resolves on this machine, as `flowline secret list` reports; a project that declares none is done and says so.
- No server step: `flowline setup` sets the project up and starts nothing. The steps are machine, project, sign-in and models, secrets, sandbox, acceptance, docs; `flowline server start` stays the closing line of the Next list, as it is today, and `setup_status` names it the same way once every step is done. This narrows "steps in order" above.
- **Local** is the word for this machine, as in localhost: `settings.json` is the local settings, and a value set there is a local override of the team's. Used in the flags, the prompts and the docs.
- The editor is personal, never a team choice: the editor question stays where it is, inside the project step, and writes `editor` to the local settings. `editor` in `.factory/config.json` keeps working (local wins over it), but setup no longer writes one and the docs stop offering it as team config.
- `flowline model <role> <provider/model>` takes a scope: `--team` writes `.factory/config.json`, `--local` writes this machine's `settings.json`. The layer is always named rather than inferred, so it is plain which file a change went to. Without a flag it writes the team config as it does today, and says so when a local override for that role is in effect and will keep winning. The models step asks the same question in words.

Decided 2026-12-10:

- `flowline status` becomes the project's overview: a short header, then the run list it prints today. The header says the board's URL or that it is not running, the setup steps still to do, and the local overrides in effect. The board line is always there, since "not running" is news too; the other two are silent when there is nothing to say, so a set-up project with no overrides shows one line above its runs. `flowline status <item>` is unchanged, and a project with no `.factory/config.json` is told to run `flowline setup` rather than shown a config error. `flowline server status` prints the board line alone. The full config stays out of it; a `flowline config` command is an idea, not agreed.
- The setup part of that header is one function, which the `setup_status` slice wraps rather than reimplements.

Decided 2026-12-12:

- The secrets step is the one step `--yes` cannot answer: a secret's value is input only a human has. With `--yes`, setup still asks for each secret this machine has no value for. Without a terminal the step asks nothing, stays not done, and names `flowline setup secrets`.
- The sandbox step needs the secrets step, so a declared secret without a value here gives the orderly `Not offering setup sandbox: setup secrets is not done.` instead of the sandbox template build throwing `… declares the project secret X, which this machine has no value for` and exiting before the Next list. Accepted cost: it also holds the sandbox proposal back while a secret is missing.

## Build order

One slice per entry, in order; each ships on its own. `runSteps` and the `Step` type in `src/setup.ts` are the spine, and `withSetupCheckout`, `tryProposal` and `tryAcceptance` in `src/sandbox-setup.ts` already do the sandbox tries.

1. **Every step is a `Step`.** Machine and project join sandbox, acceptance and docs in `steps()`, each with its own `done()`, instead of running inline in `setup()`; the Next list is built from the same list. No new step yet. Proves the shape and leaves `flowline setup` behaving as it does today.
2. **Local settings.** `settings.json` in the state folder, layered over `.factory/config.json` for `models` and `editor` only, read wherever the config is read (including the hot-reloaded `currentModels`). The editor question writes it, and `flowline model` takes `--team` and `--local`.
3. **The status overview.** `flowline status`'s header (board, steps outstanding, local overrides) and `flowline server status`, on slice 1's step list and slice 2's settings.
4. **Sign-in and models.** The step: the providers the models in effect need, `flowline pi auth check` per provider, `flowline pi auth login <provider>` attached to the terminal, then a model per role from `flowline pi --list-models` when nothing names them. `flowline setup agents` and `flowline setup models` as commands, with `--model <role>=<provider/model>`.
5. **Secrets.** `flowline setup secrets` over the `flowline secret` commands, done when every declared secret resolves here.
6. **`setup_status` over MCP.** The checklist the status header already builds, as a new entry in `tools` in `src/mcp.ts`.
7. **`try_setup` over MCP.** `kind` `sandbox` or `acceptance`, over the project checkout's files, on `tryProposal` and `tryAcceptance`; writes nothing.

The docs change with the slice that earns it: `setup.md` for the steps, `config.md` for the editor and `--team`/`--local`, `mcp.md` for the two tools. The spec is deleted after 7.
