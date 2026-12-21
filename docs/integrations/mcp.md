---
title: "Flowline over MCP for your own agent"
sidebar:
  order: 2
---

`flowline mcp` is an MCP server on stdio for the agent you already work with (Claude Code, Codex, or any agent that speaks MCP). It lets that agent read the project's decisions and building blocks, fill in a work item from the template, check it, and file it through the configured tracker. It can also read an item with its run, correct an item, propose a revised plan for you to approve on the board, read the project's setup checklist and try the sandbox or acceptance setup it has edited. It changes nothing else: runs and approvals stay on the board and the CLI.

## Register it

Run this in the project, so the server finds its `.factory/config.json`:

```sh
claude mcp add flowline -- flowline mcp
```

Claude Code stores it for this project only (its default `local` scope). For another agent, register a stdio server named `flowline` whose command is `flowline mcp`, started in the project; see that agent's own MCP docs.

Install the skill too, so your agent knows the flow without being told: `flowline skills install` writes `.claude/skills/flowline-work-item/`, which Claude Code reads (commit it). It says what makes an item ready, when to make a stack, and when to use each tool below. For another agent, copy that folder to where it reads project skills, but not `.agents/skills`: Flowline's own agents load that folder in every task, and the skill is not for them. Running the command again replaces Flowline's copy.

## Tools

| Tool | Arguments | What it does |
| --- | --- | --- |
| `read_docs` | `adr`? (a number such as `4` or `0004`, or a file name), `retired`? (`true`) | The glossary (`context.yaml`, one line per term), the primitives catalog by group and the list of ADRs; with `adr`, that ADR in full; with `retired: true`, `.factory/docs/retired/primitives.yaml` and `.factory/docs/retired/context.yaml` as written (when, by which item and why each entry or term left). |
| `read_template` | `kind`: `item`, `stack`, `adr` or `pr` | The body to fill in for a work item or a stack, or the ADR or PR template. |
| `check_item` | `title`, `body` | Ready, or each missing or invalid section, as `flowline check` reports it. Read-only. |
| `create_item` | `title`, `body`, `type`? (`feature`, `bug` or `chore`) | Files the item (a stack when the body has `### PRs in order`) through the tracker, as the board's **New item** does, and returns its id. An item that is not ready is refused and nothing is created. The type is set only here; `read_item` shows it, and `update_item` cannot change it. |
| `read_item` | `id` | The item (title, body, comments) and its run if one started: its column and status, what it waits on you for, the plan with its open questions, the planner's check (its blocking questions, or ready, and minor notes; a plan the developer gave is marked as theirs), ADRs, primitives and glossary changes, open review findings, the item's acceptance check at the `full` level (its trial on the base branch, assertions, assumptions and script), and a stack's design and PRs. Otherwise "Not started". Read-only. |
| `update_item` | `id`, `title`?, `sections`? (`### ` heading name to new text) | Corrects the item through the tracker (`retitle`, `section`). A section must already be in the item; a correction that would leave it not ready is refused and nothing is written. |
| `revise_plan` | `id`, `plan` (`summary`: a scope line, then numbered steps naming the files; `tests`), `adrs`? (ADR drafts, `# NNNN: Title` heading), `primitives`? (catalog changes: a whole entry `{id, group, name, summary, code, docs, adrs, not?}`, with `groupName` for a group the catalog lacks, or `{id, retire: {reason}}`), `terms`? (glossary changes, the same way: a whole term `{id, term, meaning, not?, adrs}` or `{id, retire: {reason}}`) | For a run waiting at plan approval (or for a plan): checks the plan as the planner's is checked (a step that edits `paths.protected` is refused) and sends it to the running board, whose card shows it for your approval and whose history says your agent revised it. The ADR drafts, catalog and glossary changes waiting with the earlier plan stay attached unless `adrs`, `primitives` or `terms` is passed, which replaces them (`[]` drops them); the result lists what is attached, and the card marks carried ones. A whole entry whose id the catalog lists updates that entry, a new id adds one, and a retire moves a listed entry to `.factory/docs/retired/primitives.yaml` on delivery (a term likewise, to `.factory/docs/retired/context.yaml`); the result and `read_item` show each as `add \`x\``, `update \`x\``or`retire \`x\`: reason`. Refused when the run waits on something else, or when no server is running (`flowline server start`). |
| `setup_status` | none | The setup checklist for this project, the same steps `flowline status` names: each one done (✓) or still to do (✗), what makes it done, and, for a step still to do, the command that runs it; once they all are, `flowline server start`. Read-only: no setup step runs over MCP, since each one asks you questions and writes `.factory/`. |
| `try_setup` | `kind`: `sandbox` or `acceptance` | Tries this checkout's setup files, uncommitted edits included, in a throwaway sandbox of the base branch, the way `flowline setup sandbox` and `flowline setup acceptance` try a proposal: `sandbox` runs `commands.setup`, `check` and `gates`; `acceptance` stages with `.factory/acceptance/stage.sh`, then runs the adapter offline against the base branch, which must pass. Answers that it passed, or the command that failed, an excerpt of its output, the hosts the sandbox blocked and any files the try left in the repository. It writes nothing: your agent edits the setup files, you review and commit them. |

A run holds the copy of the item it read when it started, and its card says when the item has changed since. Before the plan is approved, sending the plan back re-reads the item: the planner revises against the correction, or checks the item's own plan again (a correction that leaves the item not ready, or changes its lane, is not used, and the plan says why). After approval the run keeps its copy, since its acceptance criteria are what the tester judges: abandon it and start the item again (**Abandon and restart** on the card). `update_item` says so when the item has a run, and `read_item` names what differs. Approvals and send-backs stay yours, on the board; `revise_plan` only proposes a plan, through the board this project started. A board is found through the project's board record, never a port: when no board is running for this project, `revise_plan` refuses with `No server is running for this project. Start the server: flowline server start`.

The server tells the agent to create an item only when you asked for one, after `check_item` says it is ready. Start the new item from the board, or a single item with `flowline start <id>`.

## What it reads and writes

Docs and templates are read from the base branch (`base` in `.factory/config.json`), committed, as the runs see them: uncommitted edits to `.factory/docs/` are not shown. If the base branch does not exist locally, fetch it first.

`read_item` only reads runs from this machine's run database, which is in WAL mode with a busy timeout, so it is safe while the board runs.

`try_setup` is the one tool that reads your working checkout: it puts this checkout's `.factory/` over a detached checkout of the base branch, as `flowline setup sandbox` does, so an edit you have not committed is tried. It still writes nothing, in the project or in `.factory/`. A try runs real commands in a real sandbox and takes minutes, and the tool waits for it: a long one can outlast your client's tool timeout (`MCP_TOOL_TIMEOUT` in Claude Code), which reports a timeout to the agent while the try itself runs on.

Items go through the configured [tracker](tracker.md), never straight into files: with `local` that writes `.factory/items/<id>.md`; with `github`, an issue.
