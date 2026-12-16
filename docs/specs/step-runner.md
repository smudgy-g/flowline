# A small step runner in place of Mastra

This spec is deleted once built; its content moves into the user docs and [limits.md](../limits.md).

## What and why

Flowline uses only Mastra's workflows (steps in order, a wait for a human that resumes after a restart), its storage for run snapshots and its API route registry, about 107 MB of dependencies. A runner of a few hundred lines replaces it, with no change in behaviour, keeping the step code and the `runs.ts` functions the tests drive (`createFactory`, `start`, `resume`, `view`). [Roadmap](../roadmap.md#next), [direction](../configurable-pipeline.md).

## Decided

- **Two slices, the routes first** (2026-12-16): the board's routes become plain Hono routes and `@mastra/core/server` goes, on its own, before the runner. No change in behaviour; the board tests are its acceptance test.
- **One file per workflow, steps written in it** (2026-12-16): `steps/lane.yaml` and `steps/stack.yaml` in the package each give a workflow's steps in order, loops included, with each step's column, label and waits beside it, so the file reads top to bottom as the board will show it. This reverses the decision of 2026-12-15 (one file per step): most steps have nothing but a column and a label, and a file each, plus a separate order, made thin files that repeated each other. The descriptors slice's eleven files become these two, and its loader and coverage test change with them.
- **Only Flowline's own files are read** (2026-12-16): a project's flow waits for [stage 2](../configurable-pipeline.md#configuration-opens-in-stages), because steps share `LaneState` and cannot be reordered safely until they declare what they read and return, and because replacing the flow would open stage 3 early.
- **No defaults** (2026-12-16): every step states its `column` and `label`, in both files, so every line is what the board shows and nothing is implied.
- **The stack's steps are named for what they do** (2026-12-16): `stack-intake`, `setup`, `members` and `stack-pr` in `stack.ts` become `intake`, `create-items` (creates each PR's work item), `build-prs` (builds those PRs one at a time) and `open-pr` (opens the stack's pull request). A step id is unique within its workflow, so the stack's `intake` needs no prefix.
- **The loops keep their names from code, `build` and `delivery`** (2026-12-16), named for what is inside them, not for when they end, since that depends on the project's config. `build` is one build round: code, test, review, your OK. `delivery` is one go at delivering the change, from setting up to acceptance: it runs again only when acceptance fails, and once when acceptance is `off`. Each loop's comment in the file says so.
- **A loop's stop condition stays in the runner's code, keyed by the loop's name** (2026-12-16): `build` stops when its last step returned `approved`, `delivery` when it returned `accepted`. A test checks that every loop in the files has a condition. `uatPassed` is renamed `accepted` (in `Delivery`, `intake` and `uat`), because UAT is not every project's word; acceptance is Flowline's, and with acceptance `off` the change is accepted on the first round.
- **A step log** (2026-12-16): an append-only row per step boundary (run, step, status, time, payload) in the run database; `view()` is built from it, so it is the record, not a second copy, and a run's whole history can be read with any SQLite tool.
- **The store is `@libsql/client`** (2026-12-16), kept as a direct dependency when `@mastra/libsql` goes: not experimental (`node:sqlite` still warns on every run), ready-made per-platform binaries with nothing to compile (unlike `better-sqlite3`), already what writes `factory.db` today, and the same code reaches a remote libSQL database by URL if Flowline is ever hosted. Speed is not a concern for one row per step boundary.
- **A run has an owner** (2026-12-16): the process driving a run records its process id on it. Another process is refused while that owner is alive ("item 12 is running in process 4182"); when it is dead, the run is shown as crashed mid-step and `flowline restart` may take it over. Today nothing tells a crashed run from a running one, and `restart` can start a second driver beside a live one.
- **Persistence sits behind an interface** (2026-12-16): load, save and list, so [the octopus model](../roadmap.md#the-octopus-model) can put the same steps on another store.
- **No migration** (2026-12-16): runs in Mastra's format in `factory.db` are not read.
- **No OpenTelemetry in this slice** (2026-12-16). Watching a running agent from inside its step is a roadmap idea of its own.
- **The steps run as they do under Mastra** (2026-12-16): `guardedStep` stops making a Mastra step and hands the runner the step's id and function; the runner builds the same `Ctx` (`state`, `setState`, `suspend`, `resumeData`, `suspendData`, `paused`). A step that waits calls `suspend` and returns; when answered, or after a crash mid-step, it runs again from the top with the answer and what it asked. The step bodies change only for the `accepted` rename.
- **Acceptance** (2026-12-16): the existing `fast-lane.test.ts` and `stack.test.ts` pass unchanged apart from the rename, through `createFactory`, `start`, `resume`, `view`, `restart`, `forget` and `list`; new tests pin each step boundary (a wait and its resume across a restart of the process, a crash mid-step taken over by `restart`, a second driver refused while the owner lives) and the step log's rows for a run.
- **The shape** (2026-12-16):

  ```yaml
  # steps/lane.yaml
  steps:
    - step: intake
      column: Plan
      label: Reading the issue

    # One go at delivering the change; again only when acceptance fails, once when it is off.
    - loop: delivery
      steps:
        - step: provision
          column: Plan
          label: Setting up the worktree and sandbox
        - step: plan
          column: Plan
          label: Planning
          waits:
            plan: { ask: Agree a plan }
            plan-approval: { ask: Approve the plan }

        # One build round: code, test, review, your OK; again until you approve the change.
        - loop: build
          steps:
            - step: implement
              column: Code
              label: Coding
              waits:
                size-limit: { ask: Decide on the PR's size }
                cycle-limit: { stuck: Too many build rounds }
                no-change: { stuck: The coder changed nothing }
            - step: test
              column: Tests
              label: Running checks and tests
            - step: review
              column: Review
              label: Reviewing
              waits:
                findings: { stuck: Couldn't read the review }
            - step: outcome
              column: Your OK
              label: Checking the change
              waits:
                outcome-approval: { ask: Approve the change }
                changed: { stuck: Files changed after testing }

        - step: prepare
          column: UAT
          label: Pushing the branch
        - step: uat
          column: UAT
          label: Running UAT
          waits:
            check-approval: { ask: Approve the revised check }
            check-failed: { ask: Fix the code or the check }

    - step: draft-pr
      column: Draft PR
      label: Opening the draft PR
  ```

  ```yaml
  # steps/stack.yaml
  steps:
    - step: intake
      column: Stacks
      label: Working…
    - step: design
      column: Stacks
      label: Working…
      waits:
        design: { ask: Agree the design }
        design-approval: { ask: Approve the design }
    - step: create-items
      column: Stacks
      label: Working…
    - step: build-prs
      column: Stacks
      label: Working…
      waits:
        by-hand: { ask: Do a step by hand }
        final-failed: { ask: The final check failed }
    - step: open-pr
      column: Stacks
      label: Working…
  ```

  - **`step: <id>`** runs the step registered under that id in code, such as `laneStep("intake", …)` in `fast-lane.ts`, once; what it returns is the next entry's input.
  - **`loop: <name>` with `steps`** runs its steps in order and goes round again until the loop's condition in the runner holds. Loops nest.
  - Nothing else: no branches, no parallel steps. What differs between items (a fast or standard lane, a plan given or not) stays inside the steps, as today.
  - Checked with a zod schema at start; a test checks that every step in the files exists in code and every step in code is in a file.

## Building it

Everything a builder needs is here; nothing is passed on separately. Build slice 1, then stop; slice 2 starts once slice 1 is committed.

### Slice 1: the board's routes

- `boardRoutes(factory)` in `src/board.ts` returns a Hono app (`new Hono()`, then `app.get`, `app.post`, … for each of today's routes, same paths, methods and handlers) in place of an array of `registerApiRoute(…)`. The `busy` set and everything else inside `boardRoutes` stay as they are.
- `src/server.ts` mounts it (`app.route("/", boardRoutes(() => factory))`) beside its own `/api/_identity`, and no longer reads `factory.getServer()`.
- `createFactory` in `src/runs.ts` loses its `apiRoutes` parameter, and the Mastra constructor its `server` option; every caller drops the argument (`server.ts`, `cli.ts`, `mcp.ts`, the tests).
- `test/board-friction.test.ts` uses the returned app directly (`app.request(…)`) instead of copying routes onto its own.
- No import of `@mastra/core/server` remains. `@mastra/core` itself stays in `package.json` until slice 2.
- No change in behaviour: every existing test passes, `pnpm run check` is green.
- Docs: no user doc describes the routes as Mastra's (`internals.md` already calls the board a Hono server), so none changes. In this spec, slice 1 is marked built at the top of this section, with its commit. The roadmap entry stays until slice 2.
- Commit: `refactor(board): routes are plain hono, not mastra's registry`.

### Slice 2: the runner

**Files.**

- `src/runner.ts` (new): the runner, the `RunStore` interface and its libSQL implementation. `src/runs.ts` keeps its exported functions and signatures (`createFactory`, `start`, `startStack`, `resume`, `resumable`, `restart`, `view`, `list`, `forget`, `laneState`, `stackState`, `checkOwner`, `runIdFor`, `RunView`, `ResumeData`) and calls the runner instead of Mastra.
- `src/fast-lane.ts` and `src/stack.ts`: `guardedStep` returns `{ id, run }` (the step function with `paused` and the error handling it has today, minus `createStep`); `createFastLane` and `createStack` return a map from step id to that step, instead of a Mastra workflow. The schemas `guardedStep` passes Mastra today (`inputSchema`, `outputSchema`, `stateSchema`, `resumeSchema`, `suspendSchema`) are kept and checked by the runner where Mastra checked them: input on entry, output on return, resume data on resume, the suspend payload on suspend.
- `steps/lane.yaml` and `steps/stack.yaml` (new, content as in *The shape* above); the eleven `steps/<id>.yaml` files are deleted.
- `src/board.ts`: `readSteps` reads the two workflow files with the schema below; `stepOf(id)` becomes `stepOf(workflow, id)`, since ids are unique only within a workflow. The stack card's `stepOf("stack")` (today `board.ts:220`) uses the stack's current step. `mcp.ts`'s `stepOf(v.step)` passes `v.workflow`.
- `package.json`: `@mastra/core` and `@mastra/libsql` removed; `@libsql/client` added at exactly `0.18.0` (decided 2026-12-16: pinned like every other dependency, so an upgrade is a deliberate change through the lockfile and `pnpm run check`). `pnpm-lock.yaml` updated with `pnpm install`.

**The workflow files' schema** (zod, in `board.ts` beside today's `StepFile`, which it replaces), the agreed shape written down; refusing an unknown key and a repeated id is new, and ends today's limit that the last of two same-id files wins.

- The file is `{ steps: Entry[] }`. An `Entry` is a step, `{ step, column, label, waits? }` with today's rules for `column`, `label` and `waits`, or a loop, `{ loop, steps: Entry[] }` with at least one entry.
- Refused at start, naming the file and the problem as `readSteps` does today: a step id twice in one file, a loop name twice in one file, a loop with no condition in the runner, an unknown key.

**The store.**

```ts
interface RunStore {
  load(runId: string): Promise<Run | null>;
  list(): Promise<Run[]>;
  /** Writes the run and, when given, appends the boundary to the step log, in one transaction. `setState` and the heartbeat save without one. */
  save(run: Run, boundary?: Boundary): Promise<void>;
  log(runId: string): Promise<Boundary[]>;
  remove(runId: string): Promise<void>;
}

type Run = {
  runId: string;
  workflow: "lane" | "stack";
  status: "running" | "suspended" | "success" | "failed";
  input: unknown;              // the start's inputData
  state: unknown;              // LaneState or StackState
  at: number[];                // position in the workflow file: index per level, e.g. [1, 2, 0] = delivery, build, implement
  carry: unknown;              // what the step at `at` is given as inputData
  waiting?: { step: string; payload: Waiting };
  result?: unknown;            // the last step's output, once status is success
  error?: string;
  owner?: { pid: number; host: string; since: number; beat: number };
};

type Boundary = {
  runId: string;
  step: string;                // step id, or loop name for loop rows
  status: "started" | "waiting" | "resumed" | "done" | "failed" | "loop-again" | "loop-done";
  at: number;                  // ms since epoch
  payload?: unknown;           // the wait's payload, the step's output, or the error
};
```

- Tables, in `factory.db` (`databaseUrl`, unchanged): `runs` (`run_id` primary key, `workflow`, `status`, `body` JSON of the rest of `Run`, `updated_at`) and `step_log` (`id` integer primary key autoincrement, `run_id`, `step`, `status`, `at`, `payload` JSON), with an index on `step_log(run_id, id)`. Created if missing on first use. No code reads, migrates or drops Mastra's tables (decided 2026-12-16): Flowline has no users but its maintainer, whose own run databases are dealt with by hand when this slice lands.
- **Cleaning up a run deletes its step log** (decided 2026-12-16): `remove` deletes the run and its log rows in one transaction, and `forget` calls it, so the board drops the run entirely as today and the database holds only live runs. A finished item's lasting record is its tracker item, its pull request and its `history.md`, not the log.

**How a run goes,** as Mastra runs it today:

- `start` creates the run at `at: [0]` with `carry` the input, claims the owner, and runs until the run waits, fails or ends. `resume` and `restart` do the same from where the run is. Each returns `view()` afterwards, as today.
- Running a step: append `started`, call its `run(ctx)`, then append `done` with the output and move to the next entry, or `waiting` with the payload when it called `suspend`, or, for a thrown error that `guardedStep` does not catch, `failed` with the message and run status `failed`. `guardedStep` already turns its own errors into a `waiting` of kind `error`, as today.
- The last entry of a loop done: the loop's condition (`build`: `output.approved`, `delivery`: `output.accepted`) true appends `loop-done` and moves past the loop with that output as `carry`; false appends `loop-again` and goes back to the loop's first entry with that output as `carry`.
- `setState` writes `state` to the run at once (no log row), as Mastra persisted it within a step.
- Resume: refused unless the run is `suspended`. Appends `resumed` with the resume data, then reruns the waiting step from the top with `resumeData` and `suspendData` set, through the same `Ctx` handling `guardedStep` has today (a pause resumes as fresh; `retry` clears `suspendData`).
- `stacked` and the hand-over to a stack stay in `runs.ts` exactly as they are.
- The run's status: `running` while a step executes, `suspended` while it waits, `success` after the last entry, `failed` on a thrown error. These are the strings the board, the CLI and the MCP server read today, so none of them change.

**The owner.** Decided 2026-12-16: a heartbeat, not a process id check, because after a reboot (a battery running out) process ids are handed out again and a dead owner could look alive forever.

- `owner` is `{ pid: process.pid, host: os.hostname(), since, beat }`, a field of the run's row in `runs`, set in the same `save` as the `started` or `resumed` row and cleared in the same `save` as the `waiting`, `done` of the last step, or `failed` row. `pid` and `host` are only shown in messages.
- While a step runs, the owner writes `beat` (the time, ms) on the run every 10 seconds. It overwrites the field: no log row, so nothing accumulates.
- Alive means `beat` is less than 30 seconds old.
- `start`, `resume` and `restart` refuse a run whose owner is alive: `Work item 12 is running in process 4182 on <host> since <time>`.
- `view()` of a run with status `running` and an owner that is not alive reports status `crashed`, with `error`: `The process running <step> stopped (process <pid>). Restart takes it over.` `cli.ts`'s "mid-step" check for previews still only refuses `running`.
- **A crashed run is shown on the board with a Restart button, and `flowline restart` does the same from the terminal** (decided 2026-12-16). The card (`card()` and the stack's card in `board.ts`) is `kind: "stuck"`, status `Stopped mid-step`, with the error, and a `Restart` button (`act('restart')` in `src/board/app.js`, laid out like `Retry`). `/api/act/:issue` accepts `action: "restart"` only when the view is `crashed`, with the card's token computed over the view's `step` and `since` (there is no wait to hash), and calls `restart()` in the background as it calls `resume()` today. Any other action on a crashed run, or restart on one that is not crashed, gets today's 409.
- `restart` is refused unless the view says `crashed`, and then reruns the current step from the top with `resumeData` and `suspendData` unset, as Mastra's restart did.
- A crash is noticed up to 30 seconds after it happens. Written in `limits.md`.
- A live process whose event loop is blocked for more than 30 seconds would look crashed. Flowline's steps run agents and commands as child processes, so its loop stays free; and taking a run over is never automatic, only a person pressing Restart. Written in `limits.md`.

**What `view()` reads.** `step` and `since` come from the run's last `started`, `waiting` or `resumed` row in the log (`since` is that row's time); `waiting` from `run.waiting`, as `{ step, ...payload }` today; `prUrl` from `result`; `error` from `run.error`. `RunView` gains nothing but the `crashed` status.

**Renames.**

- `uatPassed` → `accepted`: the `Delivery` schema and every `return { uatPassed: … }` in `fast-lane.ts`, and the tests that read it.
- Stack step ids in `stack.ts`: `stack-intake` → `intake`, `setup` → `create-items`, `members` → `build-prs`, `stack-pr` → `open-pr`; the variables named after them may keep their names. `design` stays.

**Tests.**

- Every existing test passes, changed only for the renames, `stepOf`'s new argument and the step files' new layout.
- `test/steps.test.ts` is rewritten for the workflow files: every step id in a file has a step in code and every step in code is in a file; every loop has a condition in the runner; every wait kind the steps raise (found as the current test finds them) is in that step's `waits` or in `GENERIC_WAITS`; a malformed file is refused with its name and problem.
- `test/runner.test.ts` (new), with fake steps, not the lane, so each boundary is pinned on its own:
  - a step's wait survives a new runner on the same database (a restart of the process) and resumes with `resumeData` and `suspendData`;
  - a loop goes round again on a false condition and leaves on a true one, with the output as the next `carry`;
  - a run left `running` by an owner that is not alive is `crashed`, and `restart` takes it over and finishes it;
  - `start`, `resume` and `restart` are refused while the owner is alive;
  - the step log of one run, start to finish through a wait and a loop, is exactly the expected rows in order;
  - `forget` removes the run and its log.
- `pnpm run check` is green.

**Docs** (in the same commit, per AGENTS.md):

- `internals.md`: how runs work (the runner, the two workflow files, the store and its two tables, the owner, the step log and how to read it with `sqlite3`), replacing what it says about Mastra and about one file per step.
- `limits.md`: a crash noticed only after 30 seconds, a blocked process looking crashed, the stop conditions in code rather than in the files, a project cannot change the flow yet; the step-file limits that no longer apply (`id` not matching the filename) removed.
- `README.md` and any other doc that names Mastra: updated.
- `roadmap.md`: the runner's entry in Next removed; the three-layers table says the small runner is today's lane orchestration. `configurable-pipeline.md`'s order marks the runner built.
- This spec deleted.
- Commit: `feat(runs): a small step runner in place of mastra`, its body the reasoning and the costs accepted (the descriptors' files reworked, a crash noticed only after 30 seconds, no migration of existing runs).
