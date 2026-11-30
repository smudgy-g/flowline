# Future improvements

Ideas, not supported features or a delivery schedule. Flowline currently uses **Pi** for agents and supports **local files or GitHub Issues** for work items.

- **Other agent harnesses (such as OpenCode):** explore only after defining how a harness would preserve Flowline's role permissions, tool restrictions and sandbox boundaries. Pi remains the supported default.
- **Guided project setup:** a first real setup (a pnpm client plus a uv server) took a sandbox script, PATH, allowlist, staged packages, a saved browser image and a hand-written acceptance adapter. `flowline setup sandbox` and `flowline setup acceptance` now propose and try the sandbox and offline acceptance setup. Candidates, roughly in order of effort:
  - Derive PATH and allowlist from a declared toolchain (for example `node@24`, `pnpm@11`, `uv`) instead of asking users to work out install directories and download hosts.
  - Templates per stack (Node/pnpm, Python/uv, Go, a two-language monorepo) for the sandbox setup script and the offline acceptance adapter, including a browser check.
- **Acceptance checks per work item:** the adapter is one script for the whole project and is not told which item it is judging, so checking an item's own criteria means editing the adapter on the base branch for every item. Options: the human writes them (today); a separate acceptance agent writes them from the item's criteria before coding, approved with the plan and invisible to the coder; or acceptance stays a build-and-smoke check.
- **Linear and Jira trackers:** add adapters for issues/tickets and delivery once their claim, status and completion behavior is mapped to the [tracker contract](tracker.md). Until then, projects can supply their own tracker adapter.
