# Roadmap

Ideas and agreed work, not supported features or a delivery promise. Flowline currently uses **Pi** for agents and supports **local files or GitHub Issues** for work items. [Known limits](limits.md) of what is built are listed separately.

## Next

Agreed, in this order.

1. **Guided setup:** `flowline setup` runs every step in order and stops only where it needs you. [Spec](specs/guided-setup.md).
2. **A command run from a task worktree:** the worktree looks like the project, so the command silently uses a state folder of its own and finds nothing ([limit](limits.md#setup)). [Spec](specs/commands-in-a-worktree.md), nothing decided yet.
3. **`flowline mcp` finds its own board, or none:** with no board of this project's own, it falls back to port 4111, which may be another project's board ([limit](limits.md#board)). [Spec](specs/mcp-finds-its-board.md), nothing decided yet.
4. **Replace Mastra with a small step runner:** a proposal, not yet gone through. Flowline uses only Mastra's workflows (steps in order, a step that waits for a human and resumes after a restart), its storage for run snapshots, and its API route registry, about 107 MB of dependencies. The board's HTTP server is already Flowline's own Hono. A runner of a few hundred lines in `runs.ts` would replace it, keeping the step code and the `runs.ts` functions the tests drive (`createFactory`, `start`, `resume`, `view`).

   It only goes ahead if observability and control come out at least as good as they are now. The conditions, which are what the tests already assert: one run per work item, a run that survives a restart of the machine, and a view of a run that says which step is running, waiting or failed, since when, what it waits for, and why it failed. A runner can go further than Mastra does here, because the record is ours: an append-only row per step boundary (run, step, status, time, payload) in the same SQLite file, readable without Flowline, and an OpenTelemetry span per step for anyone who wants one.

   **Why not another framework:** LangChain and LangGraph were considered. LangGraph fits mechanically (checkpoints, interrupt, resume), but it is built for graphs of model calls, and Flowline's steps run a coding agent in a sandbox and read its output; none of the agent, model or memory surface would be used. Its observability answer is LangSmith, a hosted tracer, and Flowline runs inside someone else's repository, where sending step payloads off the machine is not a default we can take. Trading Mastra for a framework of the same size, used just as thinly, buys nothing.

   **When a third party would be right:** durable execution (Temporal, Restate, DBOS), not agent frameworks, and only once runs must outlive one machine or be driven by a team's server. All of them want a server or runtime beside the CLI. The runner's own persistence should sit behind a small interface (load, save, list) so that door stays open, and so [the octopus model](#the-octopus-model) can put the same step code on another store without touching a step.

## Three layers, three decisions

These ideas are easy to confuse with each other, so the layers are named here and each idea below says which one it touches. Changing one is not changing another, and no change here should be bundled with a change there.

| Layer | Today | Candidates | Idea |
| --- | --- | --- | --- |
| Lane orchestration: steps in order, approvals, suspend and resume | Mastra, in `runs.ts` | a small runner, LangGraph | [Next, 4](#next) |
| Ownership: who drives a work item, and where its state lives | whichever process called `start()`; a snapshot in SQLite | an actor per work item, local object or Durable Object | [The octopus model](#the-octopus-model) |
| Agent harness: the coding loop, its tools, its context | Pi, wrapped by `ops.ts` | Claude Code, Codex, opencode, Deep Agents | [Bring your own harness](#bring-your-own-agent-harness) |

## The octopus model

The shape hosting would take, and the reason the step runner is worth having. Each work item gets its own brain, a durable actor that runs the item from intake to pull request; a project-level meta octopus owns the board and the order of stacks, which is the split `stack.ts` and `fast-lane.ts` already have in code. In the cloud that actor is a Cloudflare Durable Object: addressed by the item's id, with one instance of that name in the world, its own transactional storage and its own alarms. On a developer's machine it is an object in the board server. Same step code, two adapters.

It is worth doing locally first, on its own merits. Today a run executes inside whichever process called it, so `fx` holds a terminal for the length of an agent step, a crash mid-step leaves the snapshot saying "running", and only a name check stops two processes driving one item. An owner per item ends all three, and makes several items progress at once without three terminals open.

An actor like that already is what a workflow engine's storage pretends to be, which is why a framework's durability inside one is not a saving but a second record to reconcile: a torn write leaves the engine's checkpoint and the actor's own state disagreeing about where the run got to. Collapsing them (a checkpointer that writes to the actor's storage) is possible, and then what the framework still provides is graph semantics and replay, not durability. That is the honest thing to judge it on.

Three conditions come with the model, and they are step work, not runner work:

- Every step is idempotent, or recognises its own finished work: the branch, the commit, the pull request already exists.
- The durable "step done" write lands only after the side effect is visible, never before.
- The coding agent runs outside the brain, in a sandbox the actor re-attaches to by id after a restart rather than holding in memory. This is the real unsolved problem, it is the same under every engine, and it should be answered before any of this is scheduled.

## Bring your own agent harness

Pi is the only harness today: `ops.ts` shells out to `scripts/factory-pi.mjs` with a worktree, a role and a prompt, inside the item's sandbox. The idea is that `flowline setup` asks which harness this developer already pays for, and Pi, Claude Code, Codex or opencode runs the roles with that developer's own subscription, as the tracker and acceptance adapters already let a project bring its own.

The guard that makes this possible is already written and is not Pi's. `guarded()` in `ops.ts` snapshots the worktree before a step and enforces the role's write scope on what actually changed afterwards, on failure too, with a baseline file on disk so a crash mid-step is still checked on the next run. Pi's own `authorizeTool` is an early stop, not the guarantee. So a new harness has to run in the sandbox and write only inside the worktree; it does not have to reproduce Pi's tool authorisation.

An adapter would be about as small as the tracker's: run a role's prompt in a worktree and return its text, plus a declaration of how credentials reach the sandbox, whether a role may choose a model, where role skills are mounted, and whether the harness supports per-tool authorisation and resume. Roles, prompts, section parsing, write scope and history stay in Flowline.

What it costs, named so it is not discovered late: credentials in a sandbox are a separate integration per harness (Pi's is writing `~/.pi/agent/auth.json` from an environment variable today) and the most likely thing to break on an upstream release; the role prompts in `ops.ts` name Pi's tools today and would have to be harness-neutral, with a conformance fixture per harness proving the sections still parse; and output quality becomes the harness's business, with Flowline guaranteeing the process (scope, approvals, acceptance, review) and not the agent. A second subprocess harness beside Pi is the cheap way to prove the interface; Deep Agents, which runs in-process, is the expensive way and should not go first.

**Where bringing your own stops.** A subscription login is licensed to a person, so the rule is that Flowline copies a personal login only onto a machine that person controls. On their own machine, anything goes. On a machine their team runs, it is still their credential on their hardware; what breaks there is practical, a device-flow login with nobody at the keyboard and a token to refresh. On [a hosted Flowline](#ideas) serving other people, it stops: personal plans are not licensed to a service acting on someone's behalf, and holding other people's long-lived tokens is a liability nobody asked for. That side of the line is API keys, which in turn means an in-process harness like Deep Agents rather than someone's CLI. The deployment decides the harness kind; it is not a free choice at either end.

Mastra is no guide here, incidentally: its agents are in-process model calls with an API key, so it has no harness layer to swap and no subscription to borrow. The question only exists because Flowline treats the coding agent as another program, which is also what makes the answer possible.

## Thinner by shape

None of the decisions above make Flowline smaller. Dropping Mastra removes about 107 MB of dependencies and adds a few hundred lines; a harness swap moves work between programs. The weight is in the factory's own code, and it is concentrated: `fast-lane.ts`, `ops.ts` and `rules.ts` are about 6,300 of roughly 13,700 lines in `src/`. These three ideas cut into that, and none of them is blocked by the engine, the harness or the octopus. They are design ideas borrowed from how Mastra declares things, not a reason to keep Mastra.

- **Structured output instead of hand-written parsers:** a large part of `rules.ts` reads prose an agent wrote and turns it into objects: `parsePlan`, `parseFindings`, `parseSteps`, `parseCheck`, `parseUnfinished`, `parsePrSections`, `parseProposedPrs`, `parseTester`, `parseFriction`. If a role could declare a zod schema and the harness returned JSON matching it, most of that becomes one `parse()` call, with better errors than a missing heading gives today. Two conditions decide how far it goes: reliable JSON is a per-harness capability, so the [harness adapter](#bring-your-own-agent-harness) has to declare whether it has it and the prose parser stays as the fallback; and some sections are the human-readable artefact (a plan, a pull request body), so those keep their prose and gain a schema only around it. Start with the roles nobody reads raw: findings, check results, proposed pull requests.
- **Roles as declarations, not functions:** each role is assembled by hand in `ops.ts` today, building its environment, calling `pi()` and parsing the reply. A role could instead be data (model, skills, write scope, prompt, output schema) with one executor that runs any of them. It deletes the repetition around the prompts, not the prompts, and it makes the harness adapter almost free, because every role already looks the same from outside.
- **One adapter shape for everything:** tracker and acceptance are adapters already; storage, harness and, far off, [steps](#ideas) would be the same kind of thing: a declared capability, a small contract, a conformance test. Fewer concepts to hold, and a project extends Flowline the same way wherever it reaches in.

Worth doing in that order. The first removes real code, and it is the one that makes the other two cheaper.

## Ideas

- **Settings for this machine, beside the project's:** personal choices in `~/.local/state/flowline/<project>/settings.json`, layered over `.factory/config.json`. The first version (models and editor, in the state folder) is part of guided setup; a board settings page and other settings are ideas.
- **More board pages, then a front-end framework:** settings, docs and friction pages, then perhaps Vite for the front end with Hono kept for the server. Every `/api` route is open to whoever reaches the port today, so a page that changes what the factory runs needs authentication, or a check that the request comes from this machine, before it ships.
- **The rest of the design canvas:** the parts left out of the restyle because they are new behaviour.
- **Find a running board without its record:** `flowline server start` and `stop` know a board only through `board.json`; when that is gone they could find this project's board by asking its ports.
- **Linear and Jira trackers:** adapters once their claim, status and completion behaviour is mapped to the [tracker contract](tracker.md). Until then, projects can supply their own tracker adapter.
- **Other agent harnesses:** see [bring your own agent harness](#bring-your-own-agent-harness) above. An MCP server for other agents comes when another agent must connect. The findings from running Claude Code in a sandbox are in [sandboxes.md](sandboxes.md#coding-agents-inside-a-sandbox).
- **Replay a run from an earlier step:** re-run review or implementation after a prompt or a factory fix, from the state the run had at that step, instead of starting the item again. The step runner's append-only step log is what makes it possible at step granularity; replay inside an agent's own loop needs an in-process harness, so it belongs with [Deep Agents](#bring-your-own-agent-harness), not with the lane engine.
- **More ways to act on friction:** turn an entry into an ADR or a `context.yaml` or `primitives.yaml` change, not only a work item or a Flowline issue; still only on a click.
- **Host Flowline remotely:** run Flowline on a server developers connect to, in the shape of [the octopus model](#the-octopus-model). It needs authentication for the board and MCP first, and API keys rather than personal subscriptions once the machine is not the developer's own.
- **Pin Flowline's own transitive dependencies for npm users:** npm ignores `pnpm-lock.yaml`, so an npm install resolves Flowline's (and Pi's) transitive dependencies afresh; ship an `npm-shrinkwrap.json`, or recommend pnpm.
- **Pluggable steps:** far future: a step as a command with JSON in and out, like the tracker and acceptance adapters.
