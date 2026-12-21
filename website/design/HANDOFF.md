# Flowline website: design handoff

Mockups: https://claude.ai/artifact/FDVLBRP5GMwYjRKAAyzCmq
The `.dc.html` files here are the source of each artboard. They are HTML with inline styles, plus a small logic class at the bottom. Read them as a spec, not as production code.

## Pages
| File | Route | Notes |
|---|---|---|
| Main.dc.html | `/` | Landing |
| HowItWorks.dc.html | `/how-it-works` | Five-step lane, stacks, what runs where |
| GettingStarted.dc.html | `/getting-started` | Requirements + 5 numbered steps |
| Setup.dc.html | `/docs/...` | Docs layout: section tabs on top, section sidebar, "On this page" rail, prev/next |
| MobileMenu.dc.html | — | Header at < 900 px: logo + menu button, links in a drop-down panel |

## Docs structure (tabs → pages → source in the flowline repo)
- Get started: Introduction (README.md), Installation (docs/setup.md), Your first work item (docs/config.md)
- Setup: Prepare a host, Models and sign-in, Sandbox kit, Project secrets, Acceptance adapter, Project docs for agents (docs/setup.md, docs/config.md, README.md)
- Integrations: Trackers (docs/tracker.md), MCP for your agent (docs/mcp.md)
- Reference: config.json (docs/config.md), CLI commands (README.md), Known limits (docs/limits.md)
- Community: Contributing (docs/contributing.md), Roadmap (docs/roadmap.md)

## Tokens
- Background `#0b0c0e`; raised surface `#101215` / `#121418`; borders `#1f2227`, `#23262c`, strong `#30343b`
- Text `#e8e9ec`; secondary `#a8aeb6`; muted `#8a9099`
- Accent green `#3ecf8e` (hover `#6ee7b7`, text on green `#06281a`, tint bg `#0f1d15`, tint border `#23452f`)
- Amber `#f5b544` only for human approval gates (tint bg `#2a2110`, border `#5a4418`)
- Fonts: Inter 400/500/600/700; JetBrains Mono for code and paths
- Radius: 8 px buttons, 10 px code blocks, 12–16 px cards, 20 px big CTA panels
- Content width 1200 px (docs 1360 px); breakpoint 900 px (nav → menu button, grids → 1–2 columns)

## Shared pieces
Header (logo, 3 links, GitHub + Get started buttons, mobile menu), footer (brand blurb, Product / GitHub / Support columns, © 2025, Report an issue → github.com/smudgy-g/flowline/issues/new), code block, step card, callout.

## Open decisions
- Copyright year: 2025 as asked, or 2026
- Where the site lives: recommended `website/` in the flowline repo, rendering `docs/` directly
