# Flowline software factory

Turn a work item into a reviewed, acceptance-tested change on the branch your team chooses, through an agreed plan, a coder, project checks, cold review, your approval and black-box acceptance. The board shows every stage and the human gates.

## Principles

- **Small PRs.** Each work item should be one PR of about 400 changed lines. Small PRs are easier to review and quicker to merge than big ones; bigger work becomes several items or a stack, and an item the planner estimates over the limit is split into a stack (`pullRequests.split`).
- **The developer defines the work.** An item is a small spec: why, outcome, observable acceptance criteria and optionally an implementation plan, which the planner checks and asks you about but never rewrites. The factory builds and judges considered work; it does not invent requirements from a vague request.
- **A safe floor, opinionated defaults, the rest is yours.** Some things are never configurable, because they protect your repository and machine: every agent works in a sandbox, without real secrets, within its write scope; Flowline never merges; its own config is read from the base branch, so a work item can't change its own pipeline; and the card and the PR say honestly what ran. Flowline's pipeline (small PRs, your approval of the plan and the outcome, independent review, acceptance tested from outside) is the default, the one that is tested and documented, and you can shape it to your project, starting with the skills and prompts per role and, once [steps share one shape](docs/notes/configurable-pipeline.md), steps of your own. Every departure from the default is shown on the card and the PR.

## Install

Install it once on a host with Docker Sandboxes and Node ([host setup](docs/get-started/setup.md#1-prepare-a-machine-for-sandboxes-once-per-host)); Flowline brings its own Pi. Then run it in a repository you have checked out. Until the package is published, run `pnpm install && pnpm run build && npm install --global .` from a Flowline checkout instead (rebuild after pulling; the global install links to `dist/`).

```sh
npm i -g flowline
cd ~/code/your-project
flowline setup        # writes .factory/, checks your machine and origin, then offers the five steps below
flowline setup models # signs you in to the providers the models in effect use, and picks a model per role
flowline setup secrets  # asks for each secret .factory/config.json declares that has no value on this machine
flowline setup sandbox  # an agent proposes the sandbox toolchain and checks, tried in a sandbox before writing
flowline setup acceptance  # the same for offline acceptance: staged assets and a starter adapter
flowline setup docs   # an agent proposes the primitives catalog and glossary (context.yaml) that every agent reads
flowline setup update # after upgrading Flowline: lists what is out of date and re-runs only those steps
flowline server start  # serves the board in the background; prints its URL (first free port from 4111); --attach keeps it in this terminal
flowline server stop   # stops only this project's server
flowline check <item>  # is a work item (id or file) ready to start? names what is missing
flowline check docs   # catalog paths and ADR links in .factory/docs/ that no longer resolve or are superseded
flowline mcp          # MCP server on stdio for your own agent: docs, templates, check, create, read and correct items, revise a plan (docs/integrations/mcp.md)
flowline skills install  # adds the work-item skill to .claude/skills, so your agent knows the flow (commit it)
```

Each work item runs in **its own Docker Sandbox** (`sbx`): a microVM with its own kernel and Docker engine. The factory itself — board, run database, git and credentials — stays on your machine; the planner, coder and reviewers run in the item's sandbox, with Flowline's install, the project's `.git` and the item's records mounted read-only, and the tester, a stack's design reviewers and the setup agent each run in a sandbox of their own. Every command that executes project code (install, fixes, checks, tests, preview, acceptance) runs inside the item's sandbox, so agent-written code never runs on your host and one work item cannot touch another.

Start with [the config and first-work-item guide](docs/get-started/config.md); [the full setup walkthrough](docs/get-started/setup.md) covers the machine, acceptance adapter and troubleshooting; [MCP for your own agent](docs/integrations/mcp.md) lets the agent you already use read the project's docs, file work items, and read or correct them while they run. [What's planned](docs/community/roadmap.md); [known limits](docs/reference/limits.md).

## What lives where

|  |  |
| --- | --- |
| **The package** | the factory's code, skill packs, tracker adapters. Installed once. |
| **`.factory/` in your repo** | `config.json`, the acceptance adapter, work items with the local tracker, and what agents know (`docs/`: decisions, terms, building blocks). Committed and reviewed like any other code. |
| **`~/.local/state/flowline/<project>/`** | the run database, logs and records for this checkout. Never in your repository, never inside a sandbox. |

## Configure

`.factory/config.json` is the whole of it; `flowline setup` writes a starting point. [How to choose each setting](docs/get-started/config.md).

- `base` is the branch work starts from and changes are aimed at; task worktrees default to the per-project machine-state directory (not `.factory/`). `worktrees` overrides their location.
- `commands` are what the factory runs in a work item's sandbox: `setup` prepares a fresh worktree, `autofix` runs formatters, `check` is the coder's fast feedback, and `gates` are the required checks including the full suite. Each is a **list of commands**, each command an executable plus literal arguments, never a shell string. `{changedCode}` expands to changed files matching `changedCode` globs.
- `sandbox.kit` is an image carrying your toolchain and GNU `timeout`; `allowlist` is the exact hosts a build sandbox may reach, normally only package registries. Start `maxConcurrent` at 1 on a small machine. Never bake credentials into a kit.
- `secrets` declares a credential the project's own commands need, by the name of its environment variable, with the hosts it may be sent to; the value stays in this machine's credential store (`flowline secret set <NAME>`) and only a placeholder reaches the sandbox ([guide](docs/get-started/config.md#a-secret-the-projects-commands-need)).
- `paths.tests` is required but unused by the lane (its tester writes only the item's check, under `.flowline-check/` in its own checkout), `paths.protected` blocks changes (keep `.factory/**` there), `paths.sensitive` flags them for you at the approval gate.
- `tracker` names where work items come from: `local` (the default) keeps them as Markdown in your repo under `.factory/items/<id>.md` and needs no account or network; `github` uses issues and draft PRs. Write your own rather than changing factory code — [the contract](docs/integrations/tracker.md) is twelve verbs.
- `skills.packs` are copied into each worktree; a bare name is one of the factory's, a path is yours ([guide](skills/README.md)).
- `models` selects planner/coder/review/tester models. Change one during a paused run with `flowline model planner provider/model`, then press **Retry**; only model choices hot-reload, so the board need not restart ([guide](docs/get-started/setup.md#switching-model-accounts-while-a-run-waits)).

[`examples/go.factory.json`](examples/go.factory.json) is a worked profile.

## The acceptance adapter

`.factory/acceptance/run.sh` decides whether a change may be delivered. There is none until `flowline setup acceptance` writes one, and nothing is delivered without it.

Each lane's **acceptance level** is set by `acceptance.fast` and `acceptance.standard` in `.factory/config.json`, both `build` by default: `build` runs the adapter, `full` adds the item's own check, written by a separate tester (below), and `off` skips acceptance: the change is delivered once you approve it, and the card and PR say it is not acceptance-tested; it needs no acceptance adapter. An item's `Acceptance mode` section overrides its lane's level.

It runs in a **sandbox created with no network at all**, against `$PROJECT_ARCHIVE`, a git archive of the **pushed commit**. It is pinned to the copy on your **base branch**, so a task cannot influence its own acceptance. It gets `$REPO`, `$REF`, `$COMMIT`, `$INPUTS`, `$CHECKS` (a read-only directory of checks to run, one directory each with an executable `run`: the item's own check at `full`, and the regression checks below), and `$ASSETS` when `acceptance.assets` names a read-only directory of pre-staged fixtures — which is how a toolchain reaches a sandbox that cannot download one.

At the `full` level a **tester** agent writes the item's own check while the plan is checked. It works in its own sandbox, on its own checkout of the base branch, and sees only the item's Why, Outcome and Acceptance, never the plan or the change. The check is tried offline on the base branch, where it must fail (one that already passes, or can't run, is flagged), and you approve it with the plan, on the same card: its assertions, the user-visible assumptions it relies on, the trial and the script. It is stored outside every worktree, pinned by its hash, and the coder only gets its assumptions, in words. The adapter runs each `$CHECKS/*/run` against the started app and folds the results into its verdict. If the same check fails twice in a row, the run asks you to **Fix the code** or **Fix the check**.

Once acceptance passes, the item's check joins the **regression suite**: a commit of its own on the delivered branch adds it under `.factory/acceptance/checks/<item>/`, with a `covers` file listing the paths the PR changed (plus any the tester named). Merging keeps it; deleting the directory retires it. Work items can never change it. At every level but `off`, a later item's UAT also runs each merged check whose `covers` match a file it changed, or every one when it changes a file matching `acceptance.runAllWhen` (for example `["**/pnpm-lock.yaml"]`); the card and history say which ran and why. A failing regression check goes back to the coder like any UAT failure; failing twice in a row it stops with **Fix the code** only (a wrong merged check is fixed or deleted on the base branch by hand). `flowline acceptance --all` runs every merged check against the base branch's tip and prints the verdict. A stack (or a split item) gets a **final check** after its last member: the finished stack branch with every merged check and, at `full`, the stack's own check of the whole feature's criteria; a failure stops it with **Add a fix PR**.

Print one JSON object on stdout, for example `{"commit":"<the tested SHA>","pass":false,"detail":"Checkout journey failed at payment confirmation"}`. Exit zero for a completed verdict including a failure; use stderr for logs and exit nonzero for infrastructure failures. A wrong SHA, malformed verdict, timeout or missing adapter blocks delivery.

## Requirements

A machine Docker Sandboxes supports (Ubuntu 24.04+ with KVM, Apple-silicon macOS, or Windows 11; tested on Ubuntu and macOS, and in use on one Linux Docker does not support — see [docs/setup/sandboxes.md](docs/setup/sandboxes.md)), with `sbx` signed in and `sbx policy init deny-all` run; Node 22.19+; git; and model credentials signed in with `flowline pi`. The board is unauthenticated: keep it on loopback, and reach a remote one through an SSH tunnel.

## Development

`pnpm run format` fixes blank-line spacing in TypeScript/JavaScript and formats the README, `docs/`, and the board HTML without wrapping prose. `pnpm run check` enforces those rules, type-checks, and runs the tests with fake side effects. [docs/reference/internals.md](docs/reference/internals.md) is the implementation map. [The roadmap](docs/community/roadmap.md) lists agreed work and ideas not yet supported. [Working on Flowline](docs/community/contributing.md) says where decisions are written down and how changes are made.
