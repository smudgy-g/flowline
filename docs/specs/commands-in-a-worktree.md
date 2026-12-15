# Flowline's commands run from a task worktree

This spec is deleted once built; its content moves into the user docs and [limits.md](../limits.md).

## What and why

Flowline finds the project by walking up from the working directory for `.factory/config.json`, `FACTORY_PROJECT` overriding it (`findProjectRoot`, `src/project-root.ts`), and derives this machine's state folder from that path: `~/.local/state/flowline/<name>-<hash of the path>/`, holding the run database, the board record, logs, records, the task worktrees and `settings.json` ([three roots](../setup.md)).

A task worktree is a checkout of the project, so it has `.factory/config.json` too. Run a Flowline command inside one and the worktree becomes the project. Because the state folder's name carries a hash of that path, it is a _different_ state folder: `flowline status` lists no runs, `flowline server start` starts a second board on another port, `config.checkout` becomes the worktree so new worktrees would be made inside it, and `flowline setup` would write `.factory/` into the task branch, which [AGENTS.md](../../AGENTS.md) forbids. Nothing is corrupted, since the project and its state are both read from the same wrong place, but nothing the developer expects is there and nothing says why.

Found by the root-hazard audit after a related bug: `flowline setup` judged the repository by `git rev-parse --show-toplevel` but wrote through the project path, so with `FACTORY_PROJECT` set it overwrote another project's `.factory/`. That one is fixed: setup now refuses when the two disagree.

## Decided

1. **Adopt the real project, do not stop.** In a linked worktree, `findProjectRoot` resolves to the main checkout and that is the project. Every derived thing then lands where the developer expects: the same state folder, run database, board record and `config.checkout` as running from the main checkout. The failure this spec fixes is "nothing you expect is there, and nothing says why"; adopting makes it all be there, so there is no wrong state folder left to protect anyone from. `cd`-ing into a worktree becomes harmless.
2. **No command needs an exemption, including `setup`.** `setup` is the one command that must never be redirected silently, and it already refuses: it compares `gitRoot()` (`git rev-parse --show-toplevel`, which in a linked worktree is the worktree) against `findProjectRoot()` (`src/setup.ts`), and under adoption those disagree inside a worktree, so the existing error fires. The guard written for the `FACTORY_PROJECT` bug covers this case too. `status`, `inspect` and `preview` need nothing special: adoption is exactly what they wanted.
3. **Every linked worktree counts, Flowline's or the developer's own.** The failure is identical in both, `--git-common-dir` cannot tell them apart, and the records that could are unreachable from inside. Matching paths against `config.worktrees` would be more code for a narrower rule.
4. **The check lives in `findProjectRoot` (`src/project-root.ts`).** Adoption is a question of which path is the project, which is that function's whole job, and putting it there covers every caller — the CLI, `mcp`, `setup`, the board — with nothing to opt into. It cannot print, and does not need to: it is called during module init of `config.ts`, before a command knows it is running, and adoption is correct rather than merely tolerated. `flowline status` names the project it reports on, which is where a developer looks anyway.
5. **`FACTORY_PROJECT` wins.** It is already the deliberate escape hatch and returns before the walk; it is taken literally, as today, and is not resolved through git.

## To build

- In `src/project-root.ts`, after the `.factory/config.json` walk finds a root, resolve a linked worktree to its main checkout via `git rev-parse --git-common-dir`: when it is not that root's own `.git`, the project is the directory holding it. `FACTORY_PROJECT` still returns first.
- Confirm with a test that `flowline setup` run inside a linked worktree refuses through the existing `gitRoot()` disagreement, so decision 2 stays true if either side is edited.
- Move the rule — a Flowline command run in a linked worktree works on the main checkout, and `setup` refuses — into [setup.md](../setup.md) beside the three roots, then delete this spec.

## Drafts this replaced

- **Flowline's own records as the signal.** The first draft proposed the worktree registration under the state folder (`<state>/items/<item>/worktree`, `ownsWorktree` in `src/ops.ts`), which cannot work: inside the worktree the state folder is derived from the wrong root, so the registration is not there to read. Hence git, and `--git-common-dir`: in a linked worktree it points at the main checkout's `.git`, in an ordinary checkout it is `.git` itself.
- **Stopping instead of adopting.** The second draft had a command run in a linked worktree refuse and name the main checkout to run it from. It was dropped once `setup`'s existing `gitRoot()` guard was read: the only command that must not be redirected already refuses on its own, so stopping cost the developer `flowline status` from inside a worktree and bought nothing.

## Open

- Whether this is worth building before someone hits it: it needs no flag or variable to reach, only `cd`. [AGENTS.md](../../AGENTS.md) tells every agent to work in a worktree, so the exposure is each agent session.
