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

## Open

- A project secrets step (`flowline setup secrets`): built here, on top of the `flowline secret` commands ([how](../setup.md#a-project-secrets-value-on-this-machine)), as one more entry in the step list.
