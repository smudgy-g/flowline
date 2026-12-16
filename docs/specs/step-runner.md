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
