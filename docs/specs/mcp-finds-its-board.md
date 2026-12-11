# `flowline mcp` finds its own board, or none

This spec is deleted once built; its content moves into the user docs and [limits.md](../limits.md).

## What and why

`revise_plan` sends a plan to the running board, since the run lives in the board process and only the board resumes it (`boardAct`, `src/mcp.ts`). It asks the board record for this project first, and that answer is trustworthy: the record holds the board's pid, port and a token, and `owned()` (`src/board-process.ts`) uses the port only when the board answering returns the same pid and token.

With no board of this project's own, it falls back to `PORT`, else 4111. Every project's board prefers 4111 (`boardStart` tries 4111–4130 in turn), so the fallback can reach **another project's** board, unchecked, and `POST /api/act/<item>` then acts on whatever run that board has under the same work-item id. The failure needs two projects and a colliding id; the board's API has no authentication, so nothing else stops it.

The honest case for the fallback is a board started by hand in another terminal in a way the record misses. `boardAttach` records its port like `boardStart`, so that case is already covered.

## Decided

Nothing yet.

## Proposed

- Drop the unchecked fallback. With no board of this project's own, `revise_plan` is refused the way it already is when nothing answers: "No server is running for this project. Start the server: `flowline server start`" (`src/mcp.ts`), which [mcp.md](../mcp.md) already documents.
- Keep `PORT` as a deliberate override, but check it as the record is checked: the board at that port must be this project's, by the same `/api/_identity` reply, or it is refused by name.

## Decisions to make

1. **Is `PORT` kept at all?** Dropping it makes the record the only way a board is found, which is one rule and no identity check to write. Keeping it needs `/api/_identity` to say which project the board serves, since today's identity is a pid and a token the caller must already know, and that is a small addition to the board's API.
2. **What does the refusal say?** It should distinguish "this project has no board" from "something else is on that port", or the developer with two projects learns nothing.
3. **Does anything else reach a board without the record?** The audit found only this one, but `flowline server stop` and the board's own clients deserve the same read before this is called done.

## Open

- Whether the board's API should name its project at all, given it answers anyone who reaches the port ([board limits](../limits.md#board)).
