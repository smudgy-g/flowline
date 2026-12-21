# Software factory

This repository is the factory, not its target: it is installed (`npm i -g`) and run inside someone else's repository. Read `README.md` for installation and `WORKFLOW.md` before starting project work. Resolve base, paths, skills, sandbox, tracker and commands from the project's `.factory/config.json`; never infer a specific team or framework.

Target changes belong in a factory-created worktree, never in the project checkout, and every command that runs project code belongs in that work item's sandbox, never on the worker. Ask the human to choose the lane; plan, design and outcome approvals belong to them. A work item does not edit its factory, acceptance adapter or fixtures.

Three roots, never one: the installed package (code, skills, trackers), the project (`.factory/`), and this machine's state (`~/.local/state/flowline/<project>/`, including default task worktrees). Upgrade the factory only between workflow steps. Run `pnpm install --frozen-lockfile` and `pnpm run check` before shipping.

To change Flowline itself, read `docs/community/contributing.md`: decisions and working rules are written in the docs, never only in an assistant's memory.

## Changing Flowline in this repository

How the maintainer works here, which is not how someone sending a patch has to work.

One agreed change at a time. Decisions are worked out in conversation, written into a spec in `docs/specs/` when they need one, then filed as a Flowline work item or stack that names the spec. Flowline plans, builds, reviews and accepts it; the main session drafts items, reads runs and takes decisions back to the human, who approves on the board. A change that is built folds its spec into the user docs, deletes the spec and removes its entry from `docs/community/roadmap.md`, so the item says so in its Acceptance. `.factory/` changes only when the human asks.

Commit by path on `main`, never push, and never amend or rebase what is already pushed: several writers share this checkout. Subject is `type(scope): what changed`, lowercase, in the plain words the docs use; the body carries the reasoning and the cost accepted, since the code has no comments. These rules are for changes made by hand.

<!-- flowline:start -->

## Flowline

Work in this repository is defined as Flowline work items and run by Flowline: sandbox, checks, review and acceptance. Approvals are the developer's, on the board.

When the developer asks to build, fix or plan something, draft it as a work item. With the `flowline` MCP tools connected: `read_docs` and `read_template` first, then `check_item`, and `create_item` only when the developer says so; `read_item` reads a running item, and `update_item` or `revise_plan` corrects one; never approve. Without them, write the item to a file and run `flowline check <file>`.

Reuse what `.factory/docs/primitives.yaml` lists, follow the ADRs in `.factory/docs/adrs/`, and never edit `.factory/`.
<!-- flowline:end -->
