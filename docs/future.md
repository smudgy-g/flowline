# Future improvements

Ideas, not supported features or a delivery schedule. Flowline currently uses **Pi** for agents and supports **local files or GitHub Issues** for work items.

- **Other agent harnesses (such as OpenCode):** explore only after defining how a harness would preserve Flowline's role permissions, tool restrictions and sandbox boundaries. Pi remains the supported default.
- **Guided project setup:** a first real setup (a pnpm client plus a uv server) took a sandbox script, PATH, allowlist, staged packages, a saved browser image and a hand-written acceptance adapter. `flowline setup sandbox` and `flowline setup acceptance` now propose and try the sandbox and offline acceptance setup. Candidates, roughly in order of effort:
  - Derive PATH and allowlist from a declared toolchain (for example `node@24`, `pnpm@11`, `uv`) instead of asking users to work out install directories and download hosts.
  - Templates per stack (Node/pnpm, Python/uv, Go, a two-language monorepo) for the sandbox setup script and the offline acceptance adapter, including a browser check.
- **Ready work items, small PRs and acceptance checks for each item:** agreed direction in [the spec](spec-ready-items.md): items arrive as small specs, the planner checks rather than authors, work over about 400 changed lines splits automatically, a separate tester writes each item's acceptance check, and approved checks become a regression suite.
- **Agent knowledge, templates and MCP:** direction in [the spec](spec-agent-knowledge.md): decisions as ADRs in `.factory/docs/`, a primitives catalog, templates for items, stacks, ADRs and PRs, a friction form after every item, an MCP server for the developer's own agent, and coding agents other than Pi running inside the sandbox.
- **Linear and Jira trackers:** add adapters for issues/tickets and delivery once their claim, status and completion behavior is mapped to the [tracker contract](tracker.md). Until then, projects can supply their own tracker adapter.
