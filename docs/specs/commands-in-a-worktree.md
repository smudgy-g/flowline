# Flowline's commands run from a task worktree

This spec is deleted once built; its content moves into the user docs and [limits.md](../limits.md).

## What and why

Flowline finds the project by walking up from the working directory for `.factory/config.json` (`FACTORY_PROJECT` overrides it), and derives this machine's state folder from that path: the run database, the board record, logs, records, worktrees and `settings.json` ([three roots](../setup.md)).

A task worktree is a checkout of the project, so it has `.factory/config.json` too. Run a Flowline command inside one and the worktree becomes the project: a different state folder (its path is part of the folder's name), so no runs are listed, `flowline server start` starts a second board on another port, and `flowline setup` would write `.factory/` into the task branch, which [AGENTS.md](../../AGENTS.md) forbids. Nothing is corrupted, since the project and its state are both read from the same wrong place, but nothing the developer expects is there, and nothing says why.

Found by the root-hazard audit after a related bug: `flowline setup` judged the repository by `git rev-parse --show-toplevel` and wrote through the project path, so with `FACTORY_PROJECT` set it overwrote another project's `.factory/` ([fixed](../limits.md#setup)).

## Decided

Nothing yet.

## Proposed

- A command run inside a worktree Flowline made says so and stops, naming the project checkout to run it from: the worktrees are the factory's own, registered under the state folder, so they can be recognised rather than guessed.
- The exceptions are the commands that are useful there, if any; `flowline status` reading the real project rather than refusing may be friendlier than stopping.
- Whether a worktree a developer made themselves (`git worktree add` for their own branch) should be treated the same way, or left alone as an ordinary checkout.
- Where the recognition belongs: the project resolver that every command shares, or each command's own entry.

## Open

- Is stopping right, or should a command adopt the real project and carry on, saying it did?
