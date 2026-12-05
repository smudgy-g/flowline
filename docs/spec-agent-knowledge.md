# Spec: agent knowledge — docs, decisions, templates and MCP

Status: direction agreed 2026-12-03; build-order slices 1 (ADRs), 3 (friction form; an ADR, `context.yaml` or `primitives.yaml` change from an entry not yet), 4 (primitives catalog and `context.yaml`), 5 (MCP for the developer's agent) and the spike (6) done; slice 2 partly (the item and stack schema, not the PR template). Builds on [ready work items](spec-ready-items.md). Build order at the end.

**The developer defines the work, Flowline proves it.** The developer and their own agent write the work: items, plans, acceptance criteria, decisions. Flowline proves it: sandbox, checks, gates, a tester's check the coder never sees, approval and acceptance. Documentation is what lets agents do both well, so Flowline keeps it, serves it and improves it.

**Agreed:** an MCP server lets the developer's own agent read decisions and draft or correct items, plans and acceptance definitions; decisions are ADRs in the project under `.factory/docs/adrs/`, committed like any other code; each ADR follows a template with context, decision, consequences, when to revisit it, and a superseded status; agents get templates to follow, including a PR template; a stack is a work item plus an array of work items; coding agents should run inside the item's sandbox, for any agent or at least a small selection; a primitives catalog and a friction form belong in this spec; friction becomes a fix only on a human click; friction about Flowline itself can be sent as an issue to Flowline's GitHub repository; friction covers docs, unclear items, and setup or tooling, each fixed in its own place; whether friction is about Flowline or the project is the human's choice on the card, defaulting from the kind; steps as pluggable modules are far future.

**Proposed, not agreed:** every file name, tool name and setting below that the agreed list does not name; `flowline setup docs`; Door changing the lane; the first agents (Claude Code, Codex, OpenCode, with Pi kept).

**Still open:** listed at the end.

## Why

- Agents ask the same questions again because nothing records the answers. The developer's answer to a planner question is a decision, and today it is lost after the run.
- Agents write a new helper beside an existing one because nothing says what exists.
- Flowline is in the way: the developer must use Pi and the board to define work, though most developers already work through their own agent.
- Nothing learns from a run. What slowed an agent down (a missing doc, a blocked host, an unclear item) is visible only by reading logs.

## 1. `.factory/docs/`: what agents know

```text
.factory/docs/
  adrs/            decisions: 0001-short-title.md …
  context.yaml     the project's terms and what they mean (section 4)
  primitives.yaml  building blocks to reuse (section 4)
  retired/
    primitives.yaml  entries a plan retired: when, by which item and why (section 4)
    context.yaml     terms a plan retired, the same way
```

It is in `.factory/**`, which `paths.protected` already blocks, so no task can edit it. Changes arrive only as separate commits Flowline adds after the human approves them (as the ready-items spec does for regression checks), and they are pinned from the base branch like acceptance inputs: a work item cannot change the knowledge it is judged by. Every role reads it: today as readable files, later through MCP.

## 2. ADRs

Template (shipped default; a project can override it, section 3):

```md
# NNNN: Short title

- **Status:** accepted | superseded by NNNN
- **Amends:** NNNN (optional)
- **Date:** YYYY-MM-DD
- **Revisit if:** the concrete condition that would reopen this

## Context

What forced the decision. Written after it was made, not as a design brief.

## Decision

One or two sentences. Often a **no**: what we will not build, and what existing primitive covers the need.

## Consequences

What stays simple, what gets harder.
```

**Where they come from.** Only from a human answer. When the planner stops with questions (ready-items spec, section 2), the answer is a decision; the planner drafts an ADR from it, shown with the plan. Approving the plan approves the ADR; Flowline commits it on delivery. An agent never records a decision the human did not make.

**Keeping them alive.**

- Agents read accepted ADRs; a superseded one is shown only as a pointer to its successor.
- A plan names the ADRs it relied on. A plan that contradicts an accepted ADR, or one whose `Revisit if` looks met, stops and asks: keep it, or supersede it. A supersede writes a new ADR and updates the old one's status in the same commit.
- Superseding is always the human's call.

## 3. Templates

Shipped defaults in the package; a project overrides any of them in `.factory/templates/`. One schema per template checks what an agent fills in, whether it came through MCP, the board or the tracker.

| Template | Filled by | Checked by |
| --- | --- | --- |
| Work item | the developer and their agent | the ready-items sections and readiness check |
| Stack | the developer and their agent, or an automatic split | the stack's own Why, Outcome and Acceptance (the whole feature, used by the final check), plus `items`: an ordered array of work items, each a `####` heading over its own `#####` sections with its own criteria (any other section it omits is the stack's); `byHand` marks a manual one |
| ADR | the planner, from a human answer | section 2 |
| PR | Flowline from its records, the coder for the prose | replaces `draftPrBody` (`src/rules.ts`) |

The PR template, after [Kody's](https://github.com/kody-hq/kody/blob/main/.github/pull_request_template.md):

- **Intent**, **Why**, **Summary**: prose.
- **Door:** `two-way` (cheap to reverse) or `one-way` (stored shapes, public contracts, deleted data).
- **Cleanup:** `none`, `needed` (with what to delete) or `done`.
- Filled by Flowline: verification (acceptance verdict and commit), sensitive files, low review notes, ADRs relied on and added, the friction summary (section 5).

## 4. Primitives catalog

**Built.** A short list of the project's building blocks, so agents reuse rather than reinvent. Its shape is [Kody's primitives map](https://github.com/kody-hq/kody/blob/main/docs/contributing/architecture/primitives.yaml), plus `not`:

```yaml
# .factory/docs/primitives.yaml
# What this is, and when to update it: only when adding, retiring or materially reshaping a primitive, not summary
# churn for ordinary work. Flowline applies plan proposals on delivery; retired entries live in retired/primitives.yaml.
version: 1
groups:
  - id: ui
    name: Interface
primitives:
  - id: toast
    group: ui
    name: Error toast
    summary: Show a user-facing error from any page with showToast(message).
    code: [src/lib/toast/]
    docs: []
    adrs: [.factory/docs/adrs/0001-errors-as-toasts.md]
    not: form field errors (inline, beside the field)
```

- `id` is required, kebab-case, unique across the catalog and the retired file, and never changes: plans name the primitives they use by id, and a plan's catalog changes are keyed by id. `name` is the label people read; the board shows `name (id)`.
- `group` is a `groups` id; groups sort the entries for people and for the prompts.
- `summary` says when to use it and what it already does; `code` lists its roots, directories preferred; `docs` the docs explaining it.
- `adrs` is required: the ADR files that define or shape it, `[]` when none, never a superseded one. `not` (Flowline's own, optional) says when not to use it.

**How it is used.**

- The planner gets it by group, compact (not the raw YAML), with the item, and names the primitives a plan uses, by id. It also gets the retired entries as a short list (id, name, reason, date, item): enough to notice that a new primitive brings back a retired one, without the whole file in every prompt; the developer's agent reads the file with `read_docs { retired: true }`.
- Reviewers get it and flag new code that duplicates a listed primitive.
- An ADR that says "no" names the primitive that covers the need (`adrs` links back).

**How it is set up.** `flowline setup docs`, the same pattern as `flowline setup sandbox`: an agent reads the repository and proposes `primitives.yaml` and `context.yaml`; nothing is written until the human confirms; the agent can write only those proposal files and runs nothing. A project with no catalog works as today.

**How it stays current: add, update, retire.** A plan proposes catalog changes in one list (`newPrimitives`), each keyed by id:

- **Add:** a whole entry with an id neither file lists, when the plan adds a reusable module. A group the catalog lacks comes with the add as `groupName` (the simplest valid shape: no separate group list to keep in step); an add naming an unknown group without one is skipped on delivery.
- **Update:** a whole entry under a listed id, when the change makes the entry wrong. Flowline marks a proposal whose id the base branch's catalog lists as an update; the planner cannot set it.
- **Retire:** `{ id, retire: { reason } }`, when the change deletes the entry's code or makes it obsolete. Before adding, the planner checks the retired list and says why a retired purpose is back.

The card, `read_item` and `revise_plan` show each as `add <id>`, `update <id>` or `retire <id>: reason`. At the outcome gate an add is kept when one of its `code` roots is added or modified on the task branch; an update is kept unless the change deletes one of its roots (then the entry should be retired, and the human is told so); a retire is always kept, shown to the human. Approving the outcome keeps the passing changes; the others are dropped and noted in the item's history, and a sent-back outcome checks them again at the next gate. On delivery Flowline applies them in the ADR commit: an add goes after its group's entries, an update replaces its entry in place (other entries, their order and comments kept), and a retire moves the entry to `.factory/docs/retired/primitives.yaml` (created when missing: `version: 1`, `primitives:`) with `retired: <date>`, `item: <work item id>` and `reason`, its `adrs` kept. A change whose id is gone by then, or an add whose id either file lists, is skipped with a note in the item's history.

`flowline check docs` (cheap, no agent) reports a catalog that does not parse, `code`, `docs` and `adrs` paths that do not resolve, `adrs` entries that are not ADR files or are superseded, ids both live and retired, and `superseded by` links that do not resolve. Retired entries must parse but are not path-checked: their code is gone on purpose.

**The glossary.** **Built.** `.factory/docs/context.yaml` holds the project's terms in the same pattern, without groups or code:

```yaml
# .factory/docs/context.yaml
# What this is, and when to update it: only when a term is added, its meaning changes or it is retired.
version: 1
terms:
  - id: basket
    term: Basket
    meaning: An order before checkout; the code's Basket, the docs' "cart".
    not: an order, which is a paid basket
    adrs: []
```

- `id` is kebab-case, unique across the glossary and `retired/context.yaml`, and never changes. `adrs` is required, as in the catalog, and is `[]` for most terms; `not` is optional.
- Every role gets it one line per term. The planner also gets the retired terms as a short list, and proposes changes in `newTerms`, shaped like catalog changes: a whole term to add or update (Flowline marks an update by id), or `{ id, retire: { reason } }`. The card, `read_item` and `revise_plan` (`terms`) show them the same way.
- A term has no code to check at the outcome gate, so approving the plan approves its glossary changes, like its ADRs. On delivery they go into the ADR commit: an add at the end, an update in place, a retire moved to `retired/context.yaml` with `retired`, `item` and `reason`.
- `flowline check docs` reports a glossary or retired file that does not parse, `adrs` that do not resolve or are superseded, and ids both live and retired. A leftover `context.md` is reported with a note to convert it; there is no automatic migration.

## 5. Friction form

What slowed the run down, collected for every item, so the docs and the setup get better.

**Two sources.**

1. **Measured by Flowline**, no agent involved: check and gate rounds, hosts the sandbox blocked, plan revisions, questions asked, review rounds, errors and retries, time waiting on each gate.
2. **Reported by each agent**, as the last lines of its reply, the same way the coder already ends with `Unfinished steps:`:

```text
Friction:
- missing-doc: no doc says which tests need the database running
- wrong-doc: context.yaml calls it "order", the code calls it "basket"
```

Kinds: `missing-doc`, `wrong-doc`, `unclear-item`, `setup`, `tooling`, or `none`. At most three. Doc kinds are fixed in `.factory/docs/`, `unclear-item` in the item and its template, `setup` and `tooling` in the sandbox setup or Flowline itself. Measured signals are trusted more than reports; a report is a lead, not a fact.

**Where it goes.**

- The item's records (`items/<id>/friction.json` in the state directory) and its card.
- A board view across items, grouped by kind, so the same missing doc reported five times stands out.
- From any entry the human can turn it into a work item, an ADR, or a `context.yaml` or `primitives.yaml` change. Nothing is changed automatically: a fix starts only with a human click.

**Factory friction** (about Flowline itself, for example a sandbox step that keeps failing) is kept apart from project friction. The human marks which it is on the card; `setup` and `tooling` default to factory friction, the rest to project friction. The human can send it as an issue to Flowline's GitHub repository: the board shows the exact issue text first, stripped of project content (paths, code, item text), and creates it with the host's `gh` login only on a click.

## 6. MCP: one server, two audiences

The developer's agent's server is `flowline mcp`, over stdio (built; [docs/mcp.md](mcp.md)). Built for items: read one with its run (plan, waits, findings) and correct its title and sections through the tracker; correcting a stack's sections works the same way. A plan waiting for approval is corrected with `revise_plan`, which sends it to the running board for the developer to approve. An acceptance definition is the item's criteria, corrected with `update_item`; the tester's per-item check (ready-items spec, section 5) is shown by `read_item`. The coding agent's tools (slice 7) still need a network endpoint the sandbox's MCP gateway can reach, proposed from the board process on loopback.

| Tool | Developer's agent | Coding agent in the sandbox |
| --- | --- | --- |
| read docs, ADRs, primitives, templates | yes | yes |
| check an item or stack (readiness, size, schema) | yes | — |
| create or correct an item, stack, plan or acceptance definition | yes, through the tracker | — |
| read its own item and approved plan | — | yes |
| run `check` | — | yes |
| report done, unfinished steps and friction | — | yes |

Each role sees only its own tools. The tracker, approvals and other items are never offered to a coding agent.

## 7. Agents inside the sandbox

Coding agents run in the item's sandbox instead of on the host, so the sandbox, not a harness's tool filter, is the boundary, and the harness becomes the developer's choice.

- Started by `sbx exec` with the agent's own headless mode. Candidates: Claude Code, Codex, OpenCode (the agents the gateway docs name as reading its MCP endpoint); Pi kept.
- Model keys and project secrets come through `sbx secret` proxy injection: the sandbox sees only a placeholder. Project secrets bound per sandbox with `--sandbox fx-<item>`. Header-only: secrets sent in a request body, or used outside HTTP (a database password), still need fakes or local services.
- Flowline's MCP reaches the agent through the sandbox's MCP gateway (`sbx mcp add … --url http://127.0.0.1:<port>/mcp`).
- No tool allowlist per agent exists, so a read-only role (planner, reviewer) is enforced after the fact: if its worktree changed, the step fails.
- The tester runs in its own sandbox on the base branch; its check is stored outside every worktree, so the coder still never sees it.

**Spike results** ([write-up](sandbox-agents-spike.md), on a laptop OS Docker does not support): after one `/login` in any Claude sandbox, a fresh sandbox ran `claude --dangerously-skip-permissions -p … --output-format stream-json` headless on a Claude subscription, wrote to the worktree, called a host MCP tool through the gateway, and respected `--tools` / `--disallowedTools`. Stock claude kit plus an injected token did not work (the proxy strips auth headers when no approved credential exists). A secret scoped to one sandbox is deleted with it (`sbx rm`). `SBX_CRED_*_MODE` variables do not say whether a login works; a first cheap call does.

**Connectors and credentials (tested):** the subscription login also loads the account's claude.ai connectors, so Flowline always runs Claude Code with only its own MCP server: `--strict-mcp-config --mcp-config <a file listing only the sandbox's MCP gateway>`, with Flowline's server exposed through `--static-mcp`; `ENABLE_CLAUDEAI_MCP_SERVERS=false` is an undocumented second guard. Setup's first test call checks the `system/init` tool list holds nothing else. The sandbox's `~/.claude/.credentials.json` holds only fixed placeholders built into `sbx`; the real access and refresh tokens stay with the host proxy. Recommended call: `sbx exec fx-<item> -- timeout <n> claude --dangerously-skip-permissions -p "<prompt>" --output-format stream-json --verbose --strict-mcp-config --mcp-config <gateway-only file>`, with `--tools` / `--disallowedTools` for each role.

## 8. Setting it up

**Agreed (2026-12-03):** `flowline setup` runs every step in order and stops only where it needs the human; each step is also its own command, and the same steps are offered over MCP; the developer can choose several coding agents; each role (planner, coder, review, tester) gets a model, chosen from the models of the agents selected; `.factory/config.json` holds the team default and each machine can override it; the prompts use `@clack/prompts`; each agent can be signed in with an API key or a subscription (OAuth), Claude Code's subscription taking one extra `/login` step.

**The steps.** Each shows ✓ when done, so running `flowline setup` again skips to what is missing.

1. **Machine:** `sbx` signed in, deny-all policy, Node, git (today's checks).
2. **Project:** base branch and tracker (today's `flowline setup`).
3. **Agents and sign-in:** choose one or more of Claude Code, Codex, OpenCode, Pi. For each, the developer chooses how to sign in, an API key or their subscription (OAuth), and setup does it attached to the terminal so Flowline never sees a credential:
   - API key, any agent: `sbx secret set <provider>` (anthropic, openai, google, xai, groq, aws, openrouter).
   - Claude Code: an Anthropic API key by default. A Claude subscription is the alternative and takes one extra step: setup opens a Claude sandbox, the developer runs `/login` once and exits; the login is stored on the host for every later sandbox.
   - Codex: an OpenAI API key or a ChatGPT subscription, equally (`sbx secret set openai --oauth`, browser on the host).
   - OpenCode: API keys only (no Claude subscription).
   - Pi: on the host as today (`pi auth login <provider>`).

   Setup confirms each sign-in with one tiny call in a sandbox.

4. **Models:** first "the same model for every role?"; only if not, a choice per role. A choice is an **agent and a model**, since a model needs an agent that can run it; the list shows only the selected agents' models, grouped by agent (`opencode models` and `pi --list-models` list theirs; Claude Code and Codex use a shipped list plus free entry). Several agents allow review by a different model family and fallbacks across providers. Each role's choice is confirmed by one tiny call through the real sandbox path.
5. **Sandbox:** today's `flowline setup sandbox`, run by the chosen agent.
6. **Acceptance:** today's `flowline setup acceptance`.
7. **Docs:** `flowline setup docs` proposes `primitives.yaml` and `context.yaml` (section 4), building on the project's own agent instructions file (`AGENTS.md`, `CLAUDE.md` or `.github/copilot-instructions.md`) without changing it, or, when there is none, also proposing a short, general root `AGENTS.md`.
8. **Secrets** (optional): secrets the project's tests need, as host and header; setup runs `sbx secret set-custom` attached to the terminal, and Flowline binds them to each item's sandbox (section 7).
9. **Server:** `flowline server start`.

**Commands and MCP.** `flowline setup <step>` (`agents`, `models`, `sandbox`, `acceptance`, `docs`, `secrets`) redoes one step; flags and `--yes` run without questions, for scripts and agents. Over MCP, `setup_status` returns the checklist, and tools list the available models and set the config with schema checks. Typing a key is the one thing MCP cannot do: it names the command for the human to run.

**Team default, machine override.** Agents and models in `.factory/config.json` are the team's default, committed and reviewed. A developer who uses another provider overrides them for their machine only, in the project's state directory (`~/.local/state/flowline/<project>/`), never committed. The board and `flowline status` show when an override is in effect.

## Build order (each a shippable slice)

1. **Built. `.factory/docs/` and ADRs:** folder, ADR template, planner drafts an ADR from an answer, commit on delivery, agents read accepted ADRs.
2. **Partly built. Templates:** (built: the work item and stack schema; not yet: the PR template) work item and stack schema (with ready-items slice 1), the PR template replacing `draftPrBody`, project overrides.
3. **Built. Friction form:** measured signals and agent reports on the card; the cross-item view; turn an entry into an item.
4. **Built. Primitives catalog:** Kody's format, `flowline setup docs`, planner and reviewer use, add, update and retire from a plan, `flowline check docs`.
5. **Built. MCP for the developer's agent:** `flowline mcp` on stdio ([docs/mcp.md](mcp.md)): docs, templates, check and create; read an item with its run, and correct an item.
6. **Done. Spike: agents in the sandbox** (section 7).
7. **Agents in the sandbox:** the first non-Pi agent, the coding agent's MCP tools, proxy-injected secrets.
8. **Guided setup:** the step checklist with `@clack/prompts`, agents and providers, models per role, machine overrides, project secrets, `setup_status` over MCP.

## Open questions

- Does **Door: one-way** change anything beyond the PR body (force the standard lane, mark the approval)?
- Should `context.yaml` be its own file or a section of ADRs? Kody keeps terms separate; `grill-with-docs` uses `CONTEXT.md`.
- Later, should repeated friction of one kind propose a doc fix on its own (ladder rung 13, cleanup agents)? For now, only on a click.
- Pluggable steps: a step as a command with JSON in and out, like the tracker and acceptance adapters. Far future; meanwhile, keep each step's inputs and outputs explicit when it is touched.
