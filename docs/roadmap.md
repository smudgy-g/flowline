# Roadmap

Ideas and agreed work, not supported features or a delivery promise. Flowline currently uses **Pi** for agents and supports **local files or GitHub Issues** for work items. [Known limits](limits.md) of what is built are listed separately.

## Next

Agreed, in this order.

1. **Agents in the sandbox:** the runner and Pi move into sandboxes, so the sandbox, not the runner's tool filter, is the boundary. [Spec](specs/agents-in-sandbox.md).
2. **Project secrets:** secrets for the project's own commands and tests, through sandbox-scoped `sbx secret` placeholders, reusing the mechanism from agents in the sandbox. Not designed yet; to be designed next.
3. **Guided setup:** `flowline setup` runs every step in order and stops only where it needs you. [Spec](specs/guided-setup.md).
4. **Replace Mastra with a small step runner:** a proposal, not yet gone through. Flowline uses only Mastra's workflows (steps in order, a step that waits for a human and resumes after a restart) and its storage for run snapshots, about 107 MB of dependencies. A runner of a few hundred lines in `runs.ts` would replace it, keeping the step code and the `runs.ts` functions the tests drive (`createFactory`, `start`, `resume`, `view`).

## Ideas

- **Settings for this machine, beside the project's:** personal choices in `~/.local/state/flowline/<project>/settings.json`, layered over `.factory/config.json`. The first version (models and editor, in the state folder) is part of guided setup; a board settings page and other settings are ideas.
- **More board pages, then a front-end framework:** settings, docs and friction pages, then perhaps Vite for the front end with Hono kept for the server. Every `/api` route is open to whoever reaches the port today, so a page that changes what the factory runs needs authentication, or a check that the request comes from this machine, before it ships.
- **The rest of the design canvas:** the parts left out of the restyle because they are new behaviour.
- **Find a running board without its record:** `flowline server start` and `stop` know a board only through `board.json`; when that is gone they could find this project's board by asking its ports.
- **Linear and Jira trackers:** adapters once their claim, status and completion behaviour is mapped to the [tracker contract](tracker.md). Until then, projects can supply their own tracker adapter.
- **Other agent harnesses:** Pi is the only harness. An MCP server for other agents comes when another agent must connect. The findings from running Claude Code in a sandbox are in [sandboxes.md](sandboxes.md#coding-agents-inside-a-sandbox).
- **More ways to act on friction:** turn an entry into an ADR or a `context.yaml` or `primitives.yaml` change, not only a work item or a Flowline issue; still only on a click.
- **Host Flowline remotely:** run Flowline on a server developers connect to. It needs authentication for the board and MCP first; API keys suit a team server better than personal subscriptions.
- **Pin Flowline's own transitive dependencies for npm users:** npm ignores `pnpm-lock.yaml`, so an npm install resolves Flowline's (and Pi's) transitive dependencies afresh; ship an `npm-shrinkwrap.json`, or recommend pnpm.
- **Pluggable steps:** far future: a step as a command with JSON in and out, like the tracker and acceptance adapters.
