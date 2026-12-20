# Roadmap

Ideas and agreed work, not supported features or a delivery promise. Flowline currently uses **Pi** for agents and supports **local files or GitHub Issues** for work items. [Known limits](limits.md) of what is built are listed separately.

## Next

Agreed, in this order.

1. **Flowline on other kinds of project:** run it on a handful of different real repositories (an API, a frontend app, a monorepo, a library without a UI, a Python project, Flowline itself) and write down where it breaks and what the friction records say, before designing for where projects differ. [Spec](specs/other-projects.md).

## Three layers, three decisions

These ideas are easy to confuse with each other, so the layers are named here and each idea below says which one it touches. Changing one is not changing another, and no change here should be bundled with a change there.

| Layer | Today | Candidates | Idea |
| --- | --- | --- | --- |
| Lane orchestration: steps in order, approvals, suspend and resume | a small runner, `runner.ts` with the flow in `steps/*.yaml` ([how](internals.md#how-it-works)) | durable execution, once runs outlive one machine | — |
| Ownership: who drives a work item, and where its state lives | whichever process called `start()`; a snapshot in SQLite | an actor per work item, local object or Durable Object | [The octopus model](#the-octopus-model) |
| Agent harness: the coding loop, its tools, its context | Pi, behind the harness interface in `src/harness.ts` | Claude Code, Codex, opencode, Deep Agents | [Bring your own harness](#bring-your-own-agent-harness) |

## The octopus model

The shape hosting would take, and the reason the step runner is worth having. Each work item gets its own brain, a durable actor that runs the item from intake to pull request; a project-level meta octopus owns the board and the order of stacks, which is the split `stack.ts` and `fast-lane.ts` already have in code. In the cloud that actor is a Cloudflare Durable Object: addressed by the item's id, with one instance of that name in the world, its own transactional storage and its own alarms. On a developer's machine it is an object in the board server. Same step code, two adapters.

It is worth doing locally first, on its own merits. Today a run executes inside whichever process called it, so `fx` holds a terminal for the length of an agent step. The runner's owner already tells a crashed run from a live one and refuses a second driver ([how](internals.md#how-it-works)); an actor per item would also let several items progress at once without three terminals open.

**When a third party would be right:** durable execution (Temporal, Restate, DBOS), not agent frameworks, and only once runs must outlive one machine or be driven by a team's server. All of them want a server or runtime beside the CLI. The runner's persistence sits behind `RunStore` (load, save, list, log, remove) so that door stays open, and so the same step code can go on another store without touching a step.

An actor like that already is what a workflow engine's storage pretends to be, which is why a framework's durability inside one is not a saving but a second record to reconcile: a torn write leaves the engine's checkpoint and the actor's own state disagreeing about where the run got to. Collapsing them (a checkpointer that writes to the actor's storage) is possible, and then what the framework still provides is graph semantics and replay, not durability. That is the honest thing to judge it on.

Three conditions come with the model, and they are step work, not runner work:

- Every step is idempotent, or recognises its own finished work: the branch, the commit, the pull request already exists.
- The durable "step done" write lands only after the side effect is visible, never before.
- The coding agent runs outside the brain, in a sandbox the actor re-attaches to by id after a restart rather than holding in memory. This is the real unsolved problem, it is the same under every engine, and it should be answered before any of this is scheduled.

## Bring your own agent harness

Pi is the only harness today: its implementation of the harness interface (`src/harness.ts`) says to run `scripts/factory-pi.mjs` with a worktree and a prompt, and the role's declaration from `src/roles.ts` as `FACTORY_ROLE`; `pi()` in `ops.ts` runs that in the item's sandbox. The idea is that `flowline setup` asks which harness this developer already pays for, and Pi, Claude Code, Codex or opencode runs the roles with that developer's own subscription, as the tracker and acceptance adapters already let a project bring its own.

The guard that makes this possible is already written and is not Pi's. `guarded()` in `ops.ts` snapshots the worktree before a step and enforces the role's write scope on what actually changed afterwards, on failure too, with a baseline file on disk so a crash mid-step is still checked on the next run. Pi's own `authorizeTool` is an early stop, not the guarantee. So a new harness has to run in the sandbox and write only inside the worktree; it does not have to reproduce Pi's tool authorisation.

**Direction, agreed 2026-12-12; its first two steps are built (below).** Two parts, kept apart so neither grows into the other:

- **The contract is Flowline's, and every harness gets the same one.** A role is data (`src/roles.ts`): its tools, whether it gets `check`, its write scope, whose model setting it uses and how its skills are chosen. Its prompts stay functions in `rules.ts`, and the schema for what a call hands back is chosen per call, since the planner's plan and check calls submit different sections. The factory's own tools (the coder's `check` in `scripts/role-tools.mjs`, and a `submit` per structured section, such as `submit review`, in `src/submit.ts`) are defined once, outside Pi, and reach the agent as a small command in the sandbox: `submit` validates against the role's schema and says what is wrong, so the agent corrects it in the same step. Every harness has bash, so one command serves Pi and the rest alike. MCP over the same definitions is the second way to deliver them, only if agents call the command unreliably. The `delete` tool is Pi's gap, not Flowline's: other harnesses delete files themselves, and `guarded()` checks the result whatever made it.
- **An adapter per harness is the only harness-specific code:** how to start it headless, which sandbox image and pinned version it runs from, how credentials reach it, how it reports failure, and whether it supports per-tool authorisation, model choice and resume. Roles, prompts, schemas, write scope and history stay in Flowline.

Pi stays the default and keeps Flowline's own credential path (below). For the others, Docker Sandboxes already ship agent kits (Claude Code, Codex, opencode, Gemini, Cursor and more) whose proxy keeps a subscription login on the host and swaps it into the agent's requests, for Claude Code and Codex among others. Using those kits moves the most fragile part of each adapter to Docker. An item's sandbox then needs two things one kit does not have: the agent with its login handling, and the project's toolchain. The order to try:

1. **A project template built on the agent kit's image:** the template Flowline already builds from `sandbox.kit` and the setup script, started from the agent's image instead, and run as that agent. Docker documents a template that extends the claude-code image.
2. **The project kit with the agent kit layered on**, if sbx's v3 kits allow it; built-in agent kits cannot use v2 mixins today.

**Build order.** Each step is useful on its own.

1. The `submit` command and a schema per section on Pi, with no parser behind them. Built ([how](internals.md#how-it-works), [limits](limits.md#results-handed-in)): it proves the contract with no new harness, and the roles a harness adapter runs already hand their results back through it.
2. Role declarations and the run half of the harness interface, with Pi as its only implementation. Built ([how](internals.md#how-it-works), [limits](limits.md#roles-and-their-prompts)): `src/roles.ts` declares the five roles, `src/harness.ts` defines the interface and Pi's implementation, and `scripts/role-tools.mjs` holds the role tools every harness needs.
3. Spike: Claude Code from a project template on the claude-code image, signed in with a subscription, running a role that calls `check`. Done 2026-12-18 ([findings](sandboxes.md#claude-code-from-a-project-template)): the subscription login works from the template, the prompt is built by `role-tools.mjs` in the sandbox and piped to `claude -p`, the coder is told the `check` command in one prompt line, a reviewer submits through `submit`, and no reply hook is needed. Not yet written as a second run half in `src/harness.ts`; that comes with step 4.
4. The setup half of the harness interface, its own spec once the spike has run: which logins exist, how credentials reach the sandbox, which image and pinned version the harness runs from (all Pi's today: `modelAccess`, the sbx secrets and placeholders, `projectTemplate`, Pi's placeholder `auth.json`), and choosing a harness. With it, a conformance fixture and a credentials check per harness that run on every version bump.
5. Codex, then opencode.

**Limits and open points**, named so they are not discovered late:

- **The spike settled it for Claude Code on Linux and macOS** (2026-12-18 and 2026-12-20, [findings](sandboxes.md#claude-code-from-a-project-template)): a subscription login works from Flowline's template on the claude image, through sbx's own `anthropic` login, so Claude Code needs no credential integration of Flowline's. Codex and opencode are untried; for either, a login that does not survive the template means its own integration, as Pi has: a placeholder credential file in that harness's format, a way to stop it refreshing inside the sandbox, and a host command that prints a fresh token. Claude Code on macOS keeps its own login in the Keychain, not in a file; that login is not used, since sbx's `anthropic` login is a separate sign-in.
- **The setup script must work on another base.** An agent image is not the `shell` kit: the claude image has no Node and no `xz` ([findings](sandboxes.md#claude-code-from-a-project-template)), and Flowline's own `submit` and `role-tools.mjs` need Node, so the template's setup has to install it there.
- **An agent kit opens its own hosts.** The claude kit adds a sandbox-scoped policy for Anthropic's hosts, Debian's mirror and `dhi.io`, beside the global deny-all Flowline checks for; the setup half has to decide whether that is acceptable or how to narrow it.
- **One template per harness per project,** rebuilt when the harness's pinned version changes. A project using Pi and Claude Code keeps two.
- **Pinning narrows the breakage, it does not end it.** The harness version in the sandbox and the kit (by digest) can be pinned. The developer's own CLI on the host updates itself, the sbx proxy changes between releases, and a provider can stop accepting an old client. So every bump runs the credentials check.
- **Earlier findings to re-check:** an Anthropic API key did not reach Anthropic from a claude-kit sandbox, and the proxy strips auth headers from inspected Anthropic traffic there; Codex and opencode started but made no model call ([findings](sandboxes.md#coding-agents-inside-a-sandbox)). Docker's opencode kit could not load while `opencode` was also a built-in agent (last seen October 2026).
- **Submitting is a behaviour, not a guarantee.** Whether agents reliably finish by calling `submit` with valid JSON is unmeasured, and the measurement (submitted at all, valid first time or after a correction, over a set of items) has not been made. Flowline now requires it for the sections nobody reads raw: one retry, then a stuck wait, a skipped reviewer or a blocking question, with each item's history saying which happened. A harness whose agents submit unreliably shows up as those stops, which is the measurement a new adapter has to pass. Sections people read (a plan, a pull request body) stay prose.
- **Output quality is the harness's business.** Flowline guarantees the process (scope, approvals, acceptance, review), not the agent.
- A second subprocess harness beside Pi is the cheap way to prove the interface; Deep Agents, which runs in-process, is the expensive way and should not go first.
- **A reply hook** (a function per adapter that takes the answer out of a harness's output) is not needed for Claude Code: `claude -p` with text output prints only the answer ([findings](sandboxes.md#claude-code-from-a-project-template)). Add one only for a harness that prints more.
- **Choosing a harness** (the `flowline setup` question and the config setting it saves) goes with the setup half (step 4), since choosing a harness that cannot sign in inside a sandbox is useless.
- **The harness boundary is a process, which keeps the core's language open** (agreed 2026-12-16). Flowline is Node today mostly because Pi is: Pi runs from its Node bundle, so a core in another language would still ship Node to run its agent. Once Pi is one adapter among several behind a process contract (prompt, worktree and role in; submitted sections and exit status out), the core no longer depends on a harness's language, and moving it, to Go for instance, becomes a question of whether it is worth it, not whether it is possible. An in-process harness would bind the core to that harness's language again, which is one more reason Deep Agents waits, and why a [hosted Flowline](#ideas) on API keys is where that choice gets made.

**Where bringing your own stops.** A subscription login is licensed to a person, so the rule is that Flowline copies a personal login only onto a machine that person controls. On their own machine, anything goes. On a machine their team runs, it is still their credential on their hardware; what breaks there is practical, a device-flow login with nobody at the keyboard and a token to refresh. On [a hosted Flowline](#ideas) serving other people, it stops: personal plans are not licensed to a service acting on someone's behalf, and holding other people's long-lived tokens is a liability nobody asked for. That side of the line is API keys only (agreed 2026-12-12), which in turn means an in-process harness like Deep Agents rather than someone's CLI. Locally, API keys keep working beside subscriptions. The deployment decides the harness kind; it is not a free choice at either end.

An agent framework would be no guide here, incidentally: its agents are in-process model calls with an API key, so it has no harness layer to swap and no subscription to borrow. The question only exists because Flowline treats the coding agent as another program, which is also what makes the answer possible.

## Ideas

- **More of this machine's settings:** `models` and `editor` in `~/.local/state/flowline/<project>/settings.json` are built ([how](config.md#this-machines-settings)); a board settings page, the board showing a local override as `flowline status` does, and settings beyond those two are ideas.
- **More board pages, then a front-end framework:** settings, docs and friction pages, then perhaps Vite for the front end with Hono kept for the server. Every `/api` route is open to whoever reaches the port today, so a page that changes what the factory runs needs authentication, or a check that the request comes from this machine, before it ships.
- **The rest of the design canvas:** the parts left out of the restyle because they are new behaviour.
- **Find a running board without its record:** `flowline server start` and `stop` know a board only through `board.json`; when that is gone they could find this project's board by asking its ports.
- **Linear and Jira trackers:** adapters once their claim, status and completion behaviour is mapped to the [tracker contract](tracker.md). Until then, projects can supply their own tracker adapter.
- **Other agent harnesses:** see [bring your own agent harness](#bring-your-own-agent-harness) above. Flowline's own role tools go to agents as a command first; MCP over the same definitions only if agents call the command unreliably. `flowline mcp` stays the server for the developer's own agent. The findings from running Claude Code in a sandbox are in [sandboxes.md](sandboxes.md#coding-agents-inside-a-sandbox).
- **Watch a running agent:** see what an agent is doing inside its step as it works, not only the step it is on; the [step runner](internals.md#how-it-works)'s log is step by step, not this.
- **Replay a run from an earlier step:** re-run review or implementation after a prompt or a factory fix, from the state the run had at that step, instead of starting the item again. The step runner's append-only step log is what makes it possible at step granularity; replay inside an agent's own loop needs an in-process harness, so it belongs with [Deep Agents](#bring-your-own-agent-harness), not with the lane engine.
- **More ways to act on friction:** turn an entry into an ADR or a `context.yaml` or `primitives.yaml` change, not only a work item or a Flowline issue; still only on a click.
- **Host Flowline remotely:** run Flowline on a server developers connect to, in the shape of [the octopus model](#the-octopus-model). It needs authentication for the board and MCP first, and API keys rather than personal subscriptions once the machine is not the developer's own.
- **Pin Flowline's own transitive dependencies for npm users:** npm ignores `pnpm-lock.yaml`, so an npm install resolves Flowline's (and Pi's) transitive dependencies afresh; ship an `npm-shrinkwrap.json`, or recommend pnpm.
- **Pluggable steps:** part of the [direction](configurable-pipeline.md): a step as an agent role or a command with JSON in and out, like the tracker and acceptance adapters, described in the same YAML as the core steps.
- **One adapter shape for everything:** tracker and acceptance are adapters already; storage, harness and, far off, [steps](#ideas) would be the same kind of thing: a declared capability, a small contract, a conformance test. Fewer concepts to hold, and a project extends Flowline the same way wherever it reaches in.
