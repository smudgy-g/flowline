// The board: every run as a card in the column of the stage it is at, with what it needs from you.
// Served by `flowline server start` at http://localhost:4111/ (assets are in board/).
//
// Every action carries the token of the wait it was shown, so a click only applies to what was on screen.
// Like `flowline approve`, this guards against mistakes, not against an agent with a shell in the VM (README.md).
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import { basename, join } from 'node:path';
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { githubRepo, openFlowlineIssue, openLocalPr, prInNote } from './local-pr.ts';
import { Hono } from "hono";
import type { LaneState } from "./fast-lane.ts";
import {
  branchDiff,
  closeIssue,
  localBaseBehind,
  installRoot,
  stateRoot,
  newerUatInputs,
  releaseIssue,
  checksLog,
  historyFile,
  paused,
  pauseRequests,
  prepareSandbox,
  ownsWorktree,
  allFriction,
  readFriction,
  updateFriction,
  prState,
  removeTask,
  setPaused,
  checkDir,
  readCheck,
} from "./ops.ts";
import { sandbox } from './sandbox.ts';
import {
  flowlineIssue,
  frictionItem,
  frictionScope,
  itemBody,
  itemChanges,
  measuredLines,
  readiness,
  sha256,
  type Friction,
  type FrictionEntry,
  type FrictionScope,
  acceptanceLevel,
  ACCEPTANCE_NOTES,
  type AcceptanceLevel,
  type ItemCheck,
  type Lane,
} from "./rules.ts";
import { config } from "./config.ts";
import { ItemId, ItemType, tracker } from "./tracker.ts";
import type { StackState } from "./stack.ts";
import type { Workflow } from "./runner.ts";
import {
  forget,
  laneState,
  list,
  resumable,
  restart,
  resume,
  runIdFor,
  stackState,
  start,
  startStack,
  view,
  type Factory,
  type ResumeData,
  type RunView,
} from "./runs.ts";

const githubRemote = (() => {
  try { return execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: config.checkout, encoding: 'utf8' }).trim(); }
  catch { return ''; }
})();

export const COLUMNS = [
  "Items",
  "Stacks",
  "Plan",
  "Code",
  "Tests",
  "Review",
  "Your OK",
  "UAT",
  "Draft PR",
] as const;
type Column = (typeof COLUMNS)[number];

const StepWait = z
  .strictObject({ ask: z.string().min(1).optional(), stuck: z.string().min(1).optional() })
  .refine((wait) => (wait.ask === undefined) !== (wait.stuck === undefined), "a wait needs exactly one of ask or stuck");

const StepEntry = z.strictObject({
  step: z.string().min(1),
  column: z.enum(COLUMNS, {
    error: (issue) => `"${String(issue.input)}" is not a board column (${COLUMNS.join(", ")})`,
  }),
  label: z.string().min(1),
  waits: z.record(z.string(), StepWait).optional(),
});

export type StepEntry = z.infer<typeof StepEntry>;
export type Entry = StepEntry | { loop: string; steps: Entry[] };

const Entry: z.ZodType<Entry> = z.lazy(() =>
  z.union([
    StepEntry,
    z.strictObject({ loop: z.string().min(1), steps: z.array(Entry).min(1) }),
  ]),
);

const WorkflowFile = z.strictObject({ steps: z.array(Entry).min(1) });

const WORKFLOW_NAMES = ["lane", "stack"] as const;

type Problem = { path: PropertyKey[]; message: string; errors?: Problem[][] };

const problems = (issues: Problem[], at: PropertyKey[] = []): string[] =>
  issues.flatMap((issue) => {
    const path = [...at, ...issue.path];

    if (!issue.errors)
      return [`${path.join(".") || "(top level)"}: ${issue.message}`];

    return problems(
      [...issue.errors].sort((a, b) => a.length - b.length)[0] ?? [],
      path,
    );
  });

const twice = (names: string[]) =>
  names.find((name, index) => names.indexOf(name) !== index);

function readWorkflow(dir: string, workflow: Workflow): Entry[] {
  const shownAs = join(basename(dir), `${workflow}.yaml`);
  let yaml: unknown;

  try {
    yaml = parseYaml(readFileSync(join(dir, `${workflow}.yaml`), "utf8"));
  } catch (error) {
    throw new Error(`${shownAs}: not YAML (${(error as Error).message})`);
  }

  const parsed = WorkflowFile.safeParse(yaml);

  if (!parsed.success)
    throw new Error(
      `${shownAs}: ${problems(parsed.error.issues as unknown as Problem[]).join("; ")}`,
    );

  const repeatedStep = twice(stepsOf(parsed.data.steps).map((step) => step.step));

  if (repeatedStep)
    throw new Error(`${shownAs}: the step ${repeatedStep} is in the file twice`);

  const repeatedLoop = twice(loopsOf(parsed.data.steps));

  if (repeatedLoop)
    throw new Error(`${shownAs}: the loop ${repeatedLoop} is in the file twice`);

  return parsed.data.steps;
}

export const stepsOf = (entries: Entry[]): StepEntry[] =>
  entries.flatMap((entry) => ("loop" in entry ? stepsOf(entry.steps) : [entry]));

const loopsOf = (entries: Entry[]): string[] =>
  entries.flatMap((entry) =>
    "loop" in entry ? [entry.loop, ...loopsOf(entry.steps)] : [],
  );

export function readSteps(dir: string): Record<Workflow, Entry[]> {
  return {
    lane: readWorkflow(dir, "lane"),
    stack: readWorkflow(dir, "stack"),
  };
}

export const WORKFLOW_STEPS = readSteps(join(installRoot, "steps"));

const stepById = Object.fromEntries(
  WORKFLOW_NAMES.map((workflow) => [
    workflow,
    new Map(stepsOf(WORKFLOW_STEPS[workflow]).map((step) => [step.step, step])),
  ]),
) as Record<Workflow, Map<string, StepEntry>>;

export const stepOf = (workflow: Workflow, id: string | undefined) =>
  stepById[workflow].get(id ?? "") ?? stepsOf(WORKFLOW_STEPS[workflow])[0];

export const GENERIC_WAITS: Record<string, { ask?: string; stuck?: string }> = {
  paused: { stuck: "Paused" },
  error: { stuck: "A step failed" },
  "member-running": {},
  stacked: {},
};

export const WAITS: Record<string, { ask?: string; stuck?: string }> = Object.assign(
  {},
  ...WORKFLOW_NAMES.flatMap((workflow) =>
    stepsOf(WORKFLOW_STEPS[workflow]).map((step) => step.waits ?? {}),
  ),
  GENERIC_WAITS,
);

export type Card = {
  issue: string;
  title: string;
  url?: string;
  type?: ItemType;
  column: Column;
  kind: "needs" | "running" | "stuck" | "done" | "paused";
  /** A pause was asked for this run, or for all: a running one stops before its next step. */
  pauseRequested?: boolean;
  status: string;
  since?: number;
  token?: string;
  sandbox?: string;
  /** A step is executing in this server right now (a deploy would kill it); a stack waiting on its member is not. */
  executing?: boolean;
  waiting?: RunView["waiting"];
  error?: string;
  prUrl?: string;
  githubRepo?: string;
  githubPrUrl?: string;
  merged?: boolean;
  /** At an approval: the factory's UAT journeys changed since this run's were pinned. */
  newerUat?: { head: string; files: string[] };
  /** Runs in the standard lane: plan review and the wider code review. */
  standard?: boolean;
  lane?: Pick<
    LaneState,
    | "workItem"
    | "base"
    | "plan"
    | "steps"
    | "stepsDone"
    | "cycles"
    | "lowNotes"
    | "uatRun"
    | "uatReport"
    | "regression"
    | "coderReply"
  > & {
    issueBody?: string;
    history?: string;
    /** The acceptance level this run uses, and what it means. */
    acceptance?: { level: AcceptanceLevel; note: string };
    /** The item's check (acceptance `full`) and its files: shown to the developer, never to the coder. */
    check?: ItemCheck & { files: Record<string, string> };
  };
  stack?: Pick<StackState, "branch" | "members" | "design" | "current" | "final"> & {
    issueBody?: string;
    /** The stack's acceptance level: what its final check runs. */
    acceptance?: { level: AcceptanceLevel; note: string };
    /** The stack's own check (acceptance `full`) and its files. */
    check?: ItemCheck & { files: Record<string, string> };
  };
  /** What slowed this item down: Flowline's measurements and the agents' reports, each with its scope resolved. */
  friction?: Friction & { item: string; lines: string[] };
};

/** Every report with the scope it has now: the human's mark, or its kind's default. */
const withScopes = <F extends Friction>(f: F) => ({
  ...f,
  reported: f.reported.map((e) => ({ ...e, scope: frictionScope(e) })),
  lines: measuredLines(f.measured),
});

/** A stack lives in the Stacks column; its members are ordinary cards in the stage columns. */
async function stackCard(factory: Factory, v: RunView): Promise<Card> {
  const s = await stackState(factory, v.runId);
  const step = stepOf("stack", v.step);

  const base = {
    issue: v.runId.replace("item-", ""),
    title: s?.issue?.title ?? v.runId,
    url: s?.issue?.url,
    since: v.since,
    column: step.column,
    standard: s?.lane === "standard" || undefined,
    stack: s
      ? {
          branch: s.branch,
          members: s.members,
          design: s.design,
          current: s.current,
          final: s.final,
          issueBody: s.issue?.body,
          acceptance: s.issue ? acceptanceOf(s.lane ?? "fast", s.issue.body) : undefined,
          check: s.check && { ...s.check, files: await readCheck(checkDir(s.branch.replace(/^stack\//, ""))) },
        }
      : undefined,
  };

  const total = s?.members.length ?? 0;

  if (v.waiting?.kind === "member-running")
    return {
      ...base,
      kind: "running",
      status: `PR ${Number(v.waiting.index) + 1} of ${total}: #${v.waiting.number}`,
      waiting: v.waiting,
      token: tokenOf(v.waiting),
    };

  if (v.waiting) {
    const ask = WAITS[v.waiting.kind]?.ask;
    return {
      ...base,
      kind: ask ? "needs" : v.waiting.kind === "paused" ? "paused" : "stuck",
      status: ask ?? WAITS[v.waiting.kind]?.stuck ?? "Stopped",
      waiting: v.waiting,
      token: tokenOf(v.waiting),
    };
  }

  if (v.status === "success")
    return {
      ...base,
      kind: "done",
      status: `Draft PR to ${config.base} open`,
      prUrl: v.prUrl,
    };

  if (v.status === "running")
    return { ...base, kind: "running", status: step.label };

  if (v.status === "crashed")
    return {
      ...base,
      kind: "stuck",
      status: STOPPED_MID_STEP,
      error: v.error,
      token: crashedToken(v),
    };

  return { ...base, kind: "stuck", status: `Run ${v.status}`, error: v.error };
}

/** The end of the work item's written history: enough for the card, the whole file is in the worktree. */
async function historyTail(worktree: string): Promise<string | undefined> {
  const text = await readFile(historyFile(worktree), "utf8").catch(() => "");

  return text ? text.slice(-12000) : undefined;
}

async function friction(item?: string) {
  const f = item ? await readFriction(item).catch(() => null) : null;
  return f ? { item: item!, ...withScopes(f) } : undefined;
}

export const tokenOf = (waiting: RunView["waiting"]) =>
  sha256(JSON.stringify(waiting));

export const crashedToken = (v: RunView) =>
  sha256(JSON.stringify({ step: v.step, since: v.since }));

export const STOPPED_MID_STEP = "Stopped mid-step";

const acceptanceOf = (lane: Lane, body: string) => {
  const level = acceptanceLevel(config.acceptance, lane, body);
  return { level, note: ACCEPTANCE_NOTES[level] };
};

export async function card(
  factory: Factory,
  runId: string,
): Promise<Card | null> {
  const [v, lane] = await Promise.all([
    view(factory, runId),
    laneState(factory, runId),
  ]);

  if (!v) return null;

  if (v.workflow === "stack") return stackCard(factory, v);

  const step = stepOf("lane", v.step);

  const base = {
    issue: runId.replace("item-", ""),
    title: lane?.issue?.title ?? runId,
    url: lane?.issue?.url,
    since: v.since,
    standard: lane?.lane === "standard" || undefined,
    lane: lane
      ? {
          workItem: lane.workItem,
          base: lane.base,
          plan: lane.plan,
          steps: lane.steps,
          stepsDone: lane.stepsDone,
          cycles: lane.cycles,
          coderReply: lane.coderReply,
          lowNotes: lane.lowNotes,
          uatRun: lane.uatRun,
          uatReport: lane.uatReport,
          regression: lane.regression,
          issueBody: lane.issue?.body,
          acceptance: lane.issue ? acceptanceOf(lane.lane ?? "fast", lane.issue.body) : undefined,
          history: lane.worktree ? await historyTail(lane.worktree) : undefined,
          check: lane.check && { ...lane.check, files: await readCheck(checkDir(lane.workItem)) },
        }
      : undefined,
    friction: await friction(lane?.workItem),
  };

  if (v.waiting) {
    const ask = WAITS[v.waiting.kind]?.ask;
    return {
      ...base,
      column: step.column,
      kind: ask ? "needs" : v.waiting.kind === "paused" ? "paused" : "stuck",
      status:
        ask ??
        (v.waiting.conflict
          ? "The reviewers disagree"
          : WAITS[v.waiting.kind]?.stuck) ??
        "Stopped",
      waiting: v.waiting,
      token: tokenOf(v.waiting),
      newerUat:
        APPROVALS.includes(v.waiting.kind) && lane?.baseline
          ? // A hint only: a baseline git can't read just hides the button.
            ((await newerUatInputs(lane.baseline).catch(() => null)) ??
            undefined)
          : undefined,
    };
  }

  if (v.status === "success") {
    const repo = v.prUrl?.startsWith('file://') && lane?.workItem ? githubRepo(githubRemote) : undefined;

    const note = repo && lane?.workItem
      ? await readFile(join(config.checkout, '.factory/delivered', `${lane.workItem}.md`), 'utf8').catch(() => '')
      : '';

    return {
      ...base,
      column: "Draft PR",
      kind: "done",
      status: v.prUrl?.startsWith('file://') ? 'Change delivered' : 'Draft PR open',
      prUrl: v.prUrl,
      githubRepo: repo,
      githubPrUrl: repo ? prInNote(note, repo) : undefined,
    };
  }

  if (v.status === "running")
    return {
      ...base,
      column: step.column,
      kind: "running",
      status: step.label,
    };

  return {
    ...base,
    column: step.column,
    kind: "stuck",
    status: v.status === "crashed" ? STOPPED_MID_STEP : `Run ${v.status}`,
    error: v.error,
    ...(v.status === "crashed" ? { token: crashedToken(v) } : {}),
  };
}

const APPROVALS = ["plan-approval", "outcome-approval"];

/** Which buttons each wait offers, and the resume data each sends. */
function resumeDataFor(
  kind: string,
  body: {
    action?: string;
    why?: string;
    summary?: string;
    tests?: string;
    design?: string;
    parts?: string;
    baseline?: string;
    /** With plan: the developer's agent wrote it (`flowline mcp` revise_plan). */
    agent?: boolean;
    /** With the agent's plan: ADR drafts, catalog and glossary changes replacing the earlier plan's (checked on resume). */
    adrs?: string[];
    primitives?: unknown[];
    terms?: unknown[];
    /** With reject at plan approval: who revises, the planner, the tester or both. */
    to?: string;
    /** The developer's edit of the item's check: path → text. */
    checkFiles?: Record<string, string>;
  },
): ResumeData {
  const decision =
    kind === "plan-approval" ||
    kind === "outcome-approval" ||
    kind === "design-approval" ||
    kind === "check-approval";

  if (
    body.action === "edit-check" &&
    (kind === "plan-approval" || kind === "check-approval" || kind === "design-approval") &&
    body.checkFiles?.run !== undefined
  )
    return { checkFiles: body.checkFiles };

  if ((body.action === "fix-code" || body.action === "fix-check") && kind === "check-failed")
    return {
      fix: body.action === "fix-code" ? "code" : "check",
      ...(body.why?.trim() && { note: body.why.trim() }),
    };

  if (body.action === "fix-pr" && kind === "final-failed")
    return { fixPr: true, ...(body.why?.trim() && { note: body.why.trim() }) };

  if (
    body.action === "approve" &&
    (decision || kind === "by-hand" || kind === "size-limit")
  )
    return { approve: true };

  if (body.action === "approve-latest-uat" && APPROVALS.includes(kind)) {
    if (!body.baseline) throw new Error("Which factory commit's journeys?");

    return { approve: true, baseline: body.baseline };
  }

  if (body.action === "approve-proposed" && kind === "design-approval")
    return { approve: true, useProposed: true };

  const parts = (body.parts ?? "")
    .split("\n")
    .map((l) => l.replace(/^\s*\d+[.)]\s*/, "").trim())
    .filter(Boolean);

  if (body.action === "split" && kind === "plan-approval") {
    if (parts.length < 2)
      throw new Error("A split needs at least two PRs, one per line");

    return { split: parts };
  }

  if (
    body.action === "reject" &&
    (decision || kind === "changed") &&
    body.why?.trim()
  )
    return {
      reject: body.why.trim(),
      ...(((kind === "plan-approval" && body.to === "both") ||
        ((kind === "plan-approval" || kind === "design-approval") && body.to === "tester")) && { to: body.to }),
    };

  if (body.action === "proceed" && kind === "no-change")
    return { retry: true, proceed: true };

  if (
    body.action === "retry" &&
    [
      "error",
      "changed",
      "cycle-limit",
      "no-change",
      "member-running",
      "final-failed",
      "findings",
    ].includes(kind)
  )
    return body.why?.trim()
      ? { retry: true, note: body.why.trim() }
      : { retry: true };

  // The board writes a plan at the plan wait; the developer's agent may also revise one waiting for approval.
  if (
    body.action === "plan" &&
    (kind === "plan" || (kind === "plan-approval" && body.agent)) &&
    body.summary?.trim() &&
    body.tests?.trim()
  )
    return {
      plan: { summary: body.summary.trim(), tests: body.tests.trim() },
      ...(body.agent && {
        agent: true,
        ...(body.adrs && { adrs: body.adrs }),
        ...(body.primitives && { primitives: body.primitives }),
        ...(body.terms && { terms: body.terms }),
      }),
    };

  if (body.action === "design" && kind === "design" && body.design?.trim())
    return { design: body.design.trim() };

  throw new Error(
    `Can't ${body.action ?? "do that"} here${body.action === "reject" ? " without saying why" : ""}`,
  );
}

export function boardRoutes(factory: () => Factory) {
  /** Runs this server is resuming right now, so a double click can't resume one twice. */
  const busy = new Set<string>();

  const inBackground = (runId: string, work: () => Promise<unknown>) => {
    busy.add(runId);
    work()
      .catch((error) => console.error(`board: ${runId}:`, error))
      .finally(() => busy.delete(runId));
  };

  /** PR states from GitHub, looked up at most once a minute each. */
  const prCache = new Map<string, { at: number; state: Promise<string> }>();

  const cachedPrState = (url: string) => {
    const hit = prCache.get(url);

    if (hit && Date.now() - hit.at < 60_000) return hit.state;

    const state = prState(url).catch(() => "");
    prCache.set(url, { at: Date.now(), state });
    return state;
  };

  const typeCache = new Map<string, { at: number; type: Promise<ItemType | undefined> }>();

  const cachedType = (id: string) => {
    const hit = typeCache.get(id);

    if (hit && Date.now() - hit.at < 60_000) return hit.type;

    const type = tracker.read(id).then((i) => i.type, () => undefined);
    typeCache.set(id, { at: Date.now(), type });
    return type;
  };

  let allTypes = { at: 0, map: undefined as Map<string, ItemType> | undefined };

  const cachedTypes = async () => {
    if (Date.now() - allTypes.at > 60_000)
      allTypes = await tracker.types().then(
        (list) => ({ at: Date.now(), map: new Map(list.map((i) => [i.id, i.type])) }),
        () => ({ at: Date.now(), map: undefined }),
      );

    return allTypes.map;
  };

  let issues = {
    at: 0,
    list: [] as Array<{
      number: string;
      title: string;
      url: string;
      stack: boolean;
      type?: ItemType;
    }>,
    error: "",
  };

  const itemId = (raw: string) => ItemId.parse(raw);

  /** One click on one friction entry: an unknown item or entry is a 404; a refusal or a failure, a 409 saying why. */
  const frictionAction = async (
    c: { req: { param: (name: string) => string }; json: (body: unknown, status?: any) => Response },
    act: (at: { item: string; index: number; entry: FrictionEntry; friction: Friction }) => Promise<unknown>,
  ) => {
    const item = c.req.param("item");
    const index = Number(c.req.param("index"));
    const friction = await readFriction(item).catch(() => null);
    const entry = friction?.reported[index];

    if (!friction || !entry) return c.json({ error: "No such friction entry" }, 404);

    try {
      return c.json(await act({ item, index, entry, friction }));
    } catch (error) {
      return c.json({ error: (error as Error).message }, 409);
    }
  };

  const app = new Hono();

  app.get("/", async (c) =>
    c.html(
      (await readFile(new URL("./board/index.html", import.meta.url), "utf8"))
        .replaceAll("{{repo}}", config.repo)
        .replaceAll("{{base}}", config.base),
    ));

  app.get("/style.css", async (c) =>
    c.text(await readFile(new URL("./board/style.css", import.meta.url), "utf8"), 200, {
      "Content-Type": "text/css; charset=utf-8",
    }));

  // Logo files in src/board/, served unchanged so a new export is a drop-in replacement.
  app.get("/icon/:name", async (c) => {
    const name = c.req.param("name");

    if (!/^[\w-]+\.svg$/.test(name)) return c.text("not found", 404);

    const svg = await readFile(new URL(`./board/${name}`, import.meta.url), "utf8").catch(() => null);
    return svg === null
      ? c.text("not found", 404)
      : c.text(svg, 200, { "Content-Type": "image/svg+xml" });
  });

  app.get("/app.js", async (c) =>
    c.text(
      (await readFile(new URL("./board/app.js", import.meta.url), "utf8"))
        .replaceAll("{{repo}}", config.repo)
        .replaceAll("{{base}}", config.base)
        .replace("{{editor}}", config.editor ? "1" : ""),
      200,
      { "Content-Type": "application/javascript; charset=utf-8" },
    ));

  app.get("/api/data", async (c) => {
    const runs = await list(factory());

    const cards = (
      await Promise.all(runs.map((r) => card(factory(), r.runId)))
    ).filter((x): x is Card => x !== null);

    for (const c of cards)
      c.executing =
        runs.find((r) => r.runId === runIdFor(c.issue))?.status ===
          "running" || busy.has(runIdFor(c.issue));
    for (const c of cards)
      if (busy.has(runIdFor(c.issue)) && c.kind !== "running")
        Object.assign(c, {
          kind: "running",
          status: "Working…",
          token: undefined,
        });
    const boxes = await sandbox.list().catch(()=>null);

    for (const card of cards) if (card.lane?.workItem) {
      const item = card.lane.workItem;
      const offline = boxes?.find(s => s.name === `fx-uat-${item}`);
      card.sandbox = offline ? `${offline.status} (offline UAT)` : boxes?.find(s=>s.name === `fx-${item}`)?.status ?? (boxes ? 'missing' : 'unavailable');
    }

    const pauses = await pauseRequests();
    const allPaused = pauses.includes("all");

    for (const c of cards)
      if (allPaused || pauses.includes(runIdFor(c.issue))) {
        c.pauseRequested = true;

        if (c.kind === "running") c.status += " · pausing after this";
      }

    for (const c of cards)
      if (c.kind === "done" && c.prUrl) {
        const state = await cachedPrState(c.prUrl);

        if (state === "MERGED")
          Object.assign(c, {
            merged: true,
            status: "Accepted · ready to clean up",
          });

        if (state === "CLOSED")
          Object.assign(c, { status: "Rejected without merging" });
      }

    if (Date.now() - issues.at > 60_000) {
      issues = await tracker.list().then(
        (list) => ({ at: Date.now(), list: list.map((i) => ({ ...i, number: i.id })), error: "" }),
        (e: Error) => ({ at: Date.now(), list: [], error: e.message }),
      );
    }

    const types = await cachedTypes();
    await Promise.all(
      cards.map(async (c) => (c.type = types ? types.get(c.issue) : await cachedType(c.issue))),
    );

    const waiting = issues.list
      .filter((i) => !cards.some((c) => c.issue === i.number))
      .map((i) => ({
        issue: i.number,
        title: i.title,
        url: i.url,
        type: i.type,
        column: "Items",
        stack: i.stack || undefined,
        kind: busy.has(runIdFor(i.number)) ? "running" : "idle",
        status: busy.has(runIdFor(i.number))
          ? "Starting…"
          : i.stack
            ? "Stack · not started"
            : "Not started",
      }));

    return c.json({
      repo: config.repo,
      base: config.base,
      columns: COLUMNS,
      cards: [...waiting, ...cards],
      allPaused,
      issuesError: issues.error,
    });
  });

  app.post('/api/github-pr/:issue', async c => {
    const issue = itemId(c.req.param('issue'));
    const runId = runIdFor(issue);
    const [v, lane] = await Promise.all([view(factory(), runId), laneState(factory(), runId)]);
    const repo = githubRepo(githubRemote);
    const file = lane?.workItem && join(config.checkout, '.factory/delivered', `${lane.workItem}.md`);

    if (!repo || !file || v?.status !== 'success' || v.prUrl !== `file://${file}` || busy.has(runId))
      return c.json({ error: 'No finished local change to open on GitHub' }, 409);

    busy.add(runId);

    try {
      const url = await openLocalPr(repo, lane.base, lane.workItem, file);
      return c.json({ url });
    } catch (error) {
      return c.json({ error: (error as Error).message }, 500);
    } finally {
      busy.delete(runId);
    }
  });

  app.get("/api/diff/:issue", async (c) => {
    const lane = await laneState(
      factory(),
      runIdFor(itemId(c.req.param("issue"))),
    );

    if (!lane?.worktree) return c.text("No worktree yet", 404);

    return c.text(await branchDiff(lane.worktree));
  });

  // Open in editor: config.editor, on the machine running this board, in the item's worktree.
  app.post("/api/editor/:issue", async (c) => {
    const lane = await laneState(factory(), runIdFor(itemId(c.req.param("issue"))));

    if (!config.editor) return c.json({ error: "No editor set: run `flowline setup` to choose one" }, 400);

    if (!lane?.worktree) return c.json({ error: "No worktree yet" }, 404);

    const [command, ...args] = config.editor;
    const child = spawn(command, [...args, lane.worktree], { cwd: lane.worktree, detached: true, stdio: "ignore" });

    try {
      await new Promise((ok, fail) => child.once("spawn", ok).once("error", fail));
    } catch (err) {
      return c.json({ error: `Could not start ${command}: ${(err as Error).message}` }, 500);
    }

    child.unref();
    return c.json({ ok: true });
  });

  // The same diff on its own page (the card links to it): diff.html fetches the route above.
  app.get("/diff/:issue", async (c) => c.html(await readFile(new URL("./board/diff.html", import.meta.url), "utf8")));

  // The work item's body, for a card that has not started yet.
  app.get("/api/item/:issue", async (c) => {
    try {
      return c.text((await tracker.read(itemId(c.req.param("issue")))).body);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 500);
    }
  });

  // What a correction changed in the item since its run read it, read through the tracker only when a card is
  // opened, so the poll never reads it. An item's run only: a stack rewrites its own PR list.
  app.get("/api/changed/:issue", async (c) => {
    try {
      const issue = itemId(c.req.param("issue"));
      const copy = (await laneState(factory(), runIdFor(issue)))?.issue;

      return c.json({
        changed: copy ? itemChanges(copy, await tracker.read(issue)) : [],
      });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 500);
    }
  });

  app.get("/api/log/:issue", async (c) => {
    const lane = await laneState(
      factory(),
      runIdFor(itemId(c.req.param("issue"))),
    );

    const text = lane?.worktree
      ? await readFile(checksLog(lane.worktree), "utf8").catch(() =>
          // Runs from before the log moved into the worktree.
          readFile(
            `${stateRoot}/logs/${lane.workItem}.log`,
            "utf8",
          ).catch(() => ""),
        )
      : "";

    // The last lines, without terminal colours: enough to see what a step is doing or where it hangs.
    return c.text(
      text
        .replace(/\x1b\[[0-9;]*m/g, "")
        .split("\n")
        .slice(-60)
        .join("\n"),
    );
  });

  app.post('/api/recreate/:issue', async c => {
    const id = runIdFor(itemId(c.req.param('issue')));
    const {token} = await c.req.json<{token?:string}>();
    const [current,lane] = await Promise.all([card(factory(),id),laneState(factory(),id)]);

    if (!lane?.workItem || busy.has(id) || current?.waiting?.kind !== 'error' || !token || token !== current.token) return c.json({error:'No matching error wait'},409);

    busy.add(id);

    try {
      const wt = lane.worktree || `${config.worktrees}${lane.workItem}`;
      await sandbox.remove(lane.workItem,true);
      await sandbox.remove(lane.workItem);
      await prepareSandbox(lane.workItem,wt);
      return c.json({ok:true}); // Keep the human wait: Retry is a separate action.
    } catch(err) { return c.json({error:(err as Error).message},500); }
    finally { busy.delete(id); }
  });

  // Friction (WORKFLOW.md): every item's still on disk, finished ones included. Nothing
  // here changes anything on its own: each route below is one human click on one entry.
  app.get("/api/friction", async (c) => c.json({ items: (await allFriction()).map(withScopes) }));

  // The human marks an entry as Flowline's or the project's.
  app.post("/api/friction/:item/:index/scope", async (c) => {
    const { scope } = await c.req.json<{ scope?: FrictionScope }>();

    if (scope !== "factory" && scope !== "project") return c.json({ error: "factory or project" }, 400);

    return frictionAction(c, async ({ item, index }) => {
      await updateFriction(item, (f) => {
        f!.reported[index].scope = scope;
        return f!;
      });
      return { ok: true };
    });
  });

  // A work item to fix it, through the tracker like New item: the template with Why filled in.
  app.post("/api/friction/:item/:index/item", (c) =>
    frictionAction(c, async ({ item, index, entry }) => {
      if (entry.workItem) throw new Error(`Already work item ${entry.workItem}`);

      const { id } = await tracker.create("task", frictionItem(entry, item));
      await updateFriction(item, (f) => {
        f!.reported[index].workItem = id;
        return f!;
      });
      issues.at = 0;
      return { id };
    }));

  // Factory friction as an issue on Flowline's repository: the exact text first, stripped of project content…
  app.get("/api/friction/:item/:index/issue", (c) =>
    frictionAction(c, async ({ entry, friction }) => {
      if (frictionScope(entry) !== "factory") throw new Error("Only friction marked as Flowline's goes to Flowline");

      return flowlineIssue(entry, friction.measured);
    }));

  // …then, on a click, exactly the text the human reviewed, with their own `gh` login.
  app.post("/api/friction/:item/:index/issue", async (c) => {
    const { title, body } = await c.req.json<{ title?: string; body?: string }>();

    if (!title?.trim() || !body?.trim()) return c.json({ error: "A title and a body are required" }, 400);

    return frictionAction(c, async ({ item, index, entry }) => {
      if (frictionScope(entry) !== "factory") throw new Error("Only friction marked as Flowline's goes to Flowline");

      if (entry.issue) throw new Error(`Already sent: ${entry.issue}`);

      const url = await openFlowlineIssue(title.trim(), body.trim());
      await updateFriction(item, (f) => {
        f!.reported[index].issue = url;
        return f!;
      });
      return { url };
    });
  });

  // Items are created through the tracker, so the board needs no GitHub form (or any other tracker's).
  app.post("/api/new", async (c) => {
    const { title, item, type } = await c.req.json<{ title?: string; item?: Parameters<typeof itemBody>[0]; type?: unknown }>();

    if (!title?.trim() || !item) return c.json({ error: "A title and the item's sections are required" }, 400);

    const kind = ItemType.optional().safeParse(type);

    if (!kind.success) return c.json({ error: "The type must be feature, bug or chore" }, 400);

    const body = itemBody(item);
    const problems = readiness({ title, body });

    if (problems.length) return c.json({ error: problems.join("\n") }, 400);

    try {
      const { id } = await tracker.create("task", { title: title.trim(), body: body.trim(), type: kind.data });
      issues.at = 0; // show it without waiting for the next poll
      return c.json({ id });
    } catch (err) { return c.json({ error: (err as Error).message }, 500); }
  });

  app.post("/api/start/:issue", async (c) => {
    const issue = itemId(c.req.param("issue"));
    const runId = runIdFor(issue);

    if (busy.has(runId) || (await view(factory(), runId)))
      return c.json({ error: `${issue} already has a run` }, 409);

    const stack = issues.list.find((i) => i.number === issue)?.stack;
    inBackground(runId, () =>
      stack ? startStack(factory(), issue) : start(factory(), issue),
    );
    return c.json({ ok: true }, 202);
  });

  // Clean up a merged task, or abandon any task that isn't running: remove its worktree and branch, forget the run.
  app.post("/api/cleanup/:issue", async (c) => {
    const issue = itemId(c.req.param("issue"));
    const runId = runIdFor(issue);
    const { abandon } = await c.req.json<{ abandon?: boolean }>();

    const [v, lane] = await Promise.all([
      view(factory(), runId),
      laneState(factory(), runId),
    ]);

    if (!v || busy.has(runId) || v.status === "running")
      return c.json(
        { error: "It is still working; wait until it stops." },
        409,
      );

    const merged =
      v.status === "success" &&
      !!v.prUrl &&
      (await prState(v.prUrl)) === "MERGED";

    if (!merged && !abandon)
      return c.json({ error: "The PR is not merged yet." }, 409);

    busy.add(runId);

    try {
      if (lane?.workItem) {
        const wt = lane.worktree || `${config.worktrees}${lane.workItem}`;

        if (await ownsWorktree(wt)) await removeTask(wt,lane.workItem,!!abandon);
        else if (lane.worktree) throw Error('Worktree predates sandbox ownership records; clean it up with its original factory');
      }

      if (merged) await closeIssue(issue, `Merged in ${v.prUrl}`);
      else await releaseIssue(issue).catch(() => {}); // a run from before claims has no label

      await forget(factory(), runId);
    } catch (error) {
      return c.json({ error: (error as Error).message }, 500);
    } finally {
      busy.delete(runId);
    }

    // A stack waiting on this member moves on to its next one.
    for (const r of await list(factory())) {
      if (
        r.workflow === "stack" &&
        r.waiting?.kind === "member-running" &&
        r.waiting.number === issue &&
        !busy.has(r.runId)
      )
        inBackground(r.runId, () =>
          resume(factory(), r.runId, { retry: true }),
        );
    }

    // The merge happened on origin; say so if the human's own checkout has not caught up.
    return c.json({ ok: true, base: config.base, behind: merged ? await localBaseBehind() : undefined });
  });

  // Pause asks a run (or all) to stop before its next step; resume lifts that and wakes whatever it stopped.
  app.post("/api/pause/:target", async (c) => {
    const raw = c.req.param("target");
    const { on } = await c.req.json<{ on?: boolean }>();

    try {
      const target = raw === "all" ? "all" : runIdFor(itemId(raw));
      await setPaused(target, !!on);

      if (!on)
        for (const runId of await resumable(factory(), target, paused))
          if (!busy.has(runId))
            inBackground(runId, () => resume(factory(), runId, {}));
    } catch (error) {
      return c.json({ error: (error as Error).message }, 400);
    }

    return c.json({ ok: true });
  });

  app.post("/api/act/:issue", async (c) => {
    const runId = runIdFor(itemId(c.req.param("issue")));

    const body = await c.req.json<{
      token?: string;
      action?: string;
      why?: string;
      summary?: string;
      tests?: string;
      design?: string;
      parts?: string;
      baseline?: string;
      agent?: boolean;
      adrs?: string[];
      primitives?: unknown[];
      terms?: unknown[];
      to?: string;
      checkFiles?: Record<string, string>;
    }>();

    const v = await view(factory(), runId);

    if (body.action === "restart") {
      if (busy.has(runId) || v?.status !== "crashed" || crashedToken(v) !== body.token)
        return c.json(
          { error: "This changed since you opened it. Have another look." },
          409,
        );

      inBackground(runId, () => restart(factory(), runId));
      return c.json({ ok: true }, 202);
    }

    if (busy.has(runId) || !v?.waiting || tokenOf(v.waiting) !== body.token)
      return c.json(
        { error: "This changed since you opened it. Have another look." },
        409,
      );

    let data: ResumeData;

    try {
      data = resumeDataFor(v.waiting.kind, body);
    } catch (error) {
      return c.json({ error: (error as Error).message }, 400);
    }

    inBackground(runId, () => resume(factory(), runId, data));
    return c.json({ ok: true }, 202);
  });

  return app;
}
