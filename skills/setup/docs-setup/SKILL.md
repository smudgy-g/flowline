---
name: docs-setup
description: Read a repository and write the two docs Flowline's agents read with every work item, the primitives catalog (`.factory/docs/primitives.yaml`) and the project's terms (`.factory/docs/context.md`). Use when setting up a project for Flowline, or when agents keep writing helpers beside existing ones. `flowline setup docs` runs this and shows the result before anything is written.
---

# Docs setup

Flowline's planner, coder and reviewers read these two files with every work item, so they reuse what exists and use the project's words. You can read the repository but not run anything, and you may write only these two files. A human reads both before they are written.

## 1. Read the repository

Read whatever exists: the README and contributing guide, `AGENTS.md`, `CLAUDE.md`, `CONTEXT.md`, `docs/`, the ADRs in `.factory/docs/adrs/`, and the source tree's top-level layout. Then open the modules that many others import: shared clients, wrappers, base classes, utilities, the data layer, configuration, logging, error handling, test helpers. A module imported from many places is a building block; one used once is not.

## 2. Write `.factory/docs/primitives.yaml`

A YAML list. Each entry:

```yaml
- name: http client
  path: src/lib/http.ts
  use: every outbound HTTP call; retries and auth headers are already here
  not: browser fetches from the UI (use src/ui/api.ts)
  adrs: ["0004"]
```

- `name`, `path` and `use` are required; `not` and `adrs` only when they say something.
- `path` is a real file or folder, relative to the repository root.
- `use` says when to reach for it and what it already does, so nobody writes it again. `not` says where it is the wrong choice, and what to use instead.
- `adrs` lists the numbers of the ADRs in `.factory/docs/adrs/` that decided it, quoted.
- **Keep it short:** real reusable building blocks only, usually 5 to 20. Not every file, not every exported function, not framework features anyone would know. When unsure, leave it out.

If the file already exists, start from it: keep the entries that are still right, fix the wrong ones, drop the ones whose path is gone.

## 3. Write `.factory/docs/context.md`

The project's terms and what they mean, in plain Markdown: one short line per term, under a heading per area when there are many. Take the words from the code and the docs, and say where the two differ (for example "the docs say order, the code calls it basket"). Domain terms only: what a newcomer would misread. No architecture tour, no setup instructions. If a `CONTEXT.md` or glossary exists, keep its terms.

## 4. When a try fails

You get what is wrong with the catalog (YAML that does not parse, or an entry missing a required field). Fix it and write both files again.
