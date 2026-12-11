# Flowline's commands run from a task worktree

This spec is deleted once built; its content moves into the user docs and [limits.md](../limits.md).

## What and why

Flowline finds the project by walking up from the working directory for `.factory/config.json`, `FACTORY_PROJECT` overriding it (`findProjectRoot`, `src/project-root.ts`), and derives this machine's state folder from that path: `~/.local/state/flowline/<name>-<hash of the path>/`, holding the run database, the board record, logs, records, the task worktrees and `settings.json` ([three roots](../setup.md)).

A task worktree is a checkout of the project, so it has `.factory/config.json` too. Run a Flowline command inside one and the worktree becomes the project. Because the state folder's name carries a hash of that path, it is a _different_ state folder: `flowline status` lists no runs, `flowline server start` starts a second board on another port, `config.checkout` becomes the worktree so new worktrees would be made inside it, and `flowline setup` would write `.factory/` into the task branch, which [AGENTS.md](../../AGENTS.md) forbids. Nothing is corrupted, since the project and its state are both read from the same wrong place, but nothing the developer expects is there and nothing says why.

Found by the root-hazard audit after a related bug: `flowline setup` judged the repository by `git rev-parse --show-toplevel` but wrote through the project path, so with `FACTORY_PROJECT` set it overwrote another project's `.factory/`. That one is fixed: setup now refuses when the two disagree.

## Decided

Nothing yet.

## Proposed

- Recognise a linked worktree from git, not from Flowline's own records. The first draft of this spec proposed the worktree registration under the state folder (`<state>/items/<item>/worktree`, `ownsWorktree` in `src/ops.ts`), which cannot work: inside the worktree the state folder is derived from the wrong root, so the registration is not there to read. `git rev-parse --git-common-dir` is the signal that costs nothing and needs no records: in a linked worktree it points at the main checkout's `.git`, in an ordinary checkout it is `.git` itself.
- A command run in a linked worktree stops and names the main checkout to run it from, rather than silently using a state folder of its own.
- It applies to any linked worktree, Flowline's or a developer's own, because the failure is the same in both and git cannot tell them apart without the records that are unreachable.

## Decisions to make

1. **Stop, or adopt the real project?** Refusing is predictable and one check. Adopting (use the main checkout as the project, say so in a line, carry on) is friendlier for `flowline status` and `flowline inspect`, and would make `cd`-ing into a worktree harmless. Adopting is not safe for every command: `flowline setup` writing `.factory/` must never be redirected silently.
2. **If it stops, which commands are exempt?** `flowline status` and `flowline inspect` are the ones a developer would naturally run from a worktree; `flowline preview` likewise.
3. **Does a developer's own worktree count?** Treating every linked worktree the same is one rule. Treating only Flowline's as special needs the records, which are unreachable from inside, so the alternative is to recognise them by path, under `config.worktrees`.
4. **Where does the check live?** In `findProjectRoot` (`src/project-root.ts`), which every command shares and which cannot prompt or print, or at each command's entry in `src/cli.ts`, which can.
5. **Does `FACTORY_PROJECT` override it?** A deliberate `FACTORY_PROJECT` pointing at the main checkout should presumably win, since that is the escape hatch for anyone with a reason.

## Open

- Whether this is worth building before someone hits it: it needs no flag or variable to reach, only `cd`.
