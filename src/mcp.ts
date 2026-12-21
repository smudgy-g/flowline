// `flowline mcp`: an MCP server over stdio (newline-delimited JSON-RPC 2.0, MCP 2025-06-18) for the developer's own
// agent: it reads the project's knowledge, checks a draft work item and files a ready one through the tracker, and
// proposes a revised plan to the running board (docs/integrations/mcp.md). stdout carries
// only protocol messages; anything else goes to stderr.
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { z } from "zod";
import { config, projectRoot, stateRoot } from "./config.ts";
import { checkDir, readCheck, realOps } from "./ops.ts";
import {
  ADR_DIR,
  ADR_DRAFT,
  adrMeta,
  CatalogChange,
  catalogEntries,
  catalogLine,
  markUpdates,
  validChanges,
  CONTEXT_PATH,
  docsSection,
  itemTemplate,
  parsePrimitives,
  parseTerms,
  PRIMITIVES_PATH,
  PRIMITIVES_USE,
  RETIRED_PATH,
  RETIRED_TERMS_PATH,
  TermChange,
  termEntries,
  termLine,
  protectedEdit,
  isStack,
  itemChanges,
  readiness,
  SECTIONS,
  acceptanceLevel,
  ACCEPTANCE_NOTES,
  checkSummary,
  finalNote,
} from "./rules.ts";
import { ItemType, tracker } from "./tracker.ts";

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

const INSTRUCTIONS =
  "Flowline is the software factory for this repository: requests to build, fix or plan something here become Flowline work items. The developer defines the work, Flowline proves it (sandbox, checks, review, acceptance, human approval). Before drafting a work item, read the project's decisions (ADRs) and primitives catalog with read_docs, and follow them: reuse a listed primitive rather than writing a new one. Fill the template from read_template, and run check_item on the draft. Create an item with create_item only when the developer asked for it, with its type (feature, bug or chore) from what they asked for, once check_item says it is ready; the tracker files it, never write .factory/items yourself. read_item shows an item and its run (the plan, what it waits on). Correct an item with update_item, or propose a revised plan for a run waiting at plan approval with revise_plan, only as the developer asked; approvals and send-backs stay the developer's, on the board.";

/** The base branch's knowledge, pinned like the runs read it. */
const knowledge = () =>
  realOps.knowledge(config.base).catch((e: Error) => {
    if (/not a valid object name|invalid object name/i.test(e.message))
      throw new Error(
        `No local branch ${config.base}, which the docs are read from: fetch it (git fetch origin ${config.base}:${config.base}) or set base in .factory/config.json`,
      );

    throw e;
  });

/** A run as the board loads it, read-only: its view, lane state and stack state. null when there is none. */
async function runOf(id: string) {
  // No database yet: nothing ever ran here, and opening one would create it.
  if (!existsSync(`${stateRoot}/factory.db`)) return null;

  const runs = await import("./runs.ts");
  // The board process may hold the same database open: libsql sets WAL and a busy timeout, and this only reads.
  opening ??= (async () =>
    runs.createFactory(realOps, (await import("./database.ts")).databaseUrl))();
  const factory = await opening;
  const runId = runs.runIdFor(id);
  const v = await runs.view(factory, runId);

  if (!v) return null;

  return {
    v,
    lane: v.workflow === "lane" ? await runs.laneState(factory, runId) : null,
    stack: v.workflow === "stack" ? await runs.stackState(factory, runId) : null,
  };
}

let opening: Promise<import("./runs.ts").Factory> | undefined;

/**
 * Sends an action to the running board, as its card does: the run lives in the board process, so only the board
 * resumes it. The board this project started (`flowline server start`).
 */
async function boardAct(item: string, body: object) {
  const { owned } = await import("./board-process.ts");
  const board = await owned();

  if (!board) throw new Error("No server is running for this project. Start the server: flowline server start");

  let response: Response;

  try {
    response = await fetch(`http://127.0.0.1:${board.port}/api/act/${encodeURIComponent(item)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("No server is running for this project. Start the server: flowline server start");
  }

  if (response.status === 409)
    throw new Error("The run moved on since it was read: read_item again.");

  if (!response.ok)
    throw new Error(
      ((await response.json().catch(() => ({}))) as { error?: string }).error ??
        `The board answered ${response.status}`,
    );
}

/** The tracker the item tools go through, where runs are read from, and the board; a test swaps them for fakes. */
export const using = { tracker, runOf, boardAct };

/** The tracker's section names a correction may replace. */
const SECTION_NAMES: string[] = Object.values(SECTIONS);

/**
 * `body` with the text under `### <name>` replaced, as trackers/local.mjs's section verb does it: up to the next
 * `##`/`###` heading (a local item's comments start with `## comment`; tracker.read joins them with `---`).
 */
function replaceSection(body: string, name: string, text: string) {
  const heading = new RegExp(`^###\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m");
  const match = heading.exec(body);

  if (!match) return null;

  const start = match.index + match[0].length;
  const next = body.slice(start).search(/^(?:#{2,3}\s+|---\s*$)/m);

  return `${body.slice(0, start).trimEnd()}\n\n${text.trim()}\n\n${next === -1 ? "" : body.slice(start + next)}`;
}

const IN_PROGRESS =
  "A run already started for it holds the copy of the item it read when it started. Before its plan is approved, sending the plan back on the board re-reads the item, so the planner revises against the correction. After approval the run keeps its copy (its acceptance criteria are what the tester judges): abandon the run and start the item again so it reads the corrected item; the board's card offers Abandon and restart.";

const list = (items: unknown[] | undefined, line: (x: any) => string) =>
  items?.length ? items.map((x) => `- ${line(x)}`).join("\n") : "";

/** What a run is at and what it needs from the developer, as the board's card and modal show it. */
async function describeRun(
  run: NonNullable<Awaited<ReturnType<typeof runOf>>>,
  item: { title: string; body: string; comments: string[] },
) {
  const { stepOf, WAITS } = await import("./board.ts");
  const { v, lane, stack } = run;
  const w = v.waiting as Record<string, any> | undefined;

  const plan = (w?.kind === "plan-approval" ? w.plan : lane?.plan) as
    | { summary: string; tests: string }
    | undefined;

  const findings = (w?.findings ?? []) as { severity: string; description: string; file?: string; line?: number }[];
  const copy = (lane?.issue ?? stack?.issue) as typeof item | undefined;
  const changed = copy ? itemChanges(copy, item) : [];

  return [
    `## Run ${v.runId}`,
    `${v.workflow === "stack" ? "A stack" : `Column: ${v.status === "success" ? "Draft PR" : stepOf(v.workflow, v.step).column}`}; status: ${v.status}${v.step ? `, at step ${v.step}` : ""}${lane?.lane ? `; ${lane.lane} lane` : ""}.`,
    w &&
      `Waiting on the developer: ${WAITS[w.kind]?.ask ?? WAITS[w.kind]?.stuck ?? w.kind} (${w.kind}). ${w.message ?? ""}${WAITS[w.kind]?.ask ? " Approve or send it back on the board." : ""}`,
    (lane ?? stack)?.issue &&
      ACCEPTANCE_NOTES[acceptanceLevel(config.acceptance, (lane ?? stack)!.lane ?? "fast", (lane ?? stack)!.issue.body)],
    v.error && `Error: ${v.error}`,
    v.prUrl && `Delivered: ${v.prUrl}`,
    w?.scope && `This PR is one part of a split: ${w.scope}`,
    w?.given && "The plan is the developer's own, as written: the planner checked it and changed nothing.",
    w?.blocking &&
      (w.blocking.length
        ? `### The planner's questions (correct the item or answer them, then send the plan back)\n${list(w.blocking, String)}`
        : "The planner's check: ready."),
    w?.minor?.length && `### Minor notes (not blocking)\n${list(w.minor, String)}`,
    w?.estimate && `The planner estimates about ${w.estimate} changed lines (limit ${w.limit}).`,
    w?.slices?.length &&
      `### Over the limit: ${w.splitMode === "auto" ? "approving splits it into these PRs" : "the planner proposes these PRs (Split on the board, or approve to build it whole)"}\n${list(w.slices, (s: any) => `${s.title}: ${s.acceptance.join("; ")}`)}`,
    w?.questions?.length &&
      `### Open questions (the plan uses the defaults given)\n${list(w.questions, String)}`,
    plan && `### What changes\n${plan.summary}\n\n### How it's tested\n${plan.tests}`,
    lane?.check &&
      `### The item's check${lane.check.approved ? " (approved)" : ", approved with the plan"}: written by the tester, never shown to the coder\n${checkSummary(lane.check, await readCheck(checkDir(lane.workItem)))}`,
    stack?.check &&
      `### The stack's check${stack.check.approved ? " (approved)" : ", approved with the design"}: written by the tester for the whole's criteria, run in the final check\n${checkSummary(stack.check, await readCheck(checkDir(stack.branch.replace(/^stack\//, ""))))}`,
    stack?.final && `### Final check of the whole\n${finalNote(stack.final)}`,
    w?.kind === "final-failed" &&
      "Add a fix PR on the board appends a member scoped to this failure; or run the final check again.",
    w?.reliedOn?.length && `Relies on ADRs: ${w.reliedOn.join(", ")}.`,
    w?.usesPrimitives?.length && `Uses primitives: ${w.usesPrimitives.join(", ")}.`,
    w?.carried &&
      "The ADRs, catalog and glossary changes below were drafted with the plan this one replaced: check they still match it.",
    w?.adrs?.length &&
      `### Decisions to record (approving the plan approves them)\n${w.adrs.join("\n\n")}`,
    w?.newPrimitives?.length &&
      `### Catalog changes proposed (approving the plan proposes them; the outcome confirms them)\n${list(validChanges(w.newPrimitives), catalogLine)}`,
    w?.newTerms?.length &&
      `### Glossary changes proposed (approving the plan approves them)\n${list(validChanges(w.newTerms, TermChange), termLine)}`,
    w?.findings &&
      `### Reviewers: ${findings.length ? `${findings.length} still open` : "nothing open"}\n${list(findings, (f) => `${f.severity}: ${f.description}${f.file && f.file !== "issue" ? ` (${f.file}:${f.line})` : ""}`)}`,
    w?.unreviewed?.length &&
      `Submitted nothing valid after a retry: ${w.unreviewed.join(", ")} (skipped).`,
    w?.proposedPrs?.length && `### The reviewers propose splitting it into PRs\n${list(w.proposedPrs, String)}`,
    (w?.lowNotes ?? lane?.lowNotes)?.length &&
      `### Review notes (not blocking)\n${list(w?.lowNotes ?? lane?.lowNotes, String)}`,
    w?.kind === "outcome-approval" && w.files?.length && `### Changed files\n${list(w.files, String)}`,
    w?.kind === "findings" && w.reply && `### What the reviewer wrote\n${w.reply}`,
    lane?.coderReply && `### What the coder said last\n${lane.coderReply}`,
    (w?.design ?? w?.draft ?? stack?.design) &&
      `### Design${w?.kind === "design" ? " (draft)" : ""}\n${w?.design ?? w?.draft ?? stack?.design}`,
    stack?.members?.length &&
      `### PRs in order${stack.branch ? ` on ${stack.branch}` : ""}\n${stack.members.map((m: any, i: number) => `${i + 1}. ${m.title}${m.byHand ? " (by hand)" : ""}${m.number ? ` [${m.number}]` : ""}${i < stack.current ? " (done)" : i === stack.current ? " (now)" : ""}`).join("\n")}`,
    w?.proposed?.length && `### The reviewers' proposed PR list\n${list(w.proposed, (m) => m.title)}`,
    changed.length &&
      `The run works from the copy of the item it read when it started, which differs from the item above (${changed.join(", ")}). ${!stack && !lane?.plan ? "Sending the plan back on the board re-reads the item." : "The run keeps its copy: abandon it and start the item again to use the corrected item."}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const unready = (missing: string[]) =>
  `The item is not ready:\n${missing.map((m) => `  - ${m}`).join("\n")}`;

type Tool<S extends z.ZodType = z.ZodType> = {
  description: string;
  input: S;
  run: (args: z.infer<S>) => Promise<string> | string;
};

const tool = <S extends z.ZodType>(t: Tool<S>) => t as unknown as Tool;

/** The tools, by name. A thrown error is reported to the agent as a failed call. */
export const tools: Record<string, Tool> = {
  read_docs: tool({
    description: `Use before drafting or planning any work here, and when the developer asks how the project does something: the project's knowledge on the base branch: its terms (${CONTEXT_PATH}: one line each), its primitives catalog (${PRIMITIVES_PATH}: building blocks to reuse, by group) and its decisions (ADRs in ${ADR_DIR}: number, title, status). Pass adr (a number or file name) to read one ADR in full, or retired: true for the retired primitives and terms (${RETIRED_PATH}, ${RETIRED_TERMS_PATH}), before proposing a new one.`,
    input: z.object({
      adr: z
        .union([z.number().int(), z.string()])
        .optional()
        .describe("An ADR's number (4 or 0004) or file name"),
      retired: z
        .boolean()
        .optional()
        .describe("Return the retired primitives and terms instead: when, by which item and why each left the catalog or glossary"),
    }),
    async run({ adr, retired }) {
      const known = await knowledge();

      if (retired)
        return (
          [
            known.retired?.trim() && `## ${RETIRED_PATH}\n${known.retired.trim()}`,
            known.retiredTerms?.trim() && `## ${RETIRED_TERMS_PATH}\n${known.retiredTerms.trim()}`,
          ]
            .filter(Boolean)
            .join("\n\n") || `No ${RETIRED_PATH} or ${RETIRED_TERMS_PATH} on ${config.base}: nothing retired yet.`
        );

      if (adr !== undefined) {
        const wanted = String(adr).padStart(4, "0");

        const found = known.adrs.find(
          ({ name }) => name === adr || name.startsWith(`${wanted}-`),
        );

        if (!found)
          throw new Error(`no ADR ${adr} in ${ADR_DIR} on ${config.base}`);

        return found.text;
      }

      const catalog = parsePrimitives(known.primitives ?? "");
      const terms = parseTerms(known.context ?? "");

      const adrs = known.adrs.map((a) => {
        const { title, status } = adrMeta(a);
        const number = a.name.split("-")[0];
        return `- ${title.startsWith(number) ? title : `${number}: ${title}`} (${status || "no status"})`;
      });

      return [
        docsSection(known, PRIMITIVES_USE.code),
        !known.context?.trim() &&
          `No ${CONTEXT_PATH} yet: run \`flowline setup docs\`.`,
        !known.primitives?.trim() &&
          `No ${PRIMITIVES_PATH} yet: run \`flowline setup docs\`.`,
        "error" in catalog &&
          `${PRIMITIVES_PATH} is invalid: ${catalog.error}`,
        "error" in terms && `${CONTEXT_PATH} is invalid: ${terms.error}`,
        (known.retired?.trim() || known.retiredTerms?.trim()) &&
          `Retired primitives and terms: read_docs { retired: true }.`,
        adrs.length
          ? `## The project's decisions (${ADR_DIR} on ${config.base})\nRead one in full with read_docs { adr }. Follow the accepted ones; a superseded one points at its successor.\n\n${adrs.join("\n")}`
          : `No ADRs in ${ADR_DIR} yet.`,
      ]
        .filter(Boolean)
        .join("\n\n");
    },
  }),

  read_template: tool({
    description:
      "Use when drafting a work item, a stack, a decision record or a PR description: the template to fill: item (a work item's body), stack (a feature split into PRs in order), adr (a decision record, written only from a decision the developer made) or pr (a pull request's description).",
    input: z.object({ kind: z.enum(["item", "stack", "adr", "pr"]) }),
    async run({ kind }) {
      if (kind === "adr") return (await knowledge()).adrTemplate;

      if (kind === "pr") return (await knowledge()).prTemplate;

      return `The work item's body, in Markdown; its title is separate. Acceptance is one \`- \` line per observable fact. Lane is \`fast lane\` or \`standard\`. Acceptance mode is \`full\` (the project's acceptance adapter and the item's own check, which a separate tester writes from the Why, Outcome and Acceptance), \`build\` (the adapter: build and run) or \`off\` (no acceptance testing; delivered once the developer approves the change); leave it empty for the lane's default, and ask the developer rather than choosing.${kind === "stack" ? " Each PR is a `####` heading under PRs in order with its own `#####` sections (any it omits but Acceptance are the stack's); `(by hand)` after a PR's title marks one the developer does." : ""}\n\n${itemTemplate(kind === "stack")}`;
    },
  }),

  check_item: tool({
    description:
      "Use on every draft work item before it is filed, and when the developer asks whether one is ready: is a draft work item (or stack) ready to start? Returns ready, or each missing or invalid section, as `flowline check` does. Read-only.",
    input: z.object({
      title: z.string(),
      body: z.string().describe("The item's Markdown body"),
    }),
    run({ title, body }) {
      const missing = readiness({ title, body });

      return missing.length ? unready(missing) : "The item is ready";
    },
  }),

  create_item: tool({
    description:
      "Use when the developer wants an idea, bug or feature turned into work for Flowline and asks you to create it: files a work item (or a stack: a body with ### PRs in order) through the project's tracker, as the board's New item does, and returns its id. Pass type: feature, bug or chore, from what the developer asked for. Only for an item the developer asked for, after check_item says it is ready; one that is not ready is refused and nothing is created.",
    input: z.object({
      title: z.string(),
      body: z
        .string()
        .describe("The item's Markdown body, as read_template gives it"),
      type: ItemType.optional(),
    }),
    async run({ title, body, type }) {
      const missing = [
        ...(title.trim() ? [] : ["A title is required"]),
        ...readiness({ title, body }),
      ];

      if (missing.length) throw new Error(unready(missing));

      const { id } = await using.tracker.create("task", {
        title: title.trim(),
        body: body.trim(),
        type,
      });

      return isStack(body)
        ? `Created stack ${id}. Start it from the board.`
        : `Created item ${id}. Start it from the board, or with \`flowline start ${id}\`.`;
    },
  }),

  read_item: tool({
    description:
      "Use when the developer asks about a work item or a running one, or what Flowline is waiting on: a work item (title, body, comments) and its run, if one started: the stage, what it waits on the developer for, the current plan (what changes, how it's tested, ADRs and primitives used and proposed), open review findings, and a stack's design and PRs. Read-only: it never starts, approves or changes a run.",
    input: z.object({ id: z.string() }),
    async run({ id }) {
      const item = await using.tracker.read(id);
      const run = await using.runOf(item.id);
      // The shipped trackers already append the comments to the body, after `---`.
      const comments = item.comments.filter((c) => !item.body.includes(c.trim()));

      return [
        `# ${item.title} (${item.id})`,
        item.type && `Type: ${item.type}`,
        item.url,
        item.body,
        comments.length && `## Comments\n\n${comments.join("\n\n---\n\n")}`,
        run ? await describeRun(run, item) : "## Run\n\nNot started.",
      ]
        .filter(Boolean)
        .join("\n\n");
    },
  }),

  update_item: tool({
    description: `Use when the developer asks to correct a work item's title or sections, filed or running: corrects a work item through the tracker: a new title and/or new text for its sections (${SECTION_NAMES.join(", ")}). Only what the developer asked to change. Each section must already be in the item; a correction that would leave the item not ready is refused and nothing is written. It never approves, sends back or answers a run: those are the developer's, on the board. An item's type is set only when it is created.`,
    input: z.object({
      id: z.string(),
      title: z.string().optional(),
      sections: z
        .record(z.string(), z.string())
        .optional()
        .describe("Section name (as its ### heading) to its new text"),
    }),
    async run({ id, title, sections = {} }) {
      const item = await using.tracker.read(id);
      let body = item.body;

      for (const [name, text] of Object.entries(sections)) {
        if (!SECTION_NAMES.includes(name))
          throw new Error(`Unknown section "${name}": use one of ${SECTION_NAMES.join(", ")}`);

        const next = replaceSection(body, name, text);

        if (next === null) throw new Error(`Work item ${item.id} has no "### ${name}" section`);

        body = next;
      }

      const newTitle = title?.trim() ?? item.title;

      const missing = [
        ...(newTitle ? [] : ["A title is required"]),
        ...readiness({ title: newTitle, body }),
      ];

      if (missing.length) throw new Error(unready(missing));

      if (title !== undefined && newTitle !== item.title)
        await using.tracker.retitle(item.id, newTitle);

      for (const [name, text] of Object.entries(sections))
        await using.tracker.section(item.id, name, text.trim());

      const changed = [
        ...(title !== undefined && newTitle !== item.title ? ["title"] : []),
        ...Object.keys(sections),
      ];

      return [
        changed.length
          ? `Updated ${item.id}: ${changed.join(", ")}.`
          : `Nothing to change in ${item.id}.`,
        changed.length && (await using.runOf(item.id)) && IN_PROGRESS,
      ]
        .filter(Boolean)
        .join(" ");
    },
  }),

  revise_plan: tool({
    description:
      "Use when the developer wants a different plan for a run waiting at plan approval: proposes a revised plan for an item whose run waits at plan approval (or for a plan), as the developer asked. It goes to the board, where the card shows it for the developer to approve; it never approves, sends back or answers. The plan is what the planner writes: summary (one short line on scope, then numbered steps `1. `, `2. `, … naming the files and what changes, ending with a `Not changed:` line) and tests (the tests to add or change, by spec file). A step that edits a protected path is refused, as the planner's is. The ADR drafts, catalog and glossary changes waiting with the earlier plan stay attached unless you pass adrs, primitives or terms, which replace them ([] drops them); the result lists what is attached, so check it still matches the new plan.",
    input: z.object({
      id: z.string(),
      plan: z.object({
        summary: z.string().trim().min(1).describe("Scope line, then numbered steps"),
        tests: z.string().trim().min(1).describe("The tests to add or change"),
      }),
      adrs: z
        .array(z.string().trim().regex(ADR_DRAFT, "an ADR draft starts with the template's `# NNNN: Title` heading"))
        .optional()
        .describe("ADR drafts from read_template adr, only for decisions the developer made; replaces the earlier plan's, [] drops them"),
      primitives: z
        .array(CatalogChange)
        .optional()
        .describe(
          "Catalog changes: a whole entry ({id, group, name, summary, code: [roots], docs: [], adrs: [ADR paths], not?}; a new group also takes groupName) where an id the catalog lists replaces that entry and a new id adds one, or {id, retire: {reason}} to retire a listed entry whose code the change deletes or that no longer applies. Replaces the earlier plan's; [] drops them",
        ),
      terms: z
        .array(TermChange)
        .optional()
        .describe(
          "Glossary changes, shaped like catalog ones: a whole term ({id, term, meaning, not?, adrs: [ADR paths, [] when none]}) where an id the glossary lists replaces that term and a new id adds one, or {id, retire: {reason}} to retire a listed term the change removes. Replaces the earlier plan's; [] drops them",
        ),
    }),
    async run({ id, plan, adrs, primitives, terms }) {
      const item = await using.tracker.read(id);
      const run = await using.runOf(item.id);
      const w = run?.v.waiting;

      if (!run) throw new Error(`${item.id} has no run: start it from the board.`);

      if (w?.kind !== "plan-approval" && w?.kind !== "plan") {
        const { WAITS } = await import("./board.ts");

        throw new Error(
          `${item.id}'s run is not waiting at plan approval: ${w ? `it waits on ${WAITS[w.kind]?.ask ?? WAITS[w.kind]?.stuck ?? w.kind} (${w.kind})` : `it is ${run.v.status}${run.v.step ? ` at step ${run.v.step}` : ""}`}.`,
        );
      }

      const refusal = protectedEdit(plan.summary, config.paths.protected);

      if (refusal) throw new Error(refusal);

      const { tokenOf } = await import("./board.ts");

      await using.boardAct(item.id, {
        token: tokenOf(w),
        action: "plan",
        ...plan,
        agent: true,
        ...(adrs && { adrs }),
        ...(primitives && { primitives }),
        ...(terms && { terms }),
      });

      // What goes with the plan: as passed, or what waited with the earlier one.
      const earlier = w.kind === "plan-approval" ? (w as Record<string, any>) : {};
      const attachedAdrs: string[] = adrs ?? earlier.adrs ?? [];

      const known = primitives?.length || terms?.length ? await knowledge() : undefined;

      const attached: CatalogChange[] = primitives?.length
        ? markUpdates(primitives, catalogEntries(known?.primitives ?? ""))
        : (primitives ?? validChanges(earlier.newPrimitives));

      const attachedTerms: TermChange[] = terms?.length
        ? markUpdates(terms, termEntries(known?.context ?? ""))
        : (terms ?? validChanges(earlier.newTerms, TermChange));

      const added = (p: { id: string; update?: boolean }) => `${p.update ? "update" : "add"} \`${p.id}\``;

      const what = [
        ...attachedAdrs.map((a) => `ADR '${a.split("\n")[0].replace(/^# NNNN:\s*/, "").trim()}'`),
        ...(attached.length ? [`catalog: ${attached.map((p) => ("retire" in p ? catalogLine(p) : added(p))).join(", ")}`] : []),
        ...(attachedTerms.length ? [`glossary: ${attachedTerms.map((t) => ("retire" in t ? termLine(t) : added(t))).join(", ")}`] : []),
      ];

      const carried =
        (!adrs && attachedAdrs.length) ||
        (!primitives && attached.length) ||
        (!terms && attachedTerms.length);

      return [
        "Sent to the board: the card shows the revised plan for your approval.",
        what.length ? `Attached: ${what.join("; ")}.` : "Attached: no ADRs, catalog or glossary changes.",
        carried &&
          "What was not passed is carried from the earlier plan: pass adrs: [], primitives: [] or terms: [] to drop it, or new ones to replace it.",
      ]
        .filter(Boolean)
        .join(" ");
    },
  }),

  setup_status: tool({
    description:
      "Use when the developer asks whether Flowline is set up in this project, or what setup is left: the setup checklist, as `flowline status` lists it: each step done or still to do, what makes it done, and, for a step still to do, the command that runs it. Read-only: no setup step runs over MCP, the developer runs each one.",
    input: z.object({}),
    async run() {
      const steps = await (await import("./setup.ts")).setupStatus(projectRoot);

      const toDo = steps.filter((step) => !step.done);

      return [
        `# Setup of ${projectRoot}`,
        ...steps.map(
          (step) =>
            `${step.done ? "✓" : "✗"} ${step.name}: ${step.doneWhen}${step.done ? "" : ` (${step.command})`}`,
        ),
        toDo.length
          ? "The developer runs the steps still to do: no setup step runs over MCP."
          : "Every step is done:\nflowline server start",
      ].join("\n");
    },
  }),

  try_setup: tool({
    description:
      "Use after you or the developer edited this project's sandbox or acceptance setup, to find out whether it works: tries the setup files as they are in this checkout, uncommitted edits included, in a throwaway sandbox of the base branch, the way `flowline setup sandbox` and `flowline setup acceptance` try a proposal. kind sandbox runs commands.setup, check and gates from .factory/config.json; kind acceptance runs .factory/acceptance/stage.sh with network, then the adapter .factory/acceptance/run.sh offline against the base branch, which must pass. Returns that it passed, or the command that failed, an excerpt of its output, the hosts the sandbox blocked and any files the try left in the repository. It writes nothing: you edit the setup files, the developer reviews and commits them. It waits for the try, which takes minutes: a long one can outlast the client's tool timeout (MCP_TOOL_TIMEOUT in Claude Code).",
    input: z.object({ kind: z.enum(["sandbox", "acceptance"]) }),
    async run({ kind }) {
      return (await import("./sandbox-setup.ts")).trySetup(kind);
    },
  }),
};

type Message = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

const text = (t: string, isError = false) => ({
  content: [{ type: "text", text: t }],
  ...(isError ? { isError } : {}),
});

/** One JSON-RPC message in, its response out; undefined for a notification (or a response from the client). */
export async function handle(message: Message): Promise<object | undefined> {
  if (message?.id === undefined || !message.method) return undefined;

  const reply = (result: object) => ({ jsonrpc: "2.0", id: message.id, result });

  const error = (code: number, msg: string) => ({
    jsonrpc: "2.0",
    id: message.id,
    error: { code, message: msg },
  });

  switch (message.method) {
    case "initialize": {
      const asked = message.params?.protocolVersion;

      return reply({
        protocolVersion: VERSIONS.includes(asked as string)
          ? asked
          : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "flowline", version },
        instructions: INSTRUCTIONS,
      });
    }

    case "ping":
      return reply({});

    case "tools/list":
      return reply({
        tools: Object.entries(tools).map(([name, t]) => ({
          name,
          description: t.description,
          inputSchema: z.toJSONSchema(t.input),
        })),
      });

    case "tools/call": {
      const name = String(message.params?.name);
      const t = Object.hasOwn(tools, name) ? tools[name] : undefined;

      if (!t) return error(-32602, `Unknown tool: ${name}`);

      const args = t.input.safeParse(message.params?.arguments ?? {});

      if (!args.success)
        return reply(text(`Invalid arguments: ${z.prettifyError(args.error)}`, true));

      try {
        return reply(text(await t.run(args.data)));
      } catch (e) {
        return reply(text((e as Error).message, true));
      }
    }

    default:
      return error(-32601, `Method not found: ${message.method}`);
  }
}

/** Serves stdin to stdout until stdin closes. */
export async function serve() {
  // Nothing but protocol on stdout, whatever a reused helper prints.
  console.log = console.error;

  const send = (m: object) => process.stdout.write(`${JSON.stringify(m)}\n`);

  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;

    let message: Message;

    try {
      message = JSON.parse(line);
    } catch {
      send({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      continue;
    }

    handle(message)
      .then((response) => {
        if (response) send(response);
      })
      .catch((e) =>
        send({
          jsonrpc: "2.0",
          id: message.id ?? null,
          error: { code: -32603, message: (e as Error).message },
        }),
      );
  }
}
