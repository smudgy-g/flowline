---
name: docs-setup
description: Read a repository and write the two docs Flowline's agents read with every work item, the primitives catalog (`.factory/docs/primitives.yaml`) and the project's glossary (`.factory/docs/context.yaml`), plus a general `AGENTS.md` when the project has no agent instructions file. Use when setting up a project for Flowline, or when agents keep writing helpers beside existing ones. `flowline setup docs` runs this and shows the result before anything is written.
---

# Docs setup

Flowline's planner, coder and reviewers read these two files with every work item, so they reuse what exists and use the project's words. You can read the repository but not run anything, and you may write only these two files, and `AGENTS.md` when the prompt asks for it. A human reads them before they are written.

The prompt says which case you are in:

- **The project has agent instructions** (`AGENTS.md`, `CLAUDE.md` or `.github/copilot-instructions.md`; the prompt names it). Read it first and build on it: the catalog and glossary add what it lacks and do not repeat it. Never change it, and do not write an `AGENTS.md` beside it.
- **It has none.** Also write a root `AGENTS.md` (section 4).

Flowline appends its own marked section (`<!-- flowline:start -->` … `<!-- flowline:end -->`) to the instructions file itself, so never write one or anything about Flowline's workflow.

## 1. Read the repository

Read whatever exists: the README and contributing guide, `AGENTS.md`, `CLAUDE.md`, `CONTEXT.md`, `docs/`, the ADRs in `.factory/docs/adrs/`, and the source tree's top-level layout. Then open the modules that many others import: shared clients, wrappers, base classes, utilities, the data layer, configuration, logging, error handling, test helpers. A module imported from many places is a building block; one used once is not.

## 2. Write `.factory/docs/primitives.yaml`

The shape of [Kody's primitives map](https://github.com/kody-hq/kody/blob/main/docs/contributing/architecture/primitives.yaml): a header comment, `version: 1`, the groups, then the entries.

```yaml
# The project's building blocks, for Flowline's planner, coder and reviewers to reuse. Update it only when adding,
# retiring or materially reshaping a primitive, not to reword a summary for ordinary work. Flowline applies the
# changes a plan proposes when the work is delivered; retired entries move to retired/primitives.yaml.
version: 1

groups:
  - id: net
    name: Networking

primitives:
  - id: http-client
    group: net
    name: HTTP client
    summary: Every outbound HTTP call; retries and auth headers are already here.
    code:
      - src/lib/http/
    docs:
      - docs/http.md
    adrs:
      - .factory/docs/adrs/0004-one-http-client.md
    not: browser fetches from the UI (use src/ui/api.ts)
```

- Keep the header comment: what the file is, that it changes only when a primitive is added, retired or materially reshaped, and that retired entries live in `retired/primitives.yaml`.
- `groups` sorts the entries for people: a few broad areas, each a kebab-case `id` and a `name`. Every entry's `group` is one of them.
- `id` is the entry's key: kebab-case (`http-client`), unique in the file, and never changed once written, since plans refer to it. `name` is the label people read.
- `summary` says when to reach for it and what it already does, so nobody writes it again.
- `code` lists its roots, real paths relative to the repository root. Prefer one directory over a list of files.
- `docs` lists the docs that explain it (`[]` when none). Decision records go in `adrs`, not here.
- `adrs` is required: the paths of the ADRs in `.factory/docs/adrs/` that decided or shape it, `[]` when none. Never a superseded one: link its successor.
- `not` (optional) says where it is the wrong choice, and what to use instead.
- **Keep the map small:** real reusable building blocks only, usually 5 to 20. Not every file, not every exported function, not framework features anyone would know. When unsure, leave it out.

If the file already exists, start from it: keep the entries that are still right (and their ids), fix the wrong ones, drop the ones whose code is gone.

## 3. Write `.factory/docs/context.yaml`

The project's glossary: a header comment, `version: 1`, then the terms.

```yaml
# The project's terms, for Flowline's planner, coder and reviewers. Update it only when a term is added, its meaning
# changes or it is retired, not to reword one. Flowline applies the changes a plan proposes when the work is
# delivered; retired terms move to retired/context.yaml.
version: 1

terms:
  - id: basket
    term: Basket
    meaning: An order before checkout; the code's Basket, the docs' "cart".
    not: an order, which is a paid basket
    adrs: []
```

- Keep the header comment: what the file is, that it changes only when a term is added, changed or retired, and that retired terms live in `retired/context.yaml`.
- `id` is the term's key: kebab-case, unique in the file, and never changed once written, since plans refer to it.
- `term` is the word as people write it; `meaning` one or two plain sentences. Take the words from the code and the docs, and say where the two differ.
- `not` (optional) says what it is not, or what it is confused with.
- `adrs` is required: the ADRs in `.factory/docs/adrs/` that decided the term, `[]` when none (most terms).
- Domain terms only: what a newcomer would misread. No architecture tour, no setup instructions. If a `CONTEXT.md`, glossary or old `.factory/docs/context.md` exists, keep its terms.

## 4. Write `AGENTS.md` (only when the project has none)

Short (under about 60 lines) and general, for any agent working in the repository. Only what a file in the repository backs; no invented rules or conventions.

- What the project is, in two lines.
- How to install, check and test: the commands from `.factory/config.json` and the package scripts (or Makefile, etc.), as commands only.
- Where things live: the top-level folders, one line each.
- Testing conventions, as the existing tests show them: where tests go, how they are named, the framework.
- Pointers: `.factory/docs/context.yaml` for the project's terms, `.factory/docs/primitives.yaml` for the building blocks to reuse, and `.factory/docs/adrs/` for decisions.

## 5. When a try fails

You get what is wrong: a catalog or glossary that does not parse, an entry missing a required field or naming a group not in `groups`, a missing `AGENTS.md`, or a file you should not have written. Fix it and write your files again.
