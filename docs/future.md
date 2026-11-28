# Future improvements

Ideas, not supported features or a delivery schedule. Flowline currently uses **Pi** for agents and supports **local files or GitHub Issues** for work items.

- **Other agent harnesses (such as OpenCode):** explore only after defining how a harness would preserve Flowline's role permissions, tool restrictions and sandbox boundaries. Pi remains the supported default.
- **Guided project setup:** a first real setup (a pnpm client plus a uv server) took a sandbox script, PATH, allowlist, staged packages, a saved browser image and a hand-written acceptance adapter. Candidates, roughly in order of effort:
  - `flowline setup` reads CI workflows, manifests and lockfiles and proposes `commands.setup`, `gates`, `commands.env.PATH` and `sandbox.allowlist` for the human to confirm, rather than leaving placeholders.
  - Derive PATH and allowlist from a declared toolchain (for example `node@24`, `pnpm@11`, `uv`) instead of asking users to work out install directories and download hosts.
  - Templates per stack (Node/pnpm, Python/uv, Go, a two-language monorepo) for the sandbox setup script and the offline acceptance adapter, including a browser check.
  - `flowline assets` to stage an acceptance toolchain (runtime, locked packages, browser image) and restage when a lockfile changes.
  - A setup skill an agent can follow, as an option — the written guide and templates must stay enough on their own.
  - When `commands.setup` fails, append the sandbox's blocked hosts (`sbx policy log fx-<item> --json`) to the error, so the board says what to add to `sandbox.allowlist` instead of a bare `curl: 403`.
  - A dry-run that creates a sandbox, runs `commands.setup` and the gates on `origin/<base>`, and reports missing hosts or tools before the first work item.
- **Linear and Jira trackers:** add adapters for issues/tickets and delivery once their claim, status and completion behavior is mapped to the [tracker contract](tracker.md). Until then, projects can supply their own tracker adapter.
