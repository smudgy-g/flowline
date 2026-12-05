# Board restyle

The board takes the look of the "Flowline board redesign" design canvas (https://claude.ai/artifact/723LAWD92LoQXKWZqffU94, artifact slug `30bc030b-ad4b-420b-b3c6-4bb2ba27b76f`; its artboards are `project/Main.dc.html` (Board), `project/NewItem.dc.html` and `project/WorkItem.dc.html`, readable with the artifacts tools' `read_file`). **This is a restyle only: no behaviour changes.** Every element of the design maps to an action or a field the board already has, or it is left out. Where the design shows something Flowline doesn't have (item types, filters, an add-to-stack select, a criteria checklist that ticks off), it is not built; see [future improvements](future.md).

It is done in the current front end (`src/board/index.html`, `app.js`, `style.css`, `diff.html`), before the move to Vite; the tokens below carry over to it unchanged.

## Tokens

All colours as CSS variables in `style.css`, replacing today's set. Values from the design:

| Role | Value |
| --- | --- |
| Page background | `#0b0c0e` |
| Panel (modal, header strip) | `#111316` |
| Card | `#15171b` |
| Raised (chips, neutral buttons) | `#1d2025` / `#1f2227` |
| Lines | `#1f2227` (dividers), `#24272d` (card borders), `#30343b` (button borders) |
| Text | `#e8e9ec`; strong `#eceef1`; secondary `#b4b9c0`; muted `#8b919a`; faint `#7d838c` |
| Accent / done (green) | `#3ecf8e`, text on it `#06281a`, light text `#6ee7b7`, box `#0f1f18` with border `#1f4d38` |
| Needs you (amber) | `#f5a524`, text on it `#1f1300`, light text `#f5b94a`, box `#2a1f0a` with border `#5a4316` |
| Running (blue) | `#60a5fa`, light text `#93c5fd`, box `#111a26` with border `#1f3a5c` |
| Build stage, stacks (violet) | `#a78bfa`, light `#c4b5fd` |
| Stuck (red) | `#f87171`, light text `#fca5a5`. The design has no red box; use `#241416` with border `#5c2a2a`, to match the others. |

- **Fonts:** Inter (400–700) for text, JetBrains Mono (400–500) for ids, branches, paths and code, from Google Fonts. They replace Space Grotesk.
- **Sizes:** 13px body. Cards with 12px corners and 12px padding. Buttons 36px high (32px on cards) with 8–9px corners. Pills and chips fully rounded.
- **Focus:** a 2px green outline on `:focus-visible`.
- **Links:** green (`#3ecf8e`, hover `#6ee7b7`).

## Icon

The design's mark replaces the old one everywhere. It is three strokes, `M3 7h10 M3 12h18 M11 17h10`, on a 24×24 box, stroke `#3ecf8e`, width 2, round caps.

- One file, `src/board/flowline-mark.svg`, used as the favicon (green reads on light and dark tabs, so one file does both) and as the header logo on the board and diff pages. It is served by the existing `/board/icon/:name` route.
- Delete `flowline-mark-white.svg`, `flowline-mark-simple-black.svg` and `flowline-mark-simple-white.svg`.
- Use the same mark wherever else Flowline shows a logo (Studio, README), if it shows one.

## Board

**Header** (one row, wraps on narrow screens): mark + "Flowline", then `repo → base` in mono, with the base in a small boxed chip. Then today's factory and count pills, restyled, and the "updated" time. On the right, the buttons that are in the side nav today: **Pause all** / **Resume all** (outline), **Friction** (outline, opens today's cross-item friction view), **New stack** (neutral) and **New item** (green). The side-nav explanations become the buttons' `title` tooltips. The side nav is removed.

**Notice** banner: unchanged content, styled as a bordered panel under the header.

**Columns:** 5 stages instead of 9, grouped in the front end. The server's `COLUMNS` stay as they are.

| Stage  | Today's columns | Dot colour     |
| ------ | --------------- | -------------- |
| Intake | Items, Stacks   | grey `#9aa0a8` |
| Plan   | Plan            | blue           |
| Build  | Code, Tests     | violet         |
| Review | Review, Your OK | amber          |
| Ship   | UAT, Draft PR   | green          |

- Each stage header is a pill: a coloured dot, the name and a card count. The count badge turns amber when any card in the stage needs you. Pills are joined by a dashed line, and each pill has its sub-column names under it ("Code · Tests").
- Each card shows its own column ("Your OK", "Draft PR") at its top right, so nothing is lost by grouping. Cards keep today's order within a stage.
- Five columns on wide screens, 2 under ~980px, 1 under ~560px. An empty stage shows a dashed "Nothing here right now" box.

**Cards:** the design's card around today's content.

- Top line in mono: the issue id, then how long ago (`since`) and the tracker link when there is a `url`. The column name sits on the right.
- Title, then the status line in the colour of its kind: needs = amber, running = text with a spinner, stuck = red, done = green, paused = muted with a pause icon.
- Border: amber when it needs you, green when done, red when stuck. Otherwise the plain card border.
- The lane (Fast / Standard) as a chip where the design shows a type chip.
- Clicking the card opens it, as today. No new buttons on the card.

**Stacks:** same behaviour as today (in Intake, members are their own cards in their stages). The stack card takes the card style with the violet stack icon; its body is today's member list, restyled.

**Footer:** the Studio link, moved from the side nav.

## Card view

Today's modal, laid out as the design's Work item detail. Content and actions stay as they are; only their place and look change.

1. **Header:** the id and opened-ago in mono, the title, then chips for the lane and the branch. A close button on the right.
2. **Stepper:** the 5 stages as bars. Stages before the card's are done (green tick), its own is current (blue spinner if running, amber if it needs you, red if stuck), and later ones are grey. Under each bar, today's column and status text where it applies.
3. **Now box:** coloured by the card's kind (blue running, amber needs you, green done, red stuck, grey paused). It holds today's status and ask text (`.ask`, the error, the waiting reason) and **today's actions for that state**: the main button, the reason textarea, and secondary buttons such as Retry, Recreate sandbox, Proceed, Split into PRs, and Approve on the latest UAT journeys. Main button styles: green for the forward action when done, amber for an approval, neutral otherwise.
4. **Tabs** over today's sections, each shown only when the card has that content:
   - **Brief**: the work item (today's "The issue", and the item body a card shows before it starts), rendered as formatted Markdown rather than plain text.
   - **Plan**: what changes, how it's tested, building blocks, and the plan editor when the plan is being agreed.
   - **Changes**: review notes, changed files, Open the diff / Open in editor, coder steps, what the coder said last, live test output.
   - **Friction**: today's per-item friction section, with its counts shown as chips.
   - **History**: today's history list.

   It opens on the tab for the card's state: Plan while planning or agreeing a plan, Changes from Code onwards, Brief otherwise.

5. **Footer:** Abandon… as a quiet red text button on the left. Pause / Resume, Open delivery note / Open the change / PR links, and Close on the right.

Stack cards and the design or friction-only views use the same frame (header, Now box, sections) without the stepper.

## New item and New stack

Same modal, same fields and validation, same behaviour. It is styled like the design's form:

- Small caps "New work item" / "New stack" over a heading line.
- Labels at 12px over inputs on the page-background colour, with a green focus border.
- Hints after the label in faint text ("Why · the problem today").
- Today's list rows (acceptance criteria, PRs in order) styled as the design's criteria rows, with today's "+ Add".
- The optional fields stay where they are.
- Cancel (outline) and Create (green) in a footer.

## Everything else

The diff page, Studio's board link, the friction view, and the issue-preview form take the new tokens, fonts and icon. Their layout stays as it is.

## Left out of the design

These would be new behaviour, so they are not part of this restyle:

- Filter pills (All / Stacks / Work items): planned, see [future improvements](future.md).
- Item types (Feature / Bug / Chore): see [future improvements](future.md).
- Clicking a stage pill to show its explanation.
- Sorting cards that need you to the top.
- Adding an item to an existing stack.
- A "Done when" checklist that ticks off as acceptance passes.
- Summary tiles on a Tests tab.
- Merging duplicate friction reports.
- "This repo / Flowline" as a toggle (the friction actions stay as they are, restyled).
- The slide-over panel for New item.
