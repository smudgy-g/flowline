# Review findings handed in, not parsed

This spec is deleted once built; its content moves into the user docs and [limits.md](../limits.md).

## What and why

A reviewer answers in prose, and `parseFindings` (`rules.ts`) reads its findings back out of the text; when that fails, a second call converts the prose (`findingsFormatPrompt`). Most of `rules.ts`'s parsers exist for the same reason ([thinner by shape](../roadmap.md#thinner-by-shape)).

The first step of the [harness contract](../roadmap.md#bring-your-own-agent-harness): the reviewer hands its findings to a command that checks them against a schema and says what is wrong, so the reviewer corrects them in the same call. It removes one parser's work, and it answers the question the contract rests on: do agents reliably hand in a structured result when asked to? Pi first, so the answer comes with no new harness.

## Decided

- Findings first, because nobody reads them raw.
- `parseFindings` stays as the fallback until the measurement below says otherwise.
- **Where a submission goes:** `submit findings` is a bash command from the first version, harness-neutral, and writes to a path outside the worktree that Flowline mounts for the reviewer's call (2026-12-15).
- **What counts as reliable enough** to drop the fallback is set after the measurement, from its numbers, and recorded here (2026-12-15).

## Proposed

- **A command in the sandbox:** `submit findings`, reading JSON on stdin and validating it with the existing finding schema (severity `critical`, `high`, `medium`, `low` or `conflict`; file; line; description). On a mismatch it exits non-zero with each problem, so the agent can correct and submit again. On success Flowline reads the submitted findings in place of parsing the reply.
- **Every harness has bash**, so the same command serves Pi now and others later; MCP over the same definition only if agents call the command unreliably.
- **Defined outside Pi from the start:** the command and its schema live in a module of Flowline's own, not in `scripts/factory-pi.mjs`, so the [harness build order](../roadmap.md#bring-your-own-agent-harness)'s second step (moving the role tools and schemas out of Pi) has nothing of this to move.
- **Measured on a set of past or sample items:** submitted at all; valid first time or after a correction; the same findings the prose parser would have found. Recorded in this spec.
- **No submission falls back** to parsing the prose, as today, and the history says which happened.

## Limits it adds

- A reviewer that never calls `submit` still costs the prose parse, and possibly the conversion call, as today.
