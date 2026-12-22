# Work item slideover with one clear next step

### Why

An open card is one long modal. At plan approval the planner's question, ten minor notes, a text box and the button sit in one box, then the plan, findings and ADRs follow in a single scroll. The developer can't quickly see what to do next.

- The same question can appear three times: as a blocking question, an open question and a reviewer finding.
- Only the Brief tab renders Markdown. Plans, designs, findings and ADRs show raw `##`, `**` and backticks.
- One button changes from Approve to "Send back with this note" as you type.
- The planner's questions are paragraphs, with the choices buried in the text.
- The board redraws an open card by replacing its HTML. A typed note is lost if the card's state changes after you click out of the text box. The new card has more to lose: picked answers, typed answers, changes asked for on a step.

### Outcome

The board is a Vue app. Opening a card shows a slideover from the right that answers, in order: does this need me, what do I decide, what happens after. Details are one click away in a nested slideover.

Agreed decisions, for every PR:

- **Layout, top to bottom:** a header (the stack's name as a link and "PR n of m" for a stack member, the title, the five stages, a "…" menu, Close); the one ask; a short summary; rows that open details; a footer that is always visible, with the actions and what happens next.
- **One nested level.** A details slideover never opens another.
- **Vue and Nuxt UI, without Nuxt.** The latest stable versions on npm on 2026-12-22, pinned exactly: `vue` 3.5.48, `@nuxt/ui` 4.13.3, `vite` 8.4.5, `@vitejs/plugin-vue` 6.1.2, `tailwindcss` 4.3.5, `markdown-it` 15.2.0, `@iconify-json/lucide` 1.2.168 (1.2.169 came out that morning, and pnpm holds back releases that new). No release candidates: Vue 3.6 is still one.
- **The dependencies are already on `main`** when this stack starts, as dev dependencies. They were committed by hand in `chore(deps): vue, vite and nuxt ui for the board, as dev dependencies`, and `flowline assets` restaged the offline store from that lockfile before the stack was filed. No PR changes `package.json` dependencies or `pnpm-lock.yaml`: the offline acceptance installs from what was staged for `main`. A PR that needs another package stops and asks.
- **No `vue-router`:** the Nuxt UI plugin runs with `router: false`.
- **Hono stays the server.** The `/api` routes and their data keep their shape unless a PR below says otherwise.
- **Vite builds the board into `dist/board/`** as part of `pnpm run build`, and the installed package ships only the built files. The board's Vue source is plain JavaScript under `src/board/`, as today.
- **The server serves the `board/` folder next to it, built or not.** Run from the package, that is Vite's build in `dist/board/`. Run from source (`src/cli.ts`, as the tests do), it is the Vite entry `src/board/index.html` unbuilt: the page shell (header, `<h1>`, the ids the acceptance adapter reads) and every `/api` route work, but Vue does not run. The server never builds the board or runs Vite itself. `test/board-process.test.ts` checks the shell and the API, not the board's script. To work on the board, a contributor runs `vite`, which forwards `/api` to a running board. The browser test of the built board is the acceptance adapter's.
- **The board reads its settings from `/api/data`,** which already returns `repo` and `base` and gains `editor` (true when `config.editor` is set). The server stops replacing `{{repo}}`, `{{base}}` and `{{editor}}` in the board's script; `{{repo}}` and `{{base}}` stay in `index.html`, which Vite does not rename.
- **Nuxt was considered and not chosen.** It would replace Hono, and the board server also runs the work items, prunes sandboxes and has routes that `test/board-friction.test.ts` and `test/fast-lane.test.ts` call directly. It would also change how `flowline server start` and the package start the board. It may suit the roadmap's "more board pages" idea later; Vue components move into it unchanged.
- **Nothing is fetched from the internet for icons, scripts or components.** Icons are bundled. The two Google Fonts links stay as they are.
- **One state, many views.** What the developer types or picks lives in Vue state, never only on the page, so a board refresh (the board's data reloading every few seconds) can't lose it. Reloading the page may.
- **`GET /` keeps what the acceptance adapter checks,** since a work item can't edit `.factory/`: the literal `<h1>Flowline</h1>` in the served HTML; on the rendered page, an element with `id="updated"` whose text begins `Updated ` and a digit directly after its opening tag, and an element with `id="pause-all"`. Once Vue draws the header, `index.html` keeps the logo and `<h1>Flowline</h1>` inside the element Vue mounts on, shown until Vue replaces it with its own header.
- **The board keeps its colours and fonts,** through Nuxt UI's theme.
- **Every state a card can be in works in the slideover,** with the actions `src/board/app.js` offers for it today, not only plan approval: not started (Start, for an item and a stack); writing the plan or the design yourself; plan approval; design approval; check approval; failed check; outcome approval; size limit; by-hand step; failed final check; a stack member still running; paused; running; done (Clean up, Create draft PR, Open the change); and stuck: an error (Retry, Recreate sandbox), a changed item (Retry, Send back), the build-round limit, no change (Retry, Proceed), unreadable review findings (Retry) and a run stopped mid-step (Restart).
- **Runs saved before this change still open** and can still be approved or sent back.
- **This stack is agreed new behaviour,** so the "Board design" rule in `docs/community/contributing.md` does not limit it to what the board does today.
- **Reading the full plan is optional before approving.** The ask, the overview, the size and the step count show first; the full plan is one click away, and Approve never waits for it to be opened.
- **What the design shows, in words:**
  - The ask is a coloured tag ("Needs you" in amber, "Working" in blue), a one-line title such as "Answer one question so the planner can finish" or "Approve the plan", and one sentence on what happens next.
  - A planner's question is a box under the ask: the question, its `why`, its options as radio rows each showing the label and its effect, and "Something else" last. A question that covers findings links to them ("See the findings"), which opens Reviewer findings.
  - Under the ask, "The plan in short" (the design in short for a stack) holds the overview, then one line of facts: the estimate against the limit and the number of steps.
  - The footer's line says what is left or what comes next: "1 question to answer", "Ready to send, with 2 changes", "Next: the coder starts", and on a running card "You can close this. The board keeps you posted." with no buttons. With questions open, the buttons are Send to planner, enabled once every question is answered, and Approve anyway, disabled once anything is answered or a change is asked for.
  - The "…" menu holds Pause after this step, Split into PRs… (at plan approval) and Abandon….
  - A details slideover has "Back to <the card's title>", a title, one line on what it holds, and collapsible sections with the first one open. A section where a change can be asked has "Ask for a change here"; a section with a change written shows "Change asked". The changes are listed in the first slideover under "Changes you're asking for", each with its section's title.
  - A stack's card says "Stack" where a member says "<stack> / PR n of m", has no stages, and offers the PR list choice as a question with two options: your current list and the reviewers' list.

The design's source is `design.html` beside this spec: one page whose starting `mode` (`question`, `ready`, `stack`, or `question` with the full plan open) gives the four views. Read it for wording, sizes and layout; build with Nuxt UI's components, never by copying its inline styles. It does not run here, as its runtime is left out. Its colours are the board's own (`src/board/style.css`). The developer can open it at https://claude.ai/artifact/EyFWan9XUmRpxqYXwHhn7E.

### Acceptance

- Opening a card that waits for the developer shows what they must do, without scrolling, in a 1440 by 900 window
- The actions for the current step stay visible while the slideover's content scrolls
- Plans, designs, findings and ADRs show formatted headings, lists and code, with no raw Markdown marks
- A planner's question can be answered by picking an option or by typing an answer
- A question that a reviewer also raised appears once in the ask
- Every state a card can be in still offers the actions it offers on the board today
- With api.iconify.design unreachable, every icon still shows
- Text typed or picked on a card survives every board refresh, including one that changes the card's state
- At 390 px wide the slideover fills the window and nothing is cut off
- The user docs describe the new card, and `docs/reference/internals.md` describes how it is built

### Out of scope

- Editing the work item from an answer. An answer reaches the planner; it does not change the item's acceptance, which the developer still corrects in the tracker.
- Nuxt itself, server rendering, a router, or new board pages
- Redesigning the columns, the New item form or the Friction overview: the last PR moves them to Vue looking and working as they do now
- The diff page, which stays as it is
- Options to pick from at stops other than the planner's blocking questions
- Changing how the coder receives the plan: its numbered steps stay Markdown text

### PRs in order

#### Vue, Vite and Nuxt UI run on the board

##### Why

The slideover needs a build step and a place to mount before any of it can be built.

##### Outcome

`pnpm run build` builds a Vue app with Nuxt UI into the board, and the served page loads it beside today's `src/board/app.js`. Nothing the developer sees changes yet. The checks and tests that read the board's files from source work on a fresh clone.

##### Acceptance

- The board looks and works as it did before: columns, filters, cards, New item, Friction and the diff page
- The served page loads the built Vue app with no errors in the browser console
- The page makes no request to another host except for its two Google Fonts links
- `pnpm install --frozen-lockfile` then `pnpm run check` passes on a fresh clone, with no other command first
- A package made with `npm pack` and installed elsewhere serves the board, and installs none of the front-end packages
- `docs/community/contributing.md` says how to work on the board with Vite

#### Cards open in a slideover with a fixed footer

##### Why

The next step is buried between notes, one button changes meaning while you type, and most Markdown shows raw.

##### Outcome

Clicking a card opens a Nuxt UI slideover from the right, about 660 px wide, in place of the modal. The ask is the first thing in it, and the actions sit in a fixed footer beside one line on what happens next. Approve and Ask for changes are separate buttons. Pause, Split into PRs and Abandon move into the "…" menu. The existing tabs stay below the ask until the next PR. One renderer, `markdown-it` with raw HTML off, formats all agent and item text. Logs, diffs and text being edited stay as they are.

##### Acceptance

- Clicking a card opens the slideover from the right, with the board still visible behind it on a wide window
- Close, Esc and a click on the board each close it, and focus returns to the card
- Text typed but not sent is still there when the card is opened again, until the page is reloaded
- A board refresh never moves the reader's scroll position
- At plan approval the footer shows Approve plan and Ask for changes; Ask for changes opens a text box and Send back
- While there is unsent text, Approve is disabled, so a note is never dropped
- A card with a check still lets the developer send a note to the planner, the tester or both
- Pause, Split into PRs (at plan approval) and Abandon are in the "…" menu, and Abandon still asks for confirmation
- A running card says there is nothing to do, and offers no approval
- When reviewers propose another PR list for a stack, the developer picks a list, then presses one Approve design button
- A plan with numbered steps and nested bullets shows the steps numbered 1, 2, 3 with the bullets indented under them
- A design's `##` lines and an ADR's title and sections show as headings
- Text holding `<img src=x onerror=...>` or `<script>` shows as text and runs nothing, and a link with a `javascript:` address is not clickable

#### Details open in a nested slideover

##### Why

Below the ask, everything is one long scroll. The developer needs to choose what to read.

##### Outcome

Rows with counts replace the tabs, in two groups. "Check before you approve" holds the full plan or design, decisions to record and reviewer findings. "Background" holds the brief, tests, minor notes, friction and history. Minor notes has a "Choices the planner made" section: the plan's open questions, each with the default the planner chose. After the build, changes come first. A row opens a second slideover on top, with collapsible sections and a Back button. In the plan, the design and each decision to record (ADR), the developer can ask for a change on one section; these join the note that is sent back, each under its section's or ADR's title.

##### Acceptance

- Each row shows its name and, where it is a list, how many entries it has; a row with nothing in it is not shown
- Opening a row slides a second panel over the first, and Back or Esc returns to the first at the same scroll position
- The full plan shows one collapsible section per numbered step, and a plan without numbered steps shows as one section
- A change asked for on a step is listed in the first slideover before sending, with the step's title
- A change can be asked for on one proposed ADR, and is sent back under the ADR's title
- Sending back includes every step's change with its step title, and the planner receives them all in one note
- Minor notes, friction and the planner's open questions are never shown inside the ask; the open questions are in the "Choices the planner made" section of Minor notes
- With a keyboard alone, the developer can open a row, read it, go back and approve

#### Planner questions come with answers to pick

##### Why

A blocking question is one long string. The developer has to find the choices in it and write the answer from nothing.

##### Outcome

Each of the planner's blocking questions follows a contract that Flowline checks, in the `check` schema in `src/submit.ts`, where `blocking` is a list of strings today:

- `question`: one sentence
- `why`: what goes wrong if it stays open
- `options`: up to four, each with a `label` and its `effect`; may be empty
- `recommended`: optional, which option the planner would pick

The board always adds "Something else" with a text box, so agents never define it. With no options, only the text box shows. Answers go back as each question followed by its answer, in the same send-back note the board sends today. Problems Flowline itself adds to this list, such as a protected path, show as questions with no options.

##### Acceptance

- A question shows its options to pick from, the recommended one marked, and "Something else" last
- No option is picked until the developer picks one
- Picking "Something else" shows a text box, and an empty text box does not count as an answer
- A question with no options shows only a text box
- With several questions, Send to planner is enabled only when each has an answer
- The planner receives every question with its picked option's label and effect, or the typed answer
- Approve anyway is still possible while questions are open and nothing is answered
- A plan check whose question lacks `why`, has five options, or recommends an option that doesn't exist is refused, and the agent is told what to fix
- A saved run whose questions are plain strings shows each as a question with a text box
- `read_item` in the MCP server and the item's history show each question with its options

#### A short summary, and each question once

##### Why

The plan has no short version, findings have no title to scan, and a question the reviewers also raised is shown again as a finding.

##### Outcome

The planner adds an `overview` to its plan, read by `parsePlan` in `src/rules.ts` beside `summary` and `tests` (the plan is not a `submit.ts` submission): at most three plain sentences on what changes, for someone who won't read the steps. Each reviewer finding gets a short `title`, in the `review` schema in `src/submit.ts`. The planner's final check is given the plan's open questions and the reviewers' open findings as two numbered lists. Each blocking question can name, by those numbers, the open questions and findings it covers (`coversQuestions`, `coversFindings`; a number outside its list is refused, and the agent is told what to fix). The slideover shows the overview under the ask, findings by title, and a covered open question or finding only through its question.

##### Acceptance

- The slideover shows the overview, the estimated size against the limit and the number of steps, before any row
- A plan with no overview (a saved run, the developer's own plan, one from `revise_plan`) shows its scope line instead
- Each reviewer finding is listed by severity and title, and opens to its full description and file
- A saved finding with no title shows the start of its description
- A finding covered by a question says so in the findings list, and is not repeated in the ask
- The question says that reviewers raised it too
- A finding no question covers still counts as open in the row's count
- An open question a blocking question covers is not listed in "Choices the planner made", and the blocking question says the planner had chosen a default for it
- The coder still receives the plan's numbered steps and tests unchanged

#### The rest of the board moves to Vue

##### Why

Two ways of drawing the board side by side is more to maintain than either one.

##### Outcome

The header, filters, columns, cards, New item form and Friction overview are Vue components that look and work as they do now. `src/board/app.js` and the CSS nothing uses any more are deleted.

##### Acceptance

- The header's counts, Pause all, filters, five stages and cards show the same information as before
- Creating an item and a stack from the board files the same body as before
- The Friction overview groups reports by kind, and each report's actions still work
- Text typed in the New item form survives a board refresh
- `src/board/app.js` is gone, and no page loads it
- The acceptance adapter passes with `.factory/` unchanged
- `docs/reference/internals.md` describes the Vue board, and the roadmap's "More board pages, then a front-end framework" idea keeps only the board pages and the warning about authentication
- This spec is folded into the user docs and `docs/reference/limits.md`, `docs/specs/work-item-slideover-stack/` is deleted, and its entry is gone from Next in `docs/community/roadmap.md`

### Lane

standard

### Acceptance mode

build
