# A configurable pipeline: the direction

Where Flowline is heading, and the decisions already made about it. Not a plan: the work is broken into small pieces in [the roadmap](../community/roadmap.md#next), each with its own spec, and the rest is revisited once Flowline has run on other kinds of project. What is decided and what is proposed are marked below.

## What and why

Two changes, designed together because each is the other's interface.

**The runner.** Built: `src/runner.ts` walks the steps of `steps/lane.yaml` or `steps/stack.yaml`, with a run's position, state, step log and owner in `factory.db` behind a store interface ([how](../reference/internals.md#how-it-works)). It replaced Mastra's workflows, storage and route registry, about 107 MB of dependencies, with no change in behaviour: the step code and the `runs.ts` functions the tests drive (`createFactory`, `start`, `resume`, `view`) are the same.

**Every step in one shape.** Steps already share a calling convention: each lane step goes through `guardedStep` (`fast-lane.ts`) with the same context (`inputData`, `state`, `setState`, `resumeData`, `suspendData`, `suspend`, `paused`), and every human wait is `Waiting`, `{ kind, message, … }`. What they do not share is a description. Four things stop a project adding a step today, and would stop Flowline adding one cheaply:

1. **The order is Flowline's own file.** `steps/lane.yaml` gives the steps in order with their loops, and only Flowline's files are read: a project has no point to insert a step at, and `after` (below) is still to be designed.
2. **One shared state.** `LaneState` has about 30 fields, and steps talk by writing fields a later step happens to read (`fast-lane.ts` touches `state.` over 200 times). A new step cannot know what it may read or write.
3. **The board knows each step by name.** Its column, label and waits are now in the workflow's file ([how](../reference/internals.md#how-it-works)), but `Resume` in `fast-lane.ts` (every step's possible answers: `fix`, `split`, `checkFiles`, …) is still code.
4. **The core steps are real logic.** `plan` is about 400 lines (a given plan, splits, ADRs, catalog and glossary changes), `uat` has revision loops, and `provision`, `prepare` and `draft-pr` make no agent call. They stay code.

What prompted it: a security review a project wants to add without changing Flowline.

## Product direction: an opinionated factory on a configurable runner

Decided 2026-12-14. Flowline is two things, and keeps them apart:

- **Inside, a configurable runner.** Every step, the core ones too, is described in one shape, so steps, roles, prompts, skills and gates can be configured. The same idea as factories defined as code elsewhere (Warp's [Open Factory Spec](https://www.warp.dev/open-source/open-factory-spec) has agents, workflows, automations, governance and evaluation in a `factory.yaml`); Flowline borrows the ideas, not the format, which is an early draft.
- **Outside, the opinionated factory.** What ships, is documented, tested end to end and promised is Flowline's own pipeline: small PRs, a human approving the plan and the outcome, independent review, acceptance tested from outside. Its opinions are why it exists beside the configurable platforms; configuration makes them adaptable, not optional by default.

Why not a configurable runner first: it would compete with funded platforms on their ground, configurable products tend toward weak defaults, a guarantee that depends on the config is hard to promise, and every option is schema, validation, versioning and docs for one maintainer. And with one user so far, where teams really differ is a guess: a public config format is hard to change once projects depend on it.

### Configuration opens in stages

In the order people need it, each only once the one before has users:

1. Skills and a prompt addition per role: cheap, low-risk, and what almost every project wants.
2. Added steps, the security review first.
3. Changing or removing what is opinion (a gate, a reviewer, the severity rules), always labelled.

## Principle: a safe floor, opinionated defaults, the rest is yours

Written into the [README](../../README.md#principles). Two kinds of rule, which the earlier "fixed core" mixed up:

**The safe floor is code and never configurable.** It protects the developer's repository and machine, not Flowline's opinions, and nobody gains from turning it off:

- **Every step, an added one too, runs in a sandbox**, without real secrets, and has its write scope checked by `guarded()` after each call.
- **Flowline never merges.** A person merges the pull request.
- **The factory's own config is read from the base branch**, pinned like the acceptance adapter, so a work item cannot add, weaken or customise a step or role in its own run. `.factory/**` stays protected.
- **The run's records** (history, checks, baselines) are never an agent's to change.
- **Honest labelling.** The card and the pull request say what ran and what did not, and every departure from the default pipeline.

**Opinions are Flowline's defaults, and configurable in the order above:** which gates exist, the role prompts and the review severity rules, which reviewers run, the tester and acceptance, the size limit, the roles and the steps. The defaults are the product: the pipeline that is tested and documented. A project that changes them gets what it configured, shown on the card and the pull request ("Flowline's default pipeline", or what differs: "plan approval off", "review severity changed", "added: security"), as acceptance `off` is shown today.

Some rules hold for the default pipeline and for any step a project adds, because breaking them makes a run's own records wrong rather than weaker:

- **Nothing changes the code after the last review and outcome approval.** A step that writes code sits before test and review.
- **Independence is enforced by what a role is given, not by its prompt.** The tester sees only Why, Outcome and Acceptance, and review is cold. A prompt addition can tell a reviewer to look harder; it cannot give it the plan.

## Decided

- Flowline is an opinionated factory on a configurable runner ([above](#product-direction-an-opinionated-factory-on-a-configurable-runner)); configuration opens in the order above.
- The safe floor is code and never configurable; opinions are defaults, and every departure from them is shown on the card and the pull request.
- Every step, the core ones included, is described in the same YAML shape.
- A project can add steps through config.
- Of a core step, parts are customisable first, such as a role's skills and an addition to its prompt ([below](#customising-a-role)).
- The step shape is part of this spec, not a later one: the runner's step interface is the shape.

## Proposed

Nothing here is decided until it moves up.

### One descriptor per step

Flowline's core steps ship as YAML in the package, one file per workflow (`steps/lane.yaml`, `steps/stack.yaml`); a project's added steps would live in `.factory/steps/<id>.yaml`, one file each. The fields:

| Field | What it says |
| --- | --- |
| `id`, `label`, `column` | The step's name, what the card says while it runs and its board column. Built. |
| `after` | Where it goes: after which step. Core steps place themselves the same way. |
| `lanes` | Which lanes it runs in (`fast`, `standard`). |
| `reads` | What it is given: the item, the plan, the diff, or other steps' outputs by id. Nothing else reaches it. |
| `kind` | `builtin` (code in Flowline, by name: how the core steps run), `agent` (a role: prompt, skills, tools, write scope, output schema, as in the [harness contract](../community/roadmap.md#bring-your-own-agent-harness)), or `command` (JSON in and out, like the tracker and acceptance adapters). |
| `output` | The schema of what it hands back, validated. |
| `waits` | The kinds of human wait it may raise, each with its question and its answers. The questions are built; the answers, the step-specific parts of `Resume`, are not, so a new wait does not get its buttons from here yet. |
| `feeds` | What its output does later: shown on the card, passed to a named step, or treated as findings for the coder like review's. |

**One result.** A step returns `done` with its output (checked against `output`), `waiting` with a kind from its `waits` and a message, or `failed` with why, and a line for the item's history. Each step's output is stored under its own id, `steps.<id>`, beside the run's own state, rather than in fields shared with other steps.

### Customising a role

- **Open first:** skills per role, an addition to a role's prompt, and the agent and model for the role. Skills per role are half there already: `skills.packs`, `skills.coder.always` and `skills.coder.areas` for the coder, `skills.codeReviewers` for extra reviewers ([skills](../../skills/README.md)). The descriptor gathers them in one place per role, and adds the prompt addition, which does not exist yet.
- **Not reachable by a customisation:** a role's inputs (`reads`), its write scope, its waits, its place and the guarded tools. Those change only through the third stage of opening configuration, and the floor never.
- **Doers and judges.** A role that does the work (planner, breakdown, coder) takes skills and prompt additions straight into its own call: other roles judge its output anyway. A role that judges (code review, plan review, design review, the tester) keeps Flowline's prompt untouched, and a project's skills and additions run beside it as **an extra reviewer in its own call**, as `skills.codeReviewers` already does ("report only what that skill looks for"). That keeps Flowline's severity rules and completeness check out of reach of a customisation, in code rather than in a prompt's precedence. Changing the judges themselves is the third stage, and labelled.
- **Flowline's prompt comes first** in a doer's call, the addition after it in its own marked section, with Flowline's text saying it takes precedence, as the coder's prompt already does for comments ("This overrides any skill that asks for comments"). A convention the model mostly follows, not a guarantee.
- **Output still has to fit.** A customisation that changes how a role answers is caught by the role's output schema (`submit` validates it) or by the prose parser failing: the step fails visibly, it does not quietly lose findings.
- **Shown, not hidden.** The card and the pull request say which skills, prompt additions and models each role ran with.
- **Per role, not shared.** Every pack is copied to each worktree's `.agents/skills/`, and each role is shown only its own: the ones its prompt names, plus for the coder `skills.coder.always` and the matching `skills.coder.areas`, with the extra code reviewers in `skills.codeReviewers` each seeing only their own skill.
- **A size cap.** Skills and additions are context for every call of that role; a cap, or a warning, keeps a large pack from crowding out the item.

### What a customisation could break: the audit

Each guarantee, and whether code or only a prompt holds it, from `rules.ts`, `fast-lane.ts`, `ops.ts` and `skills/core` (2026-12-14). Only a prompt means a skill or a prompt addition could undo it. Current ones are also in [limits.md](../reference/limits.md#roles-and-their-prompts).

| Guarantee | Held by | Kind | What to do |
| --- | --- | --- | --- |
| Each role's write scope; planner, breakdown and reviewers write nothing; the records are untouchable | Code: `refusedChanges` after every call (`guarded()`) | Floor | Nothing |
| Protected paths | Code: the coder's change is inspected; `protectedEdit` refuses a plan step that edits one | Floor | Nothing |
| The tester sees no plan, change or history | Code: its own detached checkout of the base branch; writes only to the check folder | Default, kept for added steps | Nothing |
| The coder never sees the acceptance script | Code: only the check's assumptions reach it | Default | Nothing |
| A given plan is not rewritten | Code: in check mode the reply is parsed into questions only | Default | Nothing |
| Splits, drafted ADRs and plan conflicts are the human's | Code: shown at the approval gate; ADRs dropped when no human answered | Default | Nothing |
| Cold, independent review and plan review | Code: each reviewer is a fresh read-only call with the inputs Flowline gives (`PLAN_REVIEWERS`, `DESIGN_REVIEWERS`) | Default | Nothing |
| The size limit; the check fails on the base branch first | Code: measured each round; the trial run | Default | Nothing |
| **What blocks in review** | Prompt: the code blocks only `critical` and `high`; which finding gets which is `reviewPrompt`'s rules (beyond the plan is at most `medium`, a conflict is never critical, undoing the last round's fix is not blocking) | Default | Doers and judges: customisations run as extra reviewers, so Flowline's reviewer keeps its rules |
| **The change does the whole plan** | Prompt: the main reviewer's completeness rule and the coder's own `Unfinished steps:` line; acceptance and outcome approval back them in part | Default | As above for the reviewer; a code check of plan steps against the diff is worth trying |
| **The tester's assumptions describe what a user sees, not how the check works** | Prompt: only assumptions reach the coder, but their content is the tester's | Default | Tester customisations as an extra section in its own call; name it as a limit |
| The planner keeps scope narrow and does not answer its own questions | Prompt, backed by plan approval and the size limit | Default | Name it; low risk |
| The tester finds elements by visible text; the breakdown adds nothing; no code comments | Prompt, backed by review and the tester's isolation | Default | Quality, not a guarantee |

Not a Flowline guarantee, despite its wording: `goldfish-review`'s "pass nothing from the interview" is for the developer's own agent when planning; no run uses it.

Found on the way: the coder's skills by area, the `check` tool and the role's prompt building now live in `scripts/role-tools.mjs` and `src/roles.ts`, with only the early refusal of writes still Pi's (`authorizeTool` in `scripts/harnesses/pi.mjs`). `guarded()` in `ops.ts` checks every role's writes afterwards, whatever harness runs it.

### The security review, as an added step

```yaml
id: security
label: Checking security
column: Review
after: review
lanes: [standard]
kind: agent
role:
  prompt: prompts/security.md
  skills: [security-review]
  writeScope: []
output: findings
reads: [item, plan, diff]
feeds: findings
```

Read-only, inside the build loop after review: its blocking findings go back to the coder as review's do, and the outcome gate shows them.

### Steps over MCP, for the developer's own agent

`flowline mcp` ([MCP for your own agent](../integrations/mcp.md)) gains tools to read and change a project's steps, so the agent a developer already uses can write the security review above from a sentence:

| Tool | Arguments | What it does |
| --- | --- | --- |
| `read_steps` | `id`? | The lane as it runs: every step in order, core and added, each with its descriptor and where it came from (Flowline's or `.factory/steps/`); with `id`, that step's descriptor and prompt. Read-only. |
| `check_step` | `descriptor`, `prompt`? | Valid, or each problem: an unknown field, a place that does not exist, a `reads` the step may not have, a write scope or place that breaks [the floor](#principle-a-safe-floor-opinionated-defaults-the-rest-is-yours), or a change not yet open. Read-only, as `check_item` is for items. |
| `create_step` | `descriptor`, `prompt`? | Writes `.factory/steps/<id>.yaml` (and its prompt) after the same check; refused, with nothing written, when the check fails or the id is taken. |
| `update_step` | `id`, `descriptor`?, `prompt`? | Changes an added step, or what is open of a core one (prompt additions, skills, agent and model), after the same check. |
| `remove_step` | `id` | Removes an added step's files. A core step is refused until the third stage; what is optional is turned off in config, where the card and PR say so. |

They follow the rules the step files already have. The tools write files in the project's checkout, never in a task worktree, and nothing reaches a run until those files are committed and merged to the base branch, where runs read them: a change to steps is reviewed like any other code. The result says so, and names the files written. The server's description changes from "it changes nothing else" to say steps are the one other thing it writes.

### The runner

Built, as the roadmap described it: one run per work item, a run that survives a restart, a view that says which step is running, waiting or failed, since when, what it waits for and why it failed; an append-only row per step boundary (run, step, status, time, payload) in the same SQLite file, readable without Flowline; persistence behind a store interface. An OpenTelemetry span per step is still only an idea: watching a running agent from inside its step is work of its own.

### The order, in small pieces

Each piece is its own item in [the roadmap's Next](../community/roadmap.md#next), with a short spec, and is useful whether or not the later ones happen:

1. Review findings handed in, not parsed: the first step of the harness contract. Built ([how](../reference/internals.md#how-it-works)); whether agents reliably hand in a structured result is still to be measured.
2. Core steps described in files: the board reads them in place of `STEPS`, `ASKS` and `STUCK`. Built ([how](../reference/internals.md#how-it-works)).
3. The small step runner in place of Mastra, behaviour unchanged, each step boundary pinned by a test. Built ([how](../reference/internals.md#how-it-works)).
4. [Flowline on other kinds of project](../specs/other-projects.md), to learn where projects really differ before designing for it.

After those, and only as evidence asks for them: each step's output under its own id, prompt additions per role with the judges' customisations as extra reviewers, added steps (the security review first), and steps over MCP.

## Decisions to make

1. **How the flow's shape is written.** Answered for Flowline's own steps by the [step runner](../reference/internals.md#how-it-works): the lane and the stack are each one file, steps in order with their loops, and each loop's stop condition stays in code. Open for added steps: `after` places one in Flowline's lane from its own file, and whether it may sit inside a loop.
2. **May an added step write files?** Read-only is the safe start. Writing steps would have to sit before test and review, with a write scope of their own.
3. **How `feeds` works.** A fixed list (card, a named step's prompt, findings) or something more general.
4. **May an added step raise its own human wait?** If so, its question and answers come from `waits`; if not, an added step can only report.
5. **`command` steps now, or `agent` first?** The tracker and acceptance adapters show the `command` shape works; the security review needs `agent`.
6. **Where the MCP step tools write.** Straight into the checkout's `.factory/steps/` for the developer to commit (as proposed), or as a work item or branch of their own, so a change to steps goes through the factory like any other change.
7. **When the third stage opens**, and what of the judges it opens: removing a gate, changing severity rules, replacing a reviewer's prompt.

## Open

- What a project's own runs look like on the board when its step files change between runs: a run keeps the step files of the commit it was pinned to, as acceptance does.
- Whether core descriptors are worth a schema version, so a project's added steps can say which Flowline they were written for.
- How the card and the pull request word a departure from the default pipeline, so it is read and not skimmed.
