# `flowline mcp` finds its own board, or none

This spec is deleted once built; its content moves into the user docs and [limits.md](../limits.md).

## What and why

`revise_plan` sends a plan to the running board, so the MCP server has to find it. It asks the board record for this project, which is identity-checked: the record holds the board's pid, port and a token, and the port is only used when the board answering it returns the same pid and token ([internals](../internals.md)).

When this project has no board, the server falls back to `PORT`, else 4111. Port 4111 is the default for every project's board, so the fallback can reach **another project's** board: with the same work-item id in both, an agent's revised plan would land on the wrong project's run. The fallback is unchecked, unlike the record it falls back from.

## Decided

Nothing yet.

## Proposed

- Drop the fallback: with no board of this project's own running, `revise_plan` is refused, as it already is when no server runs at all ("Refused when … no server is running (`flowline server start`)", [mcp.md](../mcp.md)).
- Keep `PORT` as a deliberate override, checked the same way the record is (the board at that port must be this project's), so a developer who runs the board on a fixed port is not locked out.
- The same identity check wherever else a port is reached without the record, if the audit finds one.

## Open

- Whether `PORT` is worth keeping at all, or whether the record alone is the way a board is found.
