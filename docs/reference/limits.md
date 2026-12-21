---
title: "Known limits"
sidebar:
  order: 1
---

What the built features don't do yet, or do with a known corner. [What's not built at all](../community/roadmap.md).

## The planner checks a given plan

- Approve still works while blocking questions are open: they are shown in red, and approving anyway is your call.
- Every drafted plan costs one extra planner call for the check.
- After approval, a replan (for example after a UAT failure) drafts a plan, even when the item gave one.
- A plan sent with the MCP's `revise_plan` goes to approval without the planner's check (only a step editing `paths.protected` is refused).
- A follow-up plan review that raises something new is only forbidden by its prompt, not filtered.

## The workflow files and the runner

- `paused`, `error`, `member-running` and `stacked` are described in `board.ts`, not in a workflow file: they can happen at any step.
- A workflow file is checked when Flowline starts, but that every wait kind a step raises has a description is checked only by Flowline's own tests, by searching the source for the kinds it raises.
- Each loop's stop condition is code in the runner, keyed by the loop's name, not something the file says; a loop the runner has no condition for stops the factory being built.
- A project cannot change the flow yet: only Flowline's own `steps/lane.yaml` and `steps/stack.yaml` are read, and the steps they name are Flowline's code. That waits for [stage 2](../notes/configurable-pipeline.md#configuration-opens-in-stages), because the steps share one `LaneState` and cannot be reordered safely until they declare what they read and return.
- On `flowline server start` the failure is in the board's log, as an invalid `.factory/config.json` is; `--attach` and `flowline mcp` show it on the terminal.
- A crash mid-step is noticed up to 30 seconds after it happens: that is how long the owner's heartbeat is trusted for.
- A live process whose event loop is blocked for more than 30 seconds would look crashed. Flowline's steps run agents and commands as child processes, so its loop stays free, and taking a run over is never automatic: someone presses Restart.
- Runs written by the Mastra version of Flowline are not read or migrated; a database holding them keeps those rows, and their items must be started again.

## Size

- The build-time size stop offers Carry on or Abandon; splitting off the rest there is not planned.
- ADR, catalog and glossary changes drafted with a plan that is then split into a stack are not carried into the stack.
- If the stack fails to start right after a split, the item is left without a run and must be started again from the board.

## The tester's check

- A check whose trial could not run can still be approved.
- Fix the code goes through a replan, not straight to the coder.
- Runs started at `full` before the tester's check existed have no check and run as `build`.
- The real tester call and an adapter running `$CHECKS` have been tested only with fakes.

## The regression suite

- The PR body does not list which regression checks ran; the card shows them only on the check-failed stop and in the history.
- A run sees the merged checks from its pinned baseline; a check merged after the run started does not run in it.
- A wrong merged check must be fixed or deleted by hand on the base branch; work items cannot edit checks.
- On a retry, the check commit is skipped if an ADR commit or PR already exists: it relies on the earlier attempt.

## A stack's final check

- Checks of members merged into the stack branch are not run again in the final check: only the base's merged checks at the fork point and the stack's own check.
- A crash after the check commit is pushed but before the run saves it makes a retry's push fail (the same corner as the ADR commit).
- The final check takes its adapter from the stack's fork point, so when it stops because the adapter did not report running a check, a fixed adapter on the base branch only reaches it once the base branch is merged into the stack branch; `--baseline` does not move it.
- A fix PR's sub-issue body is not size-guarded: a long failure detail lands in its Why as is.
- Older "n/total" sub-issue titles are not renumbered when a fix PR is appended.
- The board views for the check on the card, the final check and Add a fix PR have not been run in a browser.

## Results handed in

- An agent that submits unreliably shows as a stuck run to retry, a skipped reviewer or a blocking question on the plan, not as a result rescued from its prose: there is no parser behind the schema any more. How reliably agents submit is still unmeasured, per harness.
- A call that submits nothing costs one more call, the retry, before the step applies its rule for a second failure.
- Project code that ran earlier in the same sandbox can write to its `/tmp`; Flowline clears the call's path first and validates what it reads, so stale or planted content can only make a submission fail, which costs the retry.
- Each call that submits costs two more `sbx exec` calls, one to clear the path and one to read what was submitted.
- The submission is the result, so an agent that submits an empty list after writing findings out loses them.
- The history line says a call submitted, submitted nothing or was refused, but does not name which reviewer: a standard round's five calls are a count, not a per-reviewer measurement.
- A stack's design review history says which reviewers were skipped, not, per call, whether one submitted first time or on its retry: a stack has no item records to write per-call lines into.
- The planner's check is judged strictly and the plan leniently: `submit check` refuses an entry `parsePlan` would quietly drop from a draft, until the plan has a schema of its own.
- A run waiting at the `findings` wait across the upgrade that renamed `Reviews.unparsed` to `skipped` runs its four extra code reviewers once more.

## Board

- A board shows one factory only, its own; there is no view of several factories at once. Its API sends no CORS headers, so only the board's own page can read it from a browser.

## Setup

- `flowline setup sandbox` and `setup acceptance` have no templates per stack, and no declared toolchain to derive PATH and the allowlist from: the agent works them out from the repository and a sandbox try proves them. Add a template for a stack the agent keeps getting wrong.
- A host without `sbx` installed shows `Setup: flowline setup` in `flowline status` for ever: the machine step reports what is missing, and no `flowline` command installs it ([how](../get-started/setup.md#1-prepare-a-machine-for-sandboxes-once-per-host)).
- Models are read from the table `flowline pi --list-models` prints. A Pi that formats it differently reads as no usable models, and the step says to sign in rather than that it could not read Pi's output.
- Whether the sign-in step is done is read from Pi's own credential store, never by refreshing a credential or calling a provider, so it says a login is there and not that the account still has quota. Reading it costs a second or so, which `flowline status` pays on every run, and `flowline setup` and `flowline setup models` once or twice as they check whether the step is done.
- Whether the secrets step is done is read by running every declared secret's lookup command, which `flowline status` pays on every run and `flowline setup` more than once: a locked 1Password or libsecret can ask you to unlock it, and a store that hangs holds the command up to the 30-second timeout.
- A declared secret with no value on this machine holds the sandbox step back, proposal included, and not only the template build that needs the value ([how](../get-started/setup.md#3-set-your-repository-up)).
- No setup step runs over MCP: `setup_status` reads the checklist and `try_setup` tries the files, but every step asks you questions and writes `.factory/`, so each one runs in your own terminal.
- The MCP server needs `.factory/config.json` to start, so in a repository without one `setup_status` arrives as a launch failure naming `flowline setup`, not as a checklist of what is left.
- `setup_status` over MCP works out each step as `flowline status` does, so one call reads Pi's credential store and runs each declared secret's lookup command. A locked credential store can prompt on the host, where the agent that asked does not see it.
- `try_setup` over MCP waits for the whole try, which takes minutes. A client that cuts the call off at its tool timeout (`MCP_TOOL_TIMEOUT` in Claude Code) only stops waiting: the try runs to the end in the server, and its sandbox and checkout are left behind only if that server is killed mid-try.
- Two `try_setup` calls run side by side, so the second fails with `Sandbox capacity reached` when `sandbox.maxConcurrent` (1 by default) leaves no room for it; run it again once the first has finished.
- `try_setup` tries this checkout's `.factory/` over the base branch, as the setup commands do, so an uncommitted edit elsewhere in the repository (a setup script kept outside `.factory/`, a lockfile) is not in the try: commit and push it, or the try reads the base branch's copy.

## Agents in sandboxes

- Running Flowline from a development checkout (including `npm install --global .`, which links to it) mounts the whole checkout read-only into agent sandboxes, its `.git` and any `.env` included. Use an installed copy instead, for example to build Flowline with Flowline: `npm pack` and install the packed file.
- A global sbx secret (one `sbx secret ls` shows with scope `(global)`, the default for `sbx secret set` and `set-custom` without `--sandbox`) is shared by sbx with every sandbox, the gates' and other projects' included, outside Flowline's per-sandbox scoping. Flowline sets only sandbox-scoped secrets; remove a global one you don't want agents to use.
- An agent can still change its own sandbox outside the worktree; that only fools its own `check`, not the gates, which run in a fresh sandbox.
- The after-step checks see only files git shows (tracked, or untracked and not ignored) and the records copy: ignored files (`node_modules`, build output), and symlinks among them, are not checked. The gates' `git clean -fdX` deletes them before the gates run.
- A step refused for what it changed leaves the change in the worktree, and every later step of the item fails until it is undone or the item is removed.
- Ignored files put in a worktree by hand (a `.env`, for example) are deleted before each gate run.
- Subscriptions other than Anthropic and Codex get a plain placeholder in the sandbox; their token shapes are untested.
- An API key stored in Pi as a `$VAR` reference counts as a stored credential, so it is not refused, though sbx's service may not see the variable.
- The project's sandbox template is rebuilt when the files `commands.setup` names change, not when a file those scripts load in turn changes.
- A board that starts while a CLI process is mid-way through a stack's tester step, a stack's design review or a `flowline setup` agent can remove that sandbox and its checkout, as it can a gates or acceptance sandbox in use.
- The count of a sandbox's users is per process: working on the same item from the board and the CLI at once could stop its sandbox early.
- Reviewers of the same item run side by side, and one that finishes while another is still starting can stop their shared sandbox between them. The next one starts it again, which fails with `Sandbox capacity reached` when `sandbox.maxConcurrent` (1 by default) leaves no room; press Retry once the other sandboxes are stopped.
- In a stack's standard lane, the design reviewers may spend tokens before the stack tester's sandbox fails on a missing login.
- When `flowline setup update` tries a different kit, the setup agent still runs in the project's current kit.
- The setup agent's sandbox, from the bare kit, has no Node check under Pi: a kit without Node fails with the kit's own error.
- Under Claude Code the setup agent works on the claude image and skips the step that tries kits (`sandbox.kit` is not used), and the proposal it writes is tried on the claude image too.
- Running `scripts/factory.mjs` by hand on the host offers bash there; no Flowline path does this.

## Roles and their prompts

Where a role's prompt, not code, is what holds a rule ([the audit](../notes/configurable-pipeline.md#what-a-customisation-could-break-the-audit)):

- Which review findings block is the reviewer's judgement: the code blocks only `critical` and `high`, and which finding gets which follows the review prompt's rules.
- Whether the change covers every plan step rests on the main reviewer's completeness rule and the coder's own `Unfinished steps:` line; acceptance and your outcome approval back them only in part.
- The tester's assumptions reach the coder as the tester wrote them: nothing checks that they describe what a user sees rather than how the check works.
- Each pack's skill files stay in the worktree and any role can still read them as files; only what each role is told it has changes.
- A skill is found only as `.agents/skills/<name>/SKILL.md`, so a pack that nests skills in subdirectories is not found.
- A harness that discovers `.agents/skills/` in the worktree itself would list every skill to every role again, so its adapter has to turn that discovery off or keep the folder out of its view.

## Harnesses

The harness interface covers both running a role and preparing a sandbox for one, with Pi (the default) and Claude Code behind it ([how](internals.md#how-it-works)).

- **Tested on Linux only.** macOS is untested until someone runs `pnpm run test:live` on a Mac; nothing Mac-specific is expected, since sbx runs the same Linux microVMs and Flowline's mixin carries linux-arm64 Node for Apple silicon.
- **A sandbox built for one harness is noticed only through the `harness` file in its history folder.** Deleting that file makes Flowline assume Pi; a sandbox made before the file existed is assumed to be Pi's, which it is.
- **One harness for every role.** A developer cannot run the planner on one subscription and the coder on another; models still differ per role within the harness.
- **A team cannot require a harness;** each developer's choice is local, in this machine's settings.
- **Under Claude Code the project's `sandbox.kit` is not used.** A team with its own kit has its setup script install that kit's tools on the claude image, on every template build, and a team with Pi and Claude Code developers needs a setup script that works on both the shell kit and the claude image.
- **Flowline's Node mixin carries glibc Node for x64 and arm64 only.** Fine on Docker's claude image (Debian); another architecture fails at `create`.
- **Claude Code sandboxes depend on sbx's `--kit`, marked experimental in sbx 0.55.0.** A change there breaks sandbox creation under Claude Code until Flowline follows; the live test on each bump catches it. Pi does not use it.
- **Under Pi a kit with no Node is still refused,** as before; the mixin works only on v3 kits such as `claude`, and a project's own kit may be v1 or v2.
- **A Claude Code sandbox can reach `deb.debian.org` and `dhi.io`** beside the model's hosts, because the claude kit opens them; Flowline checks the list but does not narrow it. The check reads the rules `sbx policy ls <sandbox> --json` lists for that sandbox and assumes their hosts are in a `resources` (or `resource`) field, with a `:<port>` it removes; when the hosts Flowline itself allowed do not appear among them, creation stops saying Flowline cannot read them.
- **Under Pi, a project kit that opens its own hosts is refused** until they are listed in `sandbox.allowlist`: every harness's sandbox is checked the same way. The default shell kit opens none.
- **A step's stopped reason is in the item's history under both harnesses** ("<harness> stopped the step", with the first line of it); the item then fails as an error.
- **`flowline setup models` asks only about roles whose model cannot run,** under both harnesses: under Pi, roles whose provider has no login on this machine; under Claude Code, roles whose model is not Anthropic's and was replaced by a default. A role whose model runs is changed with `flowline model`.
- **Claude Code with an API key is untested end to end.** The proxy injects a stored key (re-check of 2026-12-19), but whether a real key then works, and which login wins when a machine has both, is unproven.
- **Under Claude Code a non-Anthropic model is replaced by a default,** with one line saying so at the start of the step's output; a team's OpenAI or Mistral choices do not reach a Claude Code developer. A model id with no provider counts as another provider's.
- **Claude Code's model list is Flowline's own,** kept beside the kit's pin; a model Anthropic releases between pins can still be typed in by id but is not offered.
- **Under Claude Code a usage limit stops the step until Retry;** Anthropic fallbacks cover outages only, and the subscription's limit blocks every model at once.
- **Claude Code's cost and turns are not recorded** in an item's history, though its JSON result carries them.
- **Claude Code's reads are not limited to the worktree and `readable`,** as Pi's `authorizeTool` limits them; only what is mounted in the sandbox exists to read, and writes are checked by `guarded()`.
- **The developer's sbx and Anthropic's servers cannot be pinned.** A newer sbx gets a warning, not a refusal, and an `sbx --version` Flowline cannot read or parse refuses nothing; a break there shows first in the live test or in a failing step. The oldest sbx known to work is 0.55.0, which `scripts/install-sbx.sh` installs by default.
- **The credentials check runs by hand,** on a machine with real logins, not in CI.
- **The live test proves each harness on the happy path only;** refusals are `guarded()`'s unit tests, and how reliably agents submit is printed, not measured over many items.
- **The early refusal of writes** (Pi's `authorizeTool` in `scripts/harnesses/pi.mjs`) is Pi's; `guarded()` in `ops.ts` is the guarantee for every harness, whatever runs it.

## Project secrets

- A secret that is not sent as an HTTP request header — a database password, an SSH or signing key, or any credential a program uses itself — cannot be used in a sandbox: sbx's proxy only swaps header values. Tests use fake values.
- The acceptance sandbox has no network, so it never has a project secret, whatever a declaration names.
- Sandboxes have not been run on Windows, so no project secret has reached one there. On macOS one fast-lane item and one keychain secret have been run ([findings](../setup/sandboxes.md#behaviour-checked-on-macos)); the standard lane, a stack, `full` acceptance, GitHub delivery and the `flowline setup` agent steps have not.
- The CI matrix runs `pnpm run check` on `ubuntu-latest` and `macos-latest` only; the Windows runner installs dependencies and probes PowerShell SecretManagement, since the suite's bash fakes cannot run there.
- On Windows only PowerShell SecretManagement is tried; there is no DPAPI path.
- With no credential store on the machine, the fallback file `~/.local/state/flowline/<project>/secrets.env` holds the value in plain text, protected by file permissions alone.
- `flowline secret list` runs each secret's lookup command, so a locked store may prompt for its password.
- A placeholder belongs to one sandbox. If `commands.setup` bakes `$SECRET` into a file while the project's sandbox template is built, that file keeps the deleted template sandbox's placeholder, so every item sandbox built from the template sends a dead string (a 401) until the template is rebuilt. Declaring or changing a secret does not rebuild it.
