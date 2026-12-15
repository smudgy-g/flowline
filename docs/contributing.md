# Working on Flowline

For anyone, human or agent, changing Flowline itself.

## Where things are written down

Decisions and working rules live in these docs, not in an assistant's memory or a chat.

- [`docs/roadmap.md`](roadmap.md): `Next` is the agreed work in order, each linking to its spec; `Ideas` is everything not yet agreed, one or two lines each.
- `docs/specs/<name>.md`: one per agreed piece of work (what and why, decisions, limits it adds, build order, open points). When it is built, its content is folded into the user docs and `docs/limits.md`, and the spec is deleted; git keeps the history.
- [`docs/limits.md`](limits.md): known limits of what is built.
- [`docs/configurable-pipeline.md`](configurable-pipeline.md): the direction for steps and roles a project can configure, and the decisions made about it; the work itself is in `Next`, one spec per piece.
- [`docs/sandboxes.md`](sandboxes.md): findings from trying things in sandboxes (spikes).

When a decision is made in a conversation, write it into the right doc in the same session.

## Decided versus proposed

Suggest designs and get the developer's agreement before writing them into a spec or code. Never present a name, mode, config key, command or extra step as decided when it was not. In a spec, keep a clear line between what is decided and what is proposed, and go through proposals one at a time. Prefer plain words to jargon in user-facing names and config.

## Making changes

Work one agreed slice at a time, from its spec in `docs/specs/`, and have someone other than its author read the diff against that spec before the next slice starts. Run `pnpm install --frozen-lockfile` and `pnpm run check` before shipping, as [AGENTS.md](../AGENTS.md) says. When a slice is built, its spec is folded into the user docs and deleted, and its entry leaves [the roadmap](roadmap.md) in the same commit.

How the maintainer does that here, with subagents, is in [AGENTS.md](../AGENTS.md); it is not a requirement for a patch.

A commit subject reads `type(scope): what changed`, lowercase, in the same plain words the docs use: `feat(setup):`, `fix(mcp):`, `docs(sandbox):`, `refactor(ops):`, `test(sandbox):`, or `docs:` with no scope for the docs alone. The body carries the reasoning, the cost accepted and anything a reader would otherwise look for in a code comment, since the code has none. Several writers share this checkout, so a subject is fixed by a later commit, never by amending or rebasing what is already pushed.

## No code comments

Well-named functions and variables explain the code; anything else goes in the PR or the docs. This includes `ponytail:` comments. The no-comments review runs in Flowline's code review, next to ponytail-review. Existing comments in `src/` are left for Flowline to clean up itself later: the aim is to use Flowline to build Flowline.

## Credentials and accounts

Never use a stored login, API key or account without asking the developer first, even for a quick test or spike. A stored login may belong to an account that must not be used.

## Board design

The board restyle adapts the design canvas to what the board already does. No new behaviour, data or features come from a design. Anything the design shows that Flowline lacks is left out, or noted under Ideas in the [roadmap](roadmap.md).
