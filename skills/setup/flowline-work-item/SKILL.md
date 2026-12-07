---
name: flowline-work-item
description: Turn what the developer wants built, fixed or planned in this repository into a Flowline work item, and follow it through its run. Use when the developer asks to build, fix, change or plan something in a project that has `.factory/config.json`, asks about a running Flowline item, or answers a planner's questions. Installed by `flowline skills install`.
---

# Flowline work items

This repository is built by Flowline: the developer defines the work, Flowline proves it (sandbox, checks, review, acceptance, the developer's approval). Your job is to help the developer write a work item that is ready, never to build it yourself in this checkout. Flowline never invents requirements: what the item does not say, it asks.

## 1. Read before you write

Read the project's decisions and building blocks first: the ADRs in `.factory/docs/adrs/`, the primitives catalog `.factory/docs/primitives.yaml` and the terms in `.factory/docs/context.yaml` (the MCP's `read_docs` gives all three as the base branch has them). Follow accepted ADRs, reuse a listed primitive rather than planning a new one, and use the project's terms. Then read the code the work touches.

Never plan an edit to `.factory/` or another path in `paths.protected` (`.factory/config.json`): a work item cannot change them, and a plan that does is refused.

## 2. What a ready item is

One reviewable PR: about 400 changed lines. Bigger work becomes several items, or a stack (section 3). Flowline's planner estimates the size and splits an item over `pullRequests.maxChangedLines` into a stack (with `pullRequests.split` `auto`), and the build stops past 1.2 times it, so keep to it from the start.

The item has a title and a Markdown body of `###` sections:

| Section | Required | What goes in it |
| --- | --- | --- |
| Why | yes | the context: why this work is needed |
| Outcome | yes | what is true when it is done; the outcome, not the implementation |
| Acceptance | yes | observable facts that show it is done, one `- ` line each; a person can check each one |
| Out of scope | no | what this item leaves alone; bounds the work |
| Implementation plan | no | numbered steps (`1. `) naming the files and what changes, and the tests; the planner checks it and never rewrites it (without one, it drafts the plan) |
| Lane | yes | `fast lane` or `standard` |
| Acceptance mode | no | `full`, `build` or `off`; empty for the lane's default |

- **Lane:** standard adds plan reviewers (edge cases, missing steps, decisions left to the coder, wrong claims about the code) and more code reviewers. Ask the developer which; do not choose for them.
- **Acceptance:** "the Save button is disabled until the form is valid", not "add a `disabled` prop". An item with no criteria is refused at intake, always.
- **Acceptance mode:** `build` runs the project's acceptance adapter (build and run); `full` adds the item's own check, written by a separate tester from Why, Outcome and Acceptance alone (so make the criteria observable from outside) and approved with the plan; `off` delivers without acceptance testing, and the PR says so. Leave it empty for the lane's default (`acceptance.fast` and `acceptance.standard` in `.factory/config.json`). In a stack, a PR's own mode wins over the stack's. Ask the developer; do not choose for them.

Ask the developer about anything the item would otherwise guess: behaviour, edge cases, scope. Write their answers in, not your assumptions.

## 3. When to make a stack

When the work should ship as several PRs that land together. A stack's Why, Outcome and Acceptance are the whole feature's. Add a `### PRs in order` section; under it, each PR in order is a `####` heading (its title) over its own `#####` sections:

```markdown
### PRs in order

#### Saved cards API

##### Acceptance

- GET /cards lists the signed-in user's saved cards

#### Saved cards UI

##### Acceptance

- the checkout page offers each saved card

#### Migrate old cards (by hand)
```

Each PR needs its own Acceptance, unless it is marked `(by hand)` (one the developer does themselves). Any other section a PR leaves out is the stack's. Each PR keeps to the size of one item.

## 4. Filing it, with the Flowline MCP

When the `flowline` MCP server is connected (`flowline mcp`):

1. `read_docs`, then `read_template` (`item` or `stack`) for the body to fill.
2. `check_item` on the draft until it says ready.
3. `create_item` only when the developer asks you to create it. Pass `type` (`feature`, `bug` or `chore`) from what the developer asked for. It files the item through the project's tracker and returns its id. Never write `.factory/items/` yourself.
4. The developer starts it from the board, or with `flowline start <id>`.

## 5. Filing it, without the MCP

Write the draft to a scratch file and run `flowline check <file>`: it names each missing or invalid section (read-only). When the developer asks you to file it:

- with the `local` tracker (`tracker` in `.factory/config.json`), the item is `.factory/items/<id>.md`: a `# Title` line, then the sections; the id is the file name;
- with the `github` tracker, an issue labelled `factory`, as the project's Factory task form makes it;
- or the developer pastes it into **New item** on the board, which files it with whichever tracker is set.

`flowline check <id>` checks a filed item.

## 6. While it runs

- `read_item` shows the item, its run, the current plan, its open questions and what it waits on the developer for (without the MCP: `flowline status <id>`, or the board).
- Before the plan is approved, correct the item with `update_item` only as the developer asks; sending the plan back on the board re-reads the item. After approval the run keeps its copy: abandon it and start again (**Abandon and restart** on the card).
- At plan approval, `revise_plan` proposes the developer's revised plan to the board: a scope line, numbered steps naming the files, a `Not changed:` line, and the tests by spec file.
- Approvals and send-backs are the developer's, on the board. Never approve, send back or answer a run for them.

## 7. Answering the planner's questions

The planner's questions are decisions the item left open, each with the default it planned. With the developer's own plan, its blocking questions are problems it found in that plan (a wrong claim about the code, a decision left to the coder, an uncovered edge case): the developer corrects the item with `update_item` or answers, then sends the plan back to check it again; minor notes need nothing. The developer's answer, given when sending the plan back, is recorded as an ADR when it settles a lasting question about the project; approving the plan approves that ADR. So help the developer answer as a decision ("we keep plain SQL; no ORM"), not a one-off tweak, and never answer on their behalf.
