# Factory engine

`src/config.ts` resolves the three roots — the installed package, the project (the nearest `.factory/config.json` above the working directory) and this machine's state for that project — and validates the config. `src/fast-lane.ts` drives planning, implementation, checks, reviews, approval, acceptance and delivery; `src/stack.ts` coordinates features that ship as several changes. `src/ops.ts` owns side effects (git, the tracker, task worktrees, Pi, and dispatching project work to sandboxes). `src/sandbox.ts` wraps the `sbx` CLI; `src/project-commands.ts` runs the configured commands inside an item's sandbox; `src/worktree-git.ts` pins host-side git to the checkout's own registration. `src/rules.ts` holds the pure rules: naming, prompts, review parsing, delivery body.

`src/runs.ts` is the common interface for the CLI (`src/cli.ts`) and the board (`src/server.ts`, `src/board.ts`, `src/board/` for the HTML, CSS and browser JavaScript). State lives under `~/.local/state/flowline/<project>/`: the run database, each item's records in `items/<work item>/` (history, check log, the coder's checked-tree hash) and each stack's in `stacks/`. Those sit outside the sandbox mount, so code running in a check cannot rewrite them; agents get them read-only. Nothing here is paid or hosted: Mastra runs in-process.

Run the server with `flowline server start` (a Hono server on loopback that serves the board), and reach a remote one through a private tunnel.

## How it works

- **Input is a work item from the configured tracker.** The GitHub adapter trusts only the token owner's issues and comments, plus logins in `FACTORY_ISSUE_AUTHORS`. The branch and work item are `<id>-<title slug>`, and the item's sandbox is `fx-<work item>`.
- **The planner writes the plan;** you approve it, send it back, or split it into PRs. The coder then works one bounded step per call, and calls its `check` tool (the configured `commands.check`, after `autofix`) before it stops. When that passes it records a hash of the worktree, and the gates skip the same checks if the code still matches.
- **Checks, gates and acceptance all run in sandboxes.** `commands.*` run in the item's own sandbox; acceptance runs in a fresh one created with no network, against the pushed commit and the adapter pinned from the base branch. `sandbox.maxConcurrent` caps how many run at once, which replaces the old shared locks.
- **Decisions are ADRs** in `.factory/docs/adrs/`, read at the run's pinned base-branch commit (the acceptance baseline) and given to the planner, coder and reviewers. Only a human answer becomes one: the human's send-back notes and decisions since the last approved plan go to the planner, which may draft ADRs shown with the plan; the approved drafts stay in the run's state and history, and the draft-PR step commits them after acceptance, alone under `.factory/docs/adrs/`, numbered after the base branch's. `context.md` and `primitives.yaml` (validated with zod, read with YAML's failsafe schema so `0004` stays a string) are read at the same pinned commit: the planner gets both and returns `usesPrimitives` and any `newPrimitives`, which plan approval keeps in the run's state as proposed (`proposedPrimitives`); the coder and code reviewers get both too. Each outcome gate checks every proposed entry against the task's changed files from `inspect` (its `path`, or a file under it, added or modified, not deleted); approving the outcome moves the passing ones to `primitives` and records the dropped ones in the history, and a send-back leaves them proposed. The draft-PR step appends the confirmed entries to the catalog in the ADR commit, which may touch only `.factory/docs/adrs/` and `.factory/docs/primitives.yaml`.
- **Reviewers return JSON findings;** critical and high block, and an unparseable reply waits for `flowline findings`. The standard lane adds plan reviewers and `skills.codeReviewers`.
- **One approval covers the outcome,** bound to a fingerprint of the tested files computed on the host; if anything changes while the gate waits, it asks again. Sensitive files (`paths.sensitive`) are listed there.
- **Friction is recorded, never acted on.** The lane counts check rounds and failures, sandbox-blocked hosts (from the failed command), plan revisions, planner questions, send-backs, review rounds, errors, retries and the time each human gate waited (`waitingSince` in the gate's payload), and parses the `Friction:` lines every planner, coder and reviewer reply ends with (`parseFriction`). Both go to `items/<work item>/friction.json`, which outlives the worktree like the history. The board shows it on the card and across items (`/board/friction`); an entry becomes a work item (`tracker create`) or, for Flowline's own friction, an issue on its repository (`gh issue create`, text stripped by `flowlineIssue`) only on a click.
- **Errors wait instead of failing.** A step that throws waits as `error`: fix the cause and `flowline retry`, or use **Recreate sandbox** on the card when the sandbox is the problem. Pauses are files in the state directory's `paused/`, so they survive a restart.
- **Models per role** come from `.factory/config.json` (or built-in defaults). Ordered fallbacks handle configured provider limits and outages; model calls run on the host, so a sandbox never holds credentials.

## Limits

- **Approving is not a security boundary.** An agent that reached the worker could resume a run itself; keeping agents in sandboxes is what stops that. The real gates are the delivered change and you merging it.
- **Stacks don't merge the base branch into their branch** between members, and the stack as a whole gets no acceptance run of its own; each member is tested on its own branch.

## Check

```sh
pnpm run check   # type check plus tests: the whole lane with fake side effects, resumed in a fresh process per command
```
