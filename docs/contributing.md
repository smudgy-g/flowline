# Working on Flowline

For anyone, human or agent, changing Flowline itself.

## Where things are written down

Decisions and working rules live in these docs, not in an assistant's memory or a chat.

- [`docs/roadmap.md`](roadmap.md): `Next` is the agreed work in order, each linking to its spec; `Ideas` is everything not yet agreed, one or two lines each.
- `docs/specs/<name>.md`: one per agreed piece of work (what and why, decisions, limits it adds, build order, open points). When it is built, its content is folded into the user docs and `docs/limits.md`, and the spec is deleted; git keeps the history.
- [`docs/limits.md`](limits.md): known limits of what is built.
- [`docs/sandboxes.md`](sandboxes.md): findings from trying things in sandboxes (spikes).

When a decision is made in a conversation, write it into the right doc in the same session.

## Decided versus proposed

Suggest designs and get the developer's agreement before writing them into a spec or code. Never present a name, mode, config key, command or extra step as decided when it was not. In a spec, keep a clear line between what is decided and what is proposed, and go through proposals one at a time. Prefer plain words to jargon in user-facing names and config.

## Making changes

Changes are made by subagents, one per slice or fix, and each one is reviewed by a second subagent before the next slice starts: a reviewer that reads the diff against the spec and the docs, and reports rather than edits. The main session briefs them both, reviews their reports and talks decisions through with the developer. Subagents commit by path on `main` and never push. Run `pnpm install --frozen-lockfile` and `pnpm run check` before shipping, as [AGENTS.md](../AGENTS.md) says.

A commit subject reads `type(scope): what changed`, lowercase, in the same plain words the docs use: `feat(setup):`, `fix(mcp):`, `docs(sandbox):`, `refactor(ops):`, `test(sandbox):`, or `docs:` with no scope for the docs alone. The body carries the reasoning, the cost accepted and anything a reader would otherwise look for in a code comment, since the code has none. Several writers share this checkout, so a subject is fixed by a later commit, never by amending or rebasing what is already pushed.

## No code comments

Well-named functions and variables explain the code; anything else goes in the PR or the docs. This includes `ponytail:` comments. The no-comments review runs in Flowline's code review, next to ponytail-review. Existing comments in `src/` are left for Flowline to clean up itself later: the aim is to use Flowline to build Flowline.

## Credentials and accounts

Work on Flowline itself runs on the developer's Anthropic subscription, and subagents run Opus unless the developer says otherwise. That is the only model credential in play here, so there is nothing to ask about before briefing one.

Every other stored login, API key or account is different: never use one without asking the developer first, even for a quick test or spike, because it may belong to an account that must not be used.

## Board design

The board restyle adapts the design canvas to what the board already does. No new behaviour, data or features come from a design. Anything the design shows that Flowline lacks is left out, or noted under Ideas in the [roadmap](roadmap.md).
