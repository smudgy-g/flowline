# Core steps described in files

This spec is deleted once built; its content moves into the user docs and [limits.md](../limits.md).

## What and why

The board knows each step by name, in code: `STEPS` (each step's column and what the card says while it runs), `ASKS` (the question for each kind of human wait) and `STUCK` (what a card says when a step stopped) in `board.ts`. Adding or renaming a step means changing them by hand.

Moving that description into one file per step changes no behaviour, and the files are then ready for a [small step runner](../roadmap.md#next) and for [steps a project adds](../configurable-pipeline.md), whenever those come. The Mastra workflows stay exactly as they are.

## Decided

- Every step, the core ones included, will be described in the same shape ([direction](../configurable-pipeline.md)); this is its first part.
- The files are YAML, one per core step, in `steps/<id>.yaml` at the package's top level beside `skills/`, and `steps` is added to `package.json`'s `files` (2026-12-15).

## Proposed

- **One file per core step**, with only what the board uses today: `id`, `label`, `column`, and the step's waits, each with its kind and its question (and its stuck text where it has one).
- **The board reads them** in place of `STEPS`, `ASKS` and `STUCK`; the constants go.
- **Checked at start:** a file that does not parse, or a step or wait kind the workflows use that no file describes, fails Flowline's start with the file named, not a card with no label.
- **Tests:** what the board shows for every step and wait kind is the same as before.

## Limits it adds

- None expected: a refactor.
