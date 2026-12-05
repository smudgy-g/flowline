# Spec: ready work items, small PRs and acceptance checks for each item

Status: direction agreed 2026-12-01; build-order slices 1 (stacks use full work items as members), 2, 3 (the size gate), 4, 5, 6, 7 and 8 built. Build order at the end.

**Agreed:** work items arrive as specs and the factory does not invent requirements; about 400 changed lines per PR; automatic splitting, with a setting to change it; a separate tester writes each item's check; acceptance can be switched off, and set differently per lane; checks for each item go into the PR and keep running afterwards, but only when related code changes; two failures of the same check stop the run and ask the human; a failed final check of a stack stops and offers "add a fix PR"; acceptance levels are named "full" (the build and the item's own check), "build only" and "off"; a `flowline check <item>` command, usable by people and agents; a work-item skill, installed into a project with `flowline skills install`; when an item has an implementation plan, the planner never changes it itself: it stops and asks the human about any problem it finds; a given plan is checked by the planner in the fast lane, and by the planner plus the plan reviewers in the standard lane; the automatic review loop keeps its 2 revisions (`MAX_PLAN_REVISIONS`), but the second review only checks whether the first round's problems were fixed and raises nothing new; blocking problems and uncovered edge cases stop the run and ask the human, minor notes are shown without stopping it; an item without acceptance criteria is refused at the start, always: no setting to switch the refusal off until a project needs one (decided 2026-12-03); `flowline check` takes an item id or a file path; the size settings are `"pullRequests": { "maxChangedLines": 400, "split": "auto" }`, with `split` being `auto`, `ask` or `off`; during the build the real changed lines are counted after each coder round, and past 1.2 times the limit (480 lines at 400) the run stops and asks the human: carry on or abandon (decided 2026-12-05: no split at that stop, planning catches oversized work); a split item becomes a stack, shipped to the base branch as one when complete; a single item has one approval before the build, a stack has its overall plan and split approved first and then each member's plan and check, approved together on one card (one stop per member, decided 2026-12-05); regression checks run at every acceptance level except `off` (decided 2026-12-05); split parts stay in order, each waiting for the previous merge, and parts in parallel are not planned (decided 2026-12-05); a check's related code is both the files its PR changed (recorded automatically) and any paths the tester adds, shown with the check; files that rerun every check are listed in the config (`acceptance.runAllWhen`).

## Why

Flowline is for developers who have already thought the work through. A work item should arrive as a small spec — why, outcome, acceptance criteria, scope, and optionally an implementation plan — and the factory's job is to check it, keep each PR small, build it and judge it. Today:

- An item is an Outcome and a Lane. Acceptance criteria are buried in prose, if present.
- The planner always writes the plan, even when the developer already has one.
- A split into several PRs is only ever proposed by plan reviewers; the human must choose it.
- The coder writes both the code and the tests that prove it. Nothing checks the item's criteria independently: acceptance is one project-wide `run.sh` that is not told which item it is judging, so checking an item meant rewriting the adapter on the base branch and `retry --baseline`.
- A stack's members are each accepted on their own; the whole stack never is (`src/stack.ts` header).

## Principles

1. **The developer defines the work; the factory never invents requirements.** An item that is not ready goes back with specific questions.
2. **Small PRs.** About 400 changed lines per PR, enforced before and during the build. Small PRs are easier to review and quicker to merge than big ones, so work over the limit is split rather than delivered whole.
3. **Proof of done is written by someone other than the coder.** A separate tester writes each item's check from its criteria; the coder never sees it.
4. **Approved checks keep working.** Each one joins a regression suite of user-visible behaviour, run when related code changes.
5. **Everything is switchable**, per project and per lane, and skipping acceptance is always visible.

## 1. The work item

Sections (Markdown `###` headings, as the local tracker and the GitHub forms already use):

| Section | Required | Meaning |
| --- | --- | --- |
| Why | yes | context for planner, tester and reviewers |
| Outcome | yes | what is true when done |
| Acceptance | yes (configurable) | the acceptance criteria: a list of observable facts; the tester's check is written from these. The heading the docs' examples already use |
| Out of scope | no | bounds the work and the split |
| Implementation plan | no | numbered steps; when present the factory follows it instead of drafting one |
| Lane | yes | `fast lane` or `standard` |
| Acceptance mode | no | `full`, `build` or `off`; empty means the lane's default |

Changes: `examples/issue-forms/factory.yml` and `factory-stack.yml`, the board's **New item** template, and `rules.ts` parsing (`formSection`). A stack member is a work item too: under `### PRs in order`, a `####` heading (its title, `(by hand)` allowed) over its own `#####` sections. Only Acceptance is required, unless it is by hand; any other section it omits is the stack's. Its sub-item (`memberIssue`) carries its own criteria, never the stack's. A split part (`splitIssue`) still carries the parent's criteria as its share.

**Readiness at intake.** An item without acceptance criteria stops at intake with a comment naming what is missing. It is never guessed.

### Authoring help

- **Built. Skill `flowline-work-item`** (`skills/setup/flowline-work-item/`), for the agent in the developer's terminal, installed into the project's `.claude/skills/` with `flowline skills install`: interviews the developer, reads the code, writes the item in this format and files it through the MCP's `create_item` (or as `.factory/items/` or an issue without it), keeping each PR within the size limit. Replaces the developer's old grill → PRD → issues chain.
- **`flowline check <item>`**: the same readiness check the lane runs (below), on demand, before starting. Prints questions, the size estimate and a proposed split. Read-only.

## 2. The planner checks; it drafts only when there is no plan

**Built.** With an Implementation plan present, the plan step:

1. Checks the plan's claims against the code (the `goldfish-codebase-details` skill) and lists decisions it leaves to the coder (`goldfish-implementation-readiness`) and missing edge cases.
2. Estimates the PR's changed lines (section 3).
3. Either reports **ready**, or waits for the human with **questions**. It does not rewrite the developer's plan; the developer edits the item or answers, then Retry.

Without a plan it drafts one as today, then runs the same checks. The standard lane's plan reviewers keep running in both cases: on a given plan their findings are the human's to answer, never the planner's to fix; on a draft they go back to the planner at most `MAX_PLAN_REVISIONS` (2) times. A review after a revision, or after a given plan is sent back, only checks whether the last round's findings were fixed and raises nothing new.

As built: the check is a read-only planner call with the plan in front of it, replying with `blocking` and `minor` questions plus the estimate, slices and any ADR, catalog and glossary proposals. The plan approval shows the given plan word for word (its tests read "As the plan says."), the blocking questions (or "ready") and the minor notes; `read_item` shows the same. Blocking questions keep the run at the plan approval: the developer corrects the item or answers when sending the plan back, which re-reads the item and checks it again. Approving with a question open is the human's call. A step that edits `paths.protected` is a blocking question. A replan after the plan is approved (a UAT failure) drafts, as without a plan, and the draft waits for approval.

## 3. Size: about 400 changed lines per PR

- `pullRequests.maxChangedLines` (default 400) counts added + removed lines of the change against its base (binary files count 0), excluding ignored globs (defaults: `**/*.lock`, `**/pnpm-lock.yaml`, `**/package-lock.json`, `**/yarn.lock`, `**/go.sum`, `**/__snapshots__/**`, `**/*.snap`; `pullRequests.ignore` replaces them) and, always, files the base branch's `.gitattributes` marks `linguist-generated` (the base's, so a change can't mark its own files generated).
- **Built (3b). Before coding:** the planner estimates the PR's changed lines in its plan (its judgment; the build-time count is the backstop), shown on the plan approval. Over the limit → split (below).
- **Built (3a). During the build:** after each coder round, the real diff is measured and recorded in the history. Past 1.2 × the limit (480 lines at 400), the run stops and asks: Carry on (no more size stops that run) or Abandon. Splitting off the rest at this stop is not planned: planning catches oversized work, and the build-time count is the backstop.

**Built (3b). Splitting** (`pullRequests.split`: `auto` default, `ask`, `off`). The planner proposes vertical slices, each with its own share of the acceptance criteria. With `auto` approving the plan applies the split; with `ask` it is offered for the human to accept (approving builds it whole); with `off` the item is built whole and the build never stops for size (the count is still recorded). The human can still split by hand at the plan approval, as the standard lane's plan reviewers may propose; a line of the human's own gets all of the item's criteria.

**A split item becomes a stack.** Its parts are the stack's members: each a small PR into the stack branch, and the stack ships to the base branch as one when it is complete. A half-built feature therefore never reaches the base branch, which may need to be deployed at any time. This reuses the stack lane (`src/stack.ts`) and replaces the old split of an item into separate items aimed at the base branch. The item's body gains `PRs in order`, its run becomes the stack's, and the plan approved with the split is the stack's design; each member then has its own plan approval, as stack members do. The parts stay in order: each waits for the previous one's merge. A stack member over the limit keeps its first slice and the stack inserts the rest after it.

## 4. Approvals before the build

- **A single item:** one approval. The card shows the checked plan, the acceptance level and the item's check: the criteria as plain-language assertions, the user-visible assumptions it makes, the trial result, and the script (expandable). Approve, send back with a note, or edit the check yourself.
- **A stack (including a split item):** the stack's overall plan and its split into members are approved first. Each member then has its own small plan and check, approved together on one card: one stop per member.

## 5. Acceptance checks for each item

**Built** (slice 5), as described below. As built: the tester writes into `.flowline-check/` in a fresh detached checkout of the item's base (the stack branch for a member), the only path it may write; the check is stored at `<state>/checks/<item>/`, beside the item's records rather than in them, since agents may read those. Its reply gives `assertions` and `assumptions`. The adapter's verdict gains `checks` (`<name>`: `pass`, `fail` or `error` by `run`'s exit code: 0, 1, other), which tells the trial's fail from can't-run and names the check that failed twice. At the plan approval a send-back note goes to the planner (default), the tester or both; editing the check on the card saves it and tries it again. Approving a revised check resets the two-failures count.

Levels: `full` (the project adapter and the tester's check for the item), `build` (the project adapter only: build and run), `off` (no UAT; delivery straight after outcome approval, and the card and PR say "not acceptance-tested"; no acceptance adapter is needed). Defaults per lane in config (`acceptance.fast`, `acceptance.standard`, both `build` by default); an item's `Acceptance mode` section overrides, and a stack member's own mode wins over the stack's. An invalid mode is refused like any other readiness problem.

**Writing the check.** At the `full` level the `tester` role (exists today, unused by the lane; models are already configurable for it) runs in a read-only checkout of the base branch, in parallel with planning. It sees the item's Why, Outcome and Acceptance criteria and the code on the base branch — never the plan's internals, the coder's diff or its tests. It writes:

- the check: a directory with an executable `run`, written for the toolchain the acceptance assets provide (for a web UI, Playwright in the staged browser image), finding elements by role and visible text rather than by implementation;
- `assumptions`: the user-visible facts it relies on that do not exist yet (for example "a toggle labelled Dark mode on /settings").

**Trial on the base branch.** Before approval the check is run offline against the base branch. It must **fail** there (the feature does not exist yet); a check that passes is flagged "already passes on the base branch — it does not test this change", and one that cannot run is reported now, not after the build.

**Pinning and secrecy.** The approved check is stored in the item's records under the state directory (outside the worktree and the repository), with its hash recorded in the run. The coder is given the approved `assumptions` as requirements, in words; never the script.

**Running.** The adapter contract gains `$CHECKS`: a read-only directory of checks to run (this item's, plus the regression checks selected in section 6). The project adapter starts the app as it does now, then runs each `$CHECKS/*/run` with `APP_URL` and the unpacked project path, and folds their results into its one verdict. `flowline setup acceptance`'s starter adapter and skill are updated to do this in their marked section.

**When it fails.** The verdict detail (the failing assertion's message) goes back to the coder, as today. If the **same check fails twice in a row**, the run stops and asks the human: **fix the code** (back to the coder with a note) or **fix the check** (back to the tester; the revised check is re-approved).

## 6. After delivery: the regression suite

**Built** (slice 6), as described below. As built: the check commit comes before any ADR commit and is verified to touch only `.factory/acceptance/checks/<item>/`; the tester's reply may add `covers` globs, shown with the check. Merged checks are read from the run's pinned acceptance commit (the baseline), one directory per item; `covers` holds one path or glob per line, a literal path matching itself. Work items may never change the acceptance inputs or `.factory/acceptance/checks/`, whatever `paths.protected` says. The history and the card name each regression check that ran and why. A regression check failing twice offers Fix the code only: a merged check is approved already, and a wrong one is fixed or deleted on the base branch by hand. `flowline acceptance --all` runs every merged check on the base branch's tip and prints the verdict; it keeps nothing. Selection is one function, `selectRegression`; the final check (section 7) runs every merged check.

When acceptance passes, the factory adds the item's check to the delivered branch as a separate commit, under `.factory/acceptance/checks/<item>/`, with a `covers` file listing the paths the item's PR changed (the tester may add more). The approved-change digest (`prepare` step) covers the coder's change only; the check commit is verified to touch nothing outside that directory. Merging the PR keeps the check; deleting the directory retires it.

**Which regression checks run on a later item** (at every acceptance level except `off`):

1. its own check;
2. every merged check whose `covers` globs match a file the item changed;
3. every merged check when the item changes a file matching `acceptance.runAllWhen` (for example lockfiles, global styles, build config);
4. every merged check in a stack's or split's final check, and on demand with `flowline acceptance --all`.

ponytail: selection by changed paths can miss indirect breakage; recording which files each check actually exercises is the upgrade if it does.

## 7. Stacks and splits: a final check of the whole

**Built** (slice 7), as described below. As built: the final check runs at the stack's acceptance level (its `Acceptance mode`, else its lane's default). At `full` the tester writes the stack's own check from the stack item's Why, Outcome and Acceptance when the design is submitted, tried on the base branch where it must fail, and it is approved with the design on one card (a note can go to the tester alone, or you edit it); a split item's check, approved with the split, is the stack's own. At `build` the final check is the adapter and every merged check; at `off` there is none, and the stack's card and PR say so. It runs offline through the same acceptance run as an item's UAT, on the stack branch's tip, with the acceptance inputs and merged checks from the base commit the stack branch is built on (the base branch is not merged into it). A failure waits with **Add a fix PR** (an optional note) or run it again; the fix PR goes last, titled "Fix the final check", its Why the failure's detail and its Acceptance the whole's criteria when the stack's own check failed, plus one line per failing merged check (or "the project builds and runs" when no check failed). On a pass the stack's check is committed on the commit that passed under `.factory/acceptance/checks/<stack>/`, with `covers` the files the whole stack changed (the members' merged checks aside), and the stack PR opens with the result. The card, the history, the stack PR and `read_item` show the final check: its verdict, whether the stack's own check ran, and every merged check it ran.

The criteria of a stack (including a split item, which becomes one) belong to the whole feature; each member has its own. After the last member, a **final check** runs every criterion of the whole against the finished stack branch, plus the full regression suite. If it fails, the run stops and shows the human the failure, with a one-click **Add a fix PR** that appends a member scoped to that failure. It is not added automatically: a failure only visible in combination is worth a person's look.

## Configuration

```jsonc
"pullRequests": { "maxChangedLines": 400, "split": "auto", "ignore": ["**/*.lock"] },
"acceptance": { "fast": "build", "standard": "build", "runAllWhen": ["**/pnpm-lock.yaml"] }
```

Agreed: `pullRequests` and `acceptance.runAllWhen`. Built: `acceptance.runAllWhen` (globs, default `[]`). Built: each lane's acceptance level sits under `acceptance` (`fast` and `standard`, each `full`, `build` or `off`, both defaulting to `build`). Also agreed: refusing items without criteria is always on (no setting for now); the size count ignores lockfiles and snapshots by default, and `pullRequests.ignore` replaces that list; files `.gitattributes` marks `linguist-generated` are always ignored. Built: `pullRequests` (3a reads `maxChangedLines` and `ignore`).

## Build order (each a shippable slice)

1. **Built. Item format and readiness:** the sections, forms, New item template, parsing, intake refusal without criteria, `flowline check` (criteria present only, at first).
2. **Built. Planner as checker:** given-plan path, codebase and readiness checks, questions instead of rewrites.
3. **Size gate:** estimate, `pullRequests` config, auto-split into a stack with criteria for each member, the build-time count. **3a built:** the config and the build-time count with its Carry on / Abandon wait. **3b built:** the planner's estimate and the split into a stack. Split off the rest at the build-time stop is not planned: the stop offers Carry on / Abandon.
4. **Built. Acceptance levels:** `full`/`build`/`off` per lane and per item; `off` delivers without UAT and says so.
5. **Built. The tester's check:** writing, base-branch trial, the approval card, pinning, `$CHECKS`, two-strikes rule, starter adapter update.
6. **Built. Regression suite:** commit on delivery, `covers`, selection, `runAllWhen`, `flowline acceptance --all`.
7. **Built. Final check for stacks and splits,** with Add a fix PR.
8. **Built. The `flowline-work-item` authoring skill** (`flowline skills install`).

## Open questions

- ~~Should a split part that does not depend on an earlier one start in parallel?~~ Resolved: parts stay in order, each waiting for the previous merge; parts in parallel are not planned for now.
- ~~How is the size estimate made?~~ Resolved: the planner's estimate in its plan, with the build-time count as the backstop.
- ~~Regression checks run at the `build` level too, or only at `full`?~~ Resolved: at every level except `off`.

## Known limits

Slice 2 (the planner checks a given plan):

- Approve still works while blocking questions are open: they are shown in red, and approving anyway is the human's call.
- Every drafted plan costs one extra planner call for the check.
- After approval, a replan (for example after a UAT failure) drafts as before, even when the item gave the plan.
- A plan sent with the MCP's `revise_plan` goes to approval without the check.
- A follow-up plan review that raises something new is only forbidden by its prompt, not filtered.

Slice 3 (size):

- Split off the rest at the size stop is not planned.
- ADR, catalog and glossary changes drafted with a plan that is then split into a stack are not carried into the stack.
- If the stack fails to start right after a split, the item is left without a run and must be started again from the board.

Slice 5 (the tester's check):

- A check whose trial could not run can still be approved.
- Fix the code goes through a replan, not straight to the coder.
- Runs started before slice 5 at `full` have no check and run as `build`.
- README and docs/config.md still describe `paths.tests` as where the tester writes; the lane's tester only writes `.flowline-check/**`.
- The real tester call and an adapter running `$CHECKS` have been tested only with fakes.

Slice 6 (the regression suite):

- The PR body does not list which regression checks ran; the card shows them only on the check-failed stop and in the history.
- A run sees the merged checks from its pinned baseline; a check merged after the run started does not run in it.
- A wrong merged check must be fixed or deleted by hand on the base branch; work items cannot edit checks.
- On a retry, the check commit is skipped if an ADR commit or PR already exists: it relies on the earlier attempt.

Slice 7 (the final check of a stack):

- Checks of members merged into the stack branch are not run again in the final check: only the base's merged checks at the fork point and the stack's own check.
- A crash after the check commit is pushed but before the run saves it makes a retry's push fail (the same corner as the ADR commit).
- A fix PR's sub-issue body is not size-guarded: a long failure detail lands in its Why as is.
- Older "n/total" sub-issue titles are not renumbered when a fix PR is appended.
- The new board views (the check on the card, the final check, Add a fix PR) have not been run in a browser.
