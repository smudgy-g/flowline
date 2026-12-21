# Software factory

This repository is the factory, not its target: it is installed (`npm i -g`) and run inside someone else's repository. Read `README.md` for installation and `WORKFLOW.md` before starting project work. Resolve base, paths, skills, sandbox, tracker and commands from the project's `.factory/config.json`; never infer a specific team or framework.

Target changes belong in a factory-created worktree, never in the project checkout, and every command that runs project code belongs in that work item's sandbox, never on the worker. Ask the human to choose the lane; plan, design and outcome approvals belong to them. A work item does not edit its factory, acceptance adapter or fixtures.

Three roots, never one: the installed package (code, skills, trackers), the project (`.factory/`), and this machine's state (`~/.local/state/flowline/<project>/`, including default task worktrees). Upgrade the factory only between workflow steps. Run `pnpm install --frozen-lockfile` and `pnpm run check` before shipping.

To change Flowline itself, read `docs/contributing.md`: decisions and working rules are written in the docs, never only in an assistant's memory.

## Changing Flowline in this repository

How the maintainer works here, which is not how someone sending a patch has to work.

One agreed slice at a time, from its spec in `docs/specs/`. A subagent builds the slice; a second subagent then reviews the diff against the spec and reports rather than edits, before the next slice starts. The main session briefs both, reads their reports and takes decisions back to the human. Subagents run on the maintainer's Anthropic subscription, Opus unless told otherwise.

Commit by path on `main`, never push, and never amend or rebase what is already pushed: several writers share this checkout. Subject is `type(scope): what changed`, lowercase, in the plain words the docs use; the body carries the reasoning and the cost accepted, since the code has no comments. When a slice is built, fold its spec into the user docs, delete the spec, and remove its entry from `docs/roadmap.md` in the same commit, or the link breaks the moment it lands.

<!-- flowline:start -->
## Flowline

Work in this repository is defined as Flowline work items and run by Flowline: sandbox, checks, review and acceptance. Approvals are the developer's, on the board.

When the developer asks to build, fix or plan something, draft it as a work item. With the `flowline` MCP tools connected: `read_docs` and `read_template` first, then `check_item`, and `create_item` only when the developer says so; `read_item` reads a running item, and `update_item` or `revise_plan` corrects one; never approve. Without them, write the item to a file and run `flowline check <file>`.

Reuse what `.factory/docs/primitives.yaml` lists, follow the ADRs in `.factory/docs/adrs/`, and never edit `.factory/`.
<!-- flowline:end -->
