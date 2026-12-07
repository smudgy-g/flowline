# Known limits

What the built features don't do yet, or do with a known corner. [What's not built at all](roadmap.md).

## The planner checks a given plan

- Approve still works while blocking questions are open: they are shown in red, and approving anyway is your call.
- Every drafted plan costs one extra planner call for the check.
- After approval, a replan (for example after a UAT failure) drafts a plan, even when the item gave one.
- A plan sent with the MCP's `revise_plan` goes to approval without the planner's check (only a step editing `paths.protected` is refused).
- A follow-up plan review that raises something new is only forbidden by its prompt, not filtered.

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
- A fix PR's sub-issue body is not size-guarded: a long failure detail lands in its Why as is.
- Older "n/total" sub-issue titles are not renumbered when a fix PR is appended.
- The board views for the check on the card, the final check and Add a fix PR have not been run in a browser.

## Setup

- `flowline setup sandbox` and `setup acceptance` have no templates per stack, and no declared toolchain to derive PATH and the allowlist from: the agent works them out from the repository and a sandbox try proves them. Add a template for a stack the agent keeps getting wrong.

## Agents in sandboxes

- Running Flowline from a development checkout (including `npm install --global .`, which links to it) mounts the whole checkout read-only into agent sandboxes, its `.git` and any `.env` included. Use an installed copy instead, for example to build Flowline with Flowline: `npm pack` and install the packed file.
- A global sbx secret (one `sbx secret ls` shows with scope `(global)`, the default for `sbx secret set` and `set-custom` without `--sandbox`) is shared by sbx with every sandbox, the gates' and other projects' included, outside Flowline's per-sandbox scoping. Flowline sets only sandbox-scoped secrets; remove a global one you don't want agents to use.
