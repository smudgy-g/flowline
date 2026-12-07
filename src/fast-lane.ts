// The lane as a Mastra workflow (fast, or standard with plan review and a wider code review):
//
//   intake → ┌ provision → plan (human approves) → ┌ implement → test → review → outcome (human approves) ┐ ┐ → draft PR
//            │                                     └──────────── until the outcome is approved ───────────┘ │
//            │                                       → prepare (commit, push) → UAT                         │
//            └──────────────────────────── until UAT passes (a client failure replans) ─────────────────────┘
//
// A step that needs a person or the driver suspends with a payload saying what it waits for (`kind`).
// A step that fails unexpectedly also suspends (kind 'error'), so a factory fix and `flowline retry` continue the run.
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";
import { config } from "./config.ts";
import { ItemId } from "./tracker.ts";
import {
  diffSection,
  adrSection,
  docsSection,
  blockingFindings,
  breakdownPrompt,
  coderPrompt,
  findingsFormatPrompt,
  parsePlan,
  parseCheck,
  formSection,
  protectedEdit,
  planPrompt,
  parseSteps,
  parseUnfinished,
  parseFriction,
  planSteps,
  describeFindings,
  prBody,
  coderSections,
  parsePrSections,
  acceptanceLevel,
  ACCEPTANCE_NOTES,
  parseFindings,
  catalogEntries,
  termEntries,
  retiredSection,
  validChanges,
  reviewPrompt,
  workItemName,
  itemChanges,
  laneOf,
  notReadyComment,
  readiness,
  parseProposedPrs,
  planReviewPrompt,
  splitMembers,
  validSlices,
  membersText,
  SECTIONS,
  type StackMember,
  type MemberPr,
  tagged,
  MAX_PLAN_REVISIONS,
  PLAN_REVIEWERS,
  ADR_DRAFT,
  CatalogChange,
  catalogLine,
  termLine,
  TermChange,
  TERMS_USE,
  markUpdates,
  PRIMITIVES_USE,
  type AdrFile,
  type Friction,
  type FrictionDelta,
  type Lane,
  type Finding,
  type Issue,
  type Plan,
  type PlanExtras,
  type UatReport,
  type FileSize,
  SIZE_STOP,
  ItemCheck,
  TRIAL_NOTES,
  assumptionsSection,
  checkHash,
  checkSummary,
  parseTester,
  testerPrompt,
  trialOf,
  requireReported,
  CHECKS_PATH,
  coversOf,
  selectRegression,
} from "./rules.ts";

/** Which merged checks ran, and why: for the history and the card. */
const regressionNote = (regression: Record<string, string>) =>
  Object.keys(regression).length
    ? `Regression checks: ${Object.entries(regression)
        .map(([name, why]) => `${name} (${why})`)
        .join(", ")}`
    : "";

/** The standard lane's extra code reviewers (factory.config.json). */
const CODE_REVIEWERS = config.skills.codeReviewers;

/** Every side effect the lane has. ops.ts is the real one; tests pass fakes. */
export type Ops = {
  /** Someone asked this run (or every run) to pause: it stops before its next step and waits until resumed. */
  paused(runId: string): Promise<boolean>;
  readIssue(number: string): Promise<Issue>;
  /** Labels the issue as this factory's; fails if another factory has claimed it. Safe to repeat. */
  claim(number: string): Promise<void>;
  branchExists(branch: string): Promise<boolean>;
  /**
   * Factory commit whose UAT inputs (specs, seeds, baseline) this work item is judged against: HEAD, or `at`
   * checked; with `after`, only a commit descending from it. With `inputs` false (acceptance `off`), the commit only:
   * no acceptance inputs or adapter are required.
   */
  uatBaseline(at?: string, after?: string, inputs?: boolean): Promise<string>;
  provision(branch: string, base: string, tester: boolean): Promise<string>;
  checkWorktree(worktree: string): Promise<void>;
  runPi(
    worktree: string,
    role: "coder" | "review" | "planner",
    prompt: string,
  ): Promise<string>;
  /** Formats changed files and refuses migrations; returns the changed files, and which of them the change deletes. */
  inspect(
    worktree: string,
  ): Promise<{ files: string[]; sensitive: string[]; deleted: string[] }>;
  fingerprint(worktree: string): Promise<string>;
  /** The change's size as the PR limit counts it (measureChange in ops.ts), biggest file first. */
  changeSize(worktree: string): Promise<{ lines: number; files: FileSize[] }>;
  /** The task's whole change as a patch, for reviewers, who have no shell. */
  diff(worktree: string): Promise<string>;
  runGates(
    worktree: string,
  ): Promise<
    | { ok: true }
    | { ok: false; gate: string; output: string; blocked?: string[] }
  >;
  commitAndPush(worktree: string, message: string): Promise<string>;
  pushedHead(worktree: string): Promise<string>;
  /**
   * Acceptance of the pushed branch; with `check` (its approved hash), the item's stored check runs in $CHECKS too,
   * beside the `regression` checks (name → files).
   */
  runUat(
    branch: string,
    baseline: string,
    check?: string,
    regression?: Record<string, Record<string, string>>,
  ): Promise<{ run: string; report: UatReport }>;
  /** The regression suite at `commit`: each merged check's files (with its `covers`), by item. */
  mergedChecks(commit: string): Promise<Record<string, Record<string, string>>>;
  /**
   * Adds the item's approved check (`hash`) to the pushed branch in a commit of its own under CHECKS_PATH, with a
   * `covers` file: the paths the change touched and `covers`. Pushes, and returns the new head.
   */
  commitCheck(worktree: string, workItem: string, hash: string, covers: string[]): Promise<string>;
  /**
   * The tester writes the item's check in its own fresh checkout of `base` (with `revise`, starting from the stored
   * one); the check is stored outside every worktree, replacing the earlier one. Its reply, and the check's files.
   */
  writeCheck(
    workItem: string,
    base: string,
    prompt: string,
    revise?: boolean,
  ): Promise<{ reply: string; files: Record<string, string> }>;
  /** Replaces the stored check's files: the developer's own edit. */
  saveCheck(workItem: string, files: Record<string, string>): Promise<void>;
  /** The stored check tried offline on `base`'s tip, through the acceptance adapter: its verdict. */
  trialCheck(workItem: string, base: string, baseline: string): Promise<UatReport>;
  openDraftPr(worktree: string, title: string, body: string): Promise<string>;
  commentOnIssue(number: string, text: string): Promise<void>;
  /** Fails unless every named skill loads in the worktree (a standard run checks its reviewers before it starts). */
  checkSkills(worktree: string, skills: string[]): Promise<void>;
  /** Replaces one form section (`### <name>`) of an issue's body: a split item's `PRs in order` makes it a stack. */
  updateIssueSection(number: string, name: string, text: string): Promise<void>;
  /** Removes the run's worktree, sandbox and local branch, discarding what is in them (a split before any build). */
  removeWorktree(worktree: string, workItem: string): Promise<void>;
  /** A stack member split into more PRs: the stack inserts `parts` after it when it finishes. */
  recordSplit(base: string, member: string, parts: StackMember[]): Promise<void>;
  recordMemberPr(base: string, member: string, pr: Omit<MemberPr, "title">): Promise<void>;
  /**
   * The project's ADRs, ADR template, primitives catalog and glossary (each with its retired file) at a base-branch
   * commit, pinned like the
   * acceptance inputs: a task can't change the knowledge it is judged by. A missing file or folder: "" or none.
   */
  knowledge(at: string): Promise<{
    adrs: AdrFile[];
    adrTemplate: string;
    prTemplate: string;
    primitives?: string;
    retired?: string;
    context?: string;
    retiredTerms?: string;
  }>;
  /**
   * Commits approved ADR drafts (numbered after the base branch's) and catalog changes (an update replaces its entry
   * in place, an add goes after its group's entries, a retire moves its entry to RETIRED_PATH stamped with `item`)
   * and glossary changes (the same, a term retired to RETIRED_TERMS_PATH) alone on the pushed branch, and pushes;
   * returns the head and why any catalog or glossary change was skipped.
   */
  commitAdrs(
    worktree: string,
    drafts: string[],
    primitives: CatalogChange[],
    terms: TermChange[],
    item: string,
  ): Promise<{ head: string; skipped: string[] }>;
  /** Adds an entry to the work item's written history (in its worktree). */
  record(worktree: string, title: string, body?: string): Promise<void>;
  /** Adds measured or reported friction to the work item's records (`friction.json`). */
  friction(worktree: string, delta: FrictionDelta): Promise<void>;
  frictionOf(worktree: string): Promise<Friction | null>;
};

export const MAX_BUILD_CYCLES = 6;

/**
 * Each proposed catalog change against the change: a retire is always kept (the human sees it); an update is kept
 * unless the change deletes one of its code roots (then it should be a retire); an add is kept when one of its code
 * roots (a file, or a folder holding one) is added or modified on the task branch. Otherwise `dropped` says why.
 */
export function checkCatalog(
  proposed: CatalogChange[],
  files: string[],
  deleted: string[],
): Array<{ entry: CatalogChange; dropped?: string }> {
  return proposed.map((entry) => {
    if ("retire" in entry) return { entry };

    const roots = entry.code.map((p) => p.replace(/^\.\//, "").replace(/\/+$/, ""));
    // ponytail: a root counts as deleted only when it is a deleted file; a folder emptied by the change is not seen.
    const gone = roots.find((root) => deleted.includes(root));

    if (entry.update)
      return gone
        ? { entry, dropped: `the change deletes ${gone}: retire the entry instead` }
        : { entry };

    const inChange = roots.some((root) =>
      files.some(
        (f) => !deleted.includes(f) && (f === root || f.startsWith(`${root}/`)),
      ),
    );

    return inChange
      ? { entry }
      : {
          entry,
          dropped: `${gone ? `${gone} is deleted by` : `${entry.code.join(", ")} ${entry.code.length > 1 ? "are" : "is"} not in`} the change`,
        };
  });
}

/** What a task builds on: the configured base, or a stack's branch. Checked, since it becomes a git argument. */
export const Base = z
  .string()
  .refine(
    (b) => b === config.base || /^stack\/[a-z0-9][a-z0-9-]*$/.test(b),
    `${config.base} or stack/<name>`,
  );

const IssueSchema = z.object({
  number: z.string(),
  title: z.string(),
  body: z.string(),
  url: z.string(),
  author: z.string(),
  comments: z.array(z.string()),
});

const PlanSchema = z.object({
  summary: z.string().min(1),
  tests: z.string().min(1),
});

const FindingSchema = z.object({
  severity: z.enum(["critical", "high", "medium", "low", "conflict"]),
  file: z.string(),
  line: z.number(),
  description: z.string(),
});

export const LaneState = z.object({
  workItem: z.string(),
  base: z.string(),
  /** From the issue form: `standard` adds plan review and a wider code review. Older runs have none: fast. */
  lane: z.enum(["fast", "standard"]).optional(),
  /** A stack member split at its plan approval: the one part this run builds; the stack adds the rest after it. */
  scope: z.string().optional(),
  issue: IssueSchema.optional(),
  baseline: z.string(),
  worktree: z.string(),
  plan: PlanSchema.optional(),
  /** What the coder must address next: failed tests, blocking findings, a rejection or a UAT failure. */
  feedback: z.string(),
  /**
   * What the human decided after the plan was approved (send-back notes, retry notes). They override the plan, and
   * go to every later coder and reviewer, so a reviewer checking against the plan can't undo them.
   */
  decisions: z.array(z.string()).optional(),
  /** The human's answers (send-backs, decisions) not yet behind an approved plan: the only source of ADR drafts. */
  answers: z.array(z.string()).optional(),
  /** ADR drafts approved with a plan, committed by Flowline when the change is delivered. */
  adrs: z.array(z.string()).optional(),
  /**
   * Catalog changes proposed with an approved plan, checked against the change at the next outcome gate. Unknown
   * entries, so a run saved with an older shape still loads; read through validChanges, which drops those.
   */
  proposedPrimitives: z.array(z.unknown()).optional(),
  /** Catalog changes confirmed with the outcome, committed with the ADRs (read through validChanges). */
  primitives: z.array(z.unknown()).optional(),
  /** Glossary changes approved with a plan, committed with the ADRs (read through validChanges). */
  terms: z.array(z.unknown()).optional(),
  /** The commit that added them, once pushed. */
  adrCommit: z.string().optional(),
  reliedOn: z.array(z.string()).optional(),
  prSections: z.record(z.string(), z.string()).optional(),
  sensitive: z.array(z.string()).optional(),
  /** The coder's last reply: why it stopped, what it skipped. Shown on the card. */
  coderReply: z.string().optional(),
  /** The approved plan's steps, one coder call each: its own numbered ones, or the planner's split of it. */
  steps: z.array(z.string()).optional(),
  /** Steps already given to the coder, so a restart mid-round goes on from the next one. */
  stepsDone: z.number().optional(),
  /** Steps (1-based) the round's whole-plan call left unfinished and that still get their own call this round. */
  rerun: z.array(z.number()).optional(),
  /** The last review's blocking findings, shown to the next round's reviewers with the coder's reply to them. */
  reviewed: z.string().optional(),
  /** A review's plan conflicts: the run waits for the human's decision before the coder goes on. */
  conflict: z.string().optional(),
  /** The item's check (acceptance `full`): written by the tester, pinned by its hash once approved. */
  check: ItemCheck.optional(),
  /** The checks the last UAT run failed: one failing again stops the run for the human. */
  failedChecks: z.array(z.string()).optional(),
  /** The merged checks the last UAT run selected, each with why (its covers, or acceptance.runAllWhen). */
  regression: z.record(z.string(), z.string()).optional(),
  /** The commit adding the item's check to the regression suite, on delivery. */
  checkCommit: z.string().optional(),
  /** The human chose to carry on past the size limit: no more size stops this run. */
  sizeAccepted: z.boolean().optional(),
  cycles: z.number(),
  lowNotes: z.array(z.string()),
  testedDigest: z.string(),
  approvedDigest: z.string(),
  pushedSha: z.string(),
  uatRun: z.string(),
  uatReport: z.any().optional(),
  prUrl: z.string(),
});

export type LaneState = z.infer<typeof LaneState>;

export const initialState = (): LaneState => ({
  workItem: "",
  base: config.base,
  baseline: "",
  worktree: "",
  feedback: "",
  cycles: 0,
  lowNotes: [],
  testedDigest: "",
  approvedDigest: "",
  pushedSha: "",
  uatRun: "",
  prUrl: "",
});

/** What a person or the driver sends to a suspended step (`flowline plan|approve|reject|findings|retry`). */
const Resume = z.object({
  retry: z.boolean().optional(),
  /** With retry: a note for the coder, kept as a decision. */
  note: z.string().optional(),
  /** With retry: test and review the change as it is, without a coder round (the code is right; something else was wrong). */
  proceed: z.boolean().optional(),
  /** With retry or an approval: judge UAT against this later factory commit (a fixed journey). Forward only. */
  baseline: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/, "a factory commit sha")
    .optional(),
  plan: PlanSchema.optional(),
  /** With plan: the developer's own agent wrote it (`flowline mcp` revise_plan). */
  agent: z.boolean().optional(),
  /** With plan: the ADR drafts, catalog and glossary changes to attach instead of the earlier plan's ([] drops them). */
  adrs: z.array(z.string().trim().regex(ADR_DRAFT)).optional(),
  primitives: z.array(CatalogChange).optional(),
  terms: z.array(TermChange).optional(),
  approve: z
    .boolean()
    .optional()
    .describe("Tick to approve the plan or outcome this step is waiting on"),
  reject: z.string().optional(),
  findings: z.array(FindingSchema).optional(),
  /** With reject at plan approval: who revises, the planner (default), the tester (the check) or both. */
  to: z.enum(["planner", "tester", "both"]).optional(),
  /** After the same check failed twice: fix the code (back to the coder) or the check (back to the tester). */
  fix: z.enum(["code", "check"]).optional(),
  /** The developer's own edit of the item's check: its files, path → text. */
  checkFiles: z.record(z.string(), z.string()).optional(),
  /** At plan approval: split the work into these PRs, in order: a stack, or a stack member keeps the first. */
  split: z.array(z.string()).optional(),
});

export const Waiting = z
  .object({ kind: z.string(), message: z.string() })
  .catchall(z.unknown());

/** Inside one delivery attempt: is the build still good, and has the human approved its outcome? */
const Build = z.object({ ok: z.boolean(), approved: z.boolean() });
const Delivery = z.object({ uatPassed: z.boolean() });

/** What a paused run waits with. Resuming it runs the step as if fresh. */
export const PAUSED = {
  kind: "paused",
  message:
    "Paused. Resume when you're ready; after a sync it carries on with the new code.",
};

export type Ctx<I, S = LaneState, R = z.infer<typeof Resume>> = {
  /** A pause was asked for: a long step checks between its parts and returns suspend(PAUSED). */
  paused: () => Promise<boolean>;
  inputData: I;
  state: S;
  setState: (s: S) => Promise<void>;
  resumeData?: R;
  suspendData?: z.infer<typeof Waiting>;
  suspend: (payload: z.infer<typeof Waiting>) => Promise<any>;
};

/** A guarded step: unexpected errors suspend as kind 'error' instead of failing the run. The stack passes its own schemas. */
export function guardedStep<
  I extends z.ZodTypeAny,
  O extends z.ZodTypeAny,
  S extends z.ZodTypeAny = typeof LaneState,
  R extends z.ZodTypeAny = typeof Resume,
>(
  id: string,
  inputSchema: I,
  outputSchema: O,
  run: (ctx: Ctx<z.infer<I>, z.infer<S>, z.infer<R>>) => Promise<z.infer<O>>,
  schemas?: { state: S; resume: R },
  paused: (runId: string) => Promise<boolean> = async () => false,
) {
  return createStep({
    id,
    inputSchema,
    outputSchema,
    stateSchema: (schemas?.state ?? LaneState) as S,
    resumeSchema: (schemas?.resume ?? Resume) as R,
    suspendSchema: Waiting,
    execute: async (params: any) => {
      const isPaused = () => paused(params.runId);

      // A person's answer to a wait always goes through; a pause stops the run before the next step instead.
      if (!params.resumeData && (await isPaused()))
        return params.suspend(PAUSED);

      // Resumed from a pause, the step runs as if fresh: the pause was not a gate it asked for.
      const fromPause = params.suspendData?.kind === PAUSED.kind;

      const ctx = {
        ...params,
        paused: isPaused,
        resumeData: fromPause ? undefined : params.resumeData,
        // On `flowline retry` the step starts over, so an error payload is not treated as an earlier gate.
        suspendData:
          fromPause || params.resumeData?.retry
            ? undefined
            : params.suspendData,
        setState: (s: z.infer<S>) => params.setState(s),
      };

      try {
        return await run(ctx);
      } catch (error) {
        return params.suspend({
          kind: "error",
          message: `${id} failed: ${(error as Error).message}. Fix the cause, then flowline retry.`,
        });
      }
    },
  });
}

/** A given plan is the developer's, word for word: its tests are the ones its steps name. */
const GIVEN_TESTS = "As the plan says.";

/** The planner's check of a plan, for the history. */
const checkText = (blocking: string[], minor: string[]) =>
  [
    blocking.length
      ? `Questions for you:\n${blocking.map((q) => `- ${q}`).join("\n")}`
      : "Ready.",
    minor.length && `Minor notes:\n${minor.map((q) => `- ${q}`).join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");

const planText = (plan: Plan) => `${plan.summary}\n\nTests:\n${plan.tests}`;

/** A planner's draft for the history: the plan, its open questions, the ADRs it relied on and the ones it drafted. */
const draftText = (d: NonNullable<ReturnType<typeof parsePlan>>) =>
  [
    planText(d.plan),
    d.estimate && `Estimated size: ${d.estimate} changed lines`,
    d.slices.length &&
      `Proposed slices:\n${d.slices.map((s, i) => `${i + 1}. ${s.title}`).join("\n")}`,
    d.questions.length &&
      `Open questions:\n${d.questions.map((q) => `- ${q}`).join("\n")}`,
    d.reliedOn.length && `Relied on ADRs: ${d.reliedOn.join(", ")}`,
    d.usesPrimitives.length &&
      `Uses primitives: ${d.usesPrimitives.join(", ")}`,
    d.adrs.length && `Drafted ADRs:\n\n${d.adrs.join("\n\n")}`,
    d.newPrimitives.length &&
      `Proposed catalog changes:\n${d.newPrimitives.map(catalogLine).join("\n")}`,
    d.newTerms.length &&
      `Proposed glossary changes:\n${d.newTerms.map(termLine).join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");

export type Reviews = {
  findings: Finding[];
  /** Reviewers whose reply had no parseable findings, even when asked again: recorded and skipped. */
  unparsed: string[];
  /** A proposed PR list (the first reviewer's that has one), or []. */
  proposed: string[];
};

/** One fresh read-only call per skill, in parallel; each finding tagged with its reviewer. */
export async function runReviewers(
  skills: string[],
  prompt: (skill: string) => string,
  call: (prompt: string) => Promise<string>,
): Promise<Reviews> {
  const results = await Promise.all(
    skills.map(async (skill) => {
      const reply = await call(prompt(skill));

      const findings =
        parseFindings(reply) ??
        parseFindings(await call(findingsFormatPrompt(reply)));

      return { skill, findings, proposed: parseProposedPrs(reply) };
    }),
  );

  return {
    findings: results.flatMap((r) =>
      r.findings ? tagged(r.skill, r.findings) : [],
    ),
    unparsed: results.filter((r) => !r.findings).map((r) => r.skill),
    proposed: results.map((r) => r.proposed).find((p) => p.length > 1) ?? [],
  };
}

export const describeReviews = (r: Reviews) =>
  [
    r.findings.length ? describeFindings(r.findings) : "No findings.",
    r.unparsed.length &&
      `No parseable findings from: ${r.unparsed.join(", ")} (skipped).`,
    r.proposed.length &&
      `Proposed PRs:\n${r.proposed.map((p, i) => `${i + 1}. ${p}`).join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");

const Input = z.object({
  issue: ItemId,
  base: Base.default(config.base),
});

/** Waits that are a person's decision: the time spent at each is measured friction. */
const GATES = ["plan", "plan-approval", "outcome-approval", "size-limit", "check-failed", "check-approval"];

export function createFastLane(ops: Ops) {
  /** Friction is a record, never a reason to stop: a run without a worktree yet, or a failed write, records nothing. */
  const measure = async (state: LaneState, delta: FrictionDelta) => {
    try {
      if (state.worktree) await ops.friction(state.worktree, delta);
    } catch {
      // ponytail: a lost measurement goes unnoticed; log it if friction numbers ever look short.
    }
  };

  /** The base branch's ADRs, terms and catalog as prompt sections, `use` saying what to do with the catalog. */
  const knowledgeText = (known: Awaited<ReturnType<Ops["knowledge"]>>, use: string) =>
    [adrSection(known.adrs), docsSection(known, use)].filter(Boolean).join("\n\n");

  /** One agent call; what the agent says slowed it down goes into the item's friction. */
  const ask = async (
    state: LaneState,
    role: "coder" | "review" | "planner",
    prompt: string,
  ) => {
    const reply = await ops.runPi(state.worktree, role, prompt);
    const reported = parseFriction(reply);

    if (reported.length)
      await measure(state, {
        reported: reported.map((e) => ({
          ...e,
          role: role === "review" ? "reviewer" : role,
        })),
      });

    return reply;
  };

  // Every step counts its errors and retries, and the time a human gate waited, where the lane already passes.
  const laneStep: typeof guardedStep = (id, i, o, run, schemas) =>
    guardedStep(
      id,
      i,
      o,
      async (ctx) => {
        const c = ctx as unknown as Ctx<unknown>;
        const since = c.suspendData?.waitingSince;

        if (c.resumeData?.retry) await measure(c.state, { retries: 1 });

        if (
          c.resumeData &&
          typeof since === "number" &&
          GATES.includes(c.suspendData!.kind)
        )
          await measure(c.state, {
            waits: { [c.suspendData!.kind]: Date.now() - since },
          });

        try {
          return await run({
            ...ctx,
            suspend: (payload) =>
              ctx.suspend(
                GATES.includes(payload.kind)
                  ? { ...payload, waitingSince: Date.now() }
                  : payload,
              ),
          });
        } catch (error) {
          await measure(c.state, { errors: 1 });
          throw error;
        }
      },
      schemas,
      ops.paused,
    );

  const levelOf = (state: LaneState) =>
    acceptanceLevel(config.acceptance, state.lane ?? "fast", state.issue!.body);

  /** Tries the stored check on the base branch, where it must fail, and records what it found (never the script). */
  const trial = async (
    state: LaneState,
    files: Record<string, string>,
    said: Pick<ItemCheck, "assertions" | "assumptions" | "covers">,
    title: string,
  ): Promise<ItemCheck> => {
    const verdict = await ops
      .trialCheck(state.workItem, state.base, state.baseline)
      .catch((error: Error) => error);

    const check = {
      hash: checkHash(files),
      assertions: said.assertions,
      assumptions: said.assumptions,
      ...(said.covers?.length && { covers: said.covers }),
      ...trialOf(verdict, state.workItem),
    };

    await ops.record(state.worktree, `${title}: it ${TRIAL_NOTES[check.trial]}`, checkSummary(check));
    return check;
  };

  /** The tester writes the item's check (with `note`, revises it) from the item alone, then it is tried. */
  const testCheck = async (state: LaneState, note = "") => {
    const { reply, files } = await ops.writeCheck(
      state.workItem,
      state.base,
      testerPrompt(state.issue!, note),
      !!note,
    );

    return trial(state, files, parseTester(reply), note ? "The tester revised the check" : "The tester wrote the check");
  };

  /** The developer's own edit of the check, tried again. */
  const editCheck = async (state: LaneState, files: Record<string, string>) => {
    await ops.saveCheck(state.workItem, files);
    return trial(state, files, state.check ?? { assertions: [], assumptions: [] }, "You edited the check");
  };

  /** Judges UAT against a later factory commit (a fixed journey) from now on; forward only. */
  async function moveBaseline(state: LaneState, at: string) {
    const baseline = await ops.uatBaseline(at, state.baseline, levelOf(state) !== "off");
    await ops.record(
      state.worktree,
      "You moved the UAT inputs forward",
      `${state.baseline} → ${baseline}`,
    );
    return { ...state, baseline };
  }

  const intake = laneStep(
    "intake",
    Input,
    Delivery,
    async ({ inputData, state, setState }) => {
      const issue = await ops.readIssue(inputData.issue);
      await ops.claim(issue.number);
      const missing = readiness(issue);

      if (missing.length) {
        const comment = notReadyComment(missing);

        // Retry runs intake again: comment only when what is missing has changed.
        if (issue.comments.at(-1)?.trim() !== comment.trim())
          await ops.commentOnIssue(issue.number, comment);

        throw new Error(`Not ready: ${missing.join("; ")}`);
      }

      const workItem = workItemName(issue);

      if (await ops.branchExists(workItem))
        throw new Error(
          `Branch ${workItem} already exists; another run or a person owns it`,
        );

      await setState({
        ...state,
        issue,
        workItem,
        lane: laneOf(issue.body),
        base: inputData.base,
        baseline: await ops.uatBaseline(
          undefined,
          undefined,
          acceptanceLevel(config.acceptance, laneOf(issue.body), issue.body) !== "off",
        ),
      });
      return { uatPassed: false };
    },
  );

  const plan = laneStep(
    "plan",
    Delivery,
    Build,
    async ({ state, setState, resumeData, suspendData, suspend }) => {
      // A split: the human's list, or approving the planner's slices with `pullRequests.split` auto.
      const atApproval = suspendData?.kind === "plan-approval";
      const slices = atApproval ? validSlices(suspendData.slices) : [];

      const members = !atApproval
        ? []
        : resumeData?.split?.length
        ? splitMembers(
            resumeData.split.map((p) => p.trim()).filter(Boolean),
            slices,
            state.issue!,
          )
        : resumeData?.approve && suspendData?.splitMode === "auto"
          ? slices
          : [];

      if (members.length > 1 && state.base === config.base) {
        // The item becomes a stack: its approved plan is the design, and runs.ts swaps this run for the stack's.
        await ops.updateIssueSection(
          state.issue!.number,
          SECTIONS.items,
          membersText(members),
        );
        await ops.record(
          state.worktree,
          `You split this into a stack of ${members.length} PRs`,
          membersText(members),
        );
        await ops.removeWorktree(state.worktree, state.workItem);

        return suspend({
          kind: "stacked",
          message: `Split into a stack of ${members.length} PRs.`,
          issue: state.issue!.number,
          design: planText(suspendData!.plan as Plan),
          // The check approved with the split tests the whole item: the stack's own, run in its final check.
          ...(levelOf(state) === "full" && state.check && { check: { ...state.check, approved: true } }),
        });
      }

      // A stack member keeps the first part and replans for it; the stack inserts the rest after it (stack.ts).
      if (members.length > 1) {
        state = { ...state, scope: members[0].title };
        await setState(state);
        await ops.recordSplit(state.base, state.issue!.number, members.slice(1));
        await ops.record(
          state.worktree,
          `You split this into ${members.length} PRs`,
          members.map((m, i) => `${i + 1}. ${m.title}`).join("\n"),
        );
      }

      // The check alone, sent back to the tester or edited by the developer: the plan waits as it was.
      if (atApproval && (resumeData?.checkFiles || (resumeData?.reject && resumeData.to === "tester"))) {
        if (resumeData.reject) {
          await ops.record(state.worktree, "You sent the check back to the tester", resumeData.reject);
          await measure(state, { sendBacks: 1 });
        }

        state = {
          ...state,
          check: resumeData.checkFiles
            ? await editCheck(state, resumeData.checkFiles)
            : await testCheck(state, resumeData.reject),
        };
        await setState(state);
        return suspend({ ...suspendData });
      }

      if (
        resumeData?.approve &&
        suspendData?.kind === "plan-approval" &&
        members.length < 2
      ) {
        if (resumeData.baseline)
          state = await moveBaseline(state, resumeData.baseline);

        // Approving the plan approves the ADRs drafted from the human's answers with it, and its glossary changes
        // (no code to check them against); its catalog entries stay proposed until the outcome confirms them.
        const adrs = (suspendData.adrs as string[] | undefined) ?? [];

        const primitives = validChanges(suspendData.newPrimitives);
        const terms = validChanges(suspendData.newTerms, TermChange);

        await ops.record(
          state.worktree,
          state.plan
            ? "You approved a revised plan"
            : `You approved the plan for ${state.issue!.number}: ${state.issue!.title}`,
          [
            planText(suspendData.plan as Plan),
            adrs.length &&
              `ADRs to commit on delivery:\n\n${adrs.join("\n\n")}`,
            primitives.length &&
              `Catalog changes proposed, checked against the change when you approve the outcome:\n${primitives.map(catalogLine).join("\n")}`,
            terms.length &&
              `Glossary changes to commit on delivery:\n${terms.map(termLine).join("\n")}`,
            levelOf(state) === "full" &&
              state.check &&
              `With the item's check (${state.check.hash.slice(0, 12)}):\n${checkSummary(state.check)}`,
          ]
            .filter(Boolean)
            .join("\n\n"),
        );

        await setState({
          ...state,
          ...(levelOf(state) === "full" &&
            state.check && { check: { ...state.check, approved: true } }),
          plan: suspendData.plan as Plan,
          reliedOn: (suspendData.reliedOn as string[] | undefined) ?? [],
          steps: undefined,
          stepsDone: 0,
          answers: [],
          adrs: [...(state.adrs ?? []), ...adrs],
          proposedPrimitives: [
            ...(state.proposedPrimitives ?? []),
            ...primitives,
          ],
          terms: [...(state.terms ?? []), ...terms],
        });
        return { ok: true, approved: false };
      }

      if (resumeData?.plan) {
        // A written plan gets the planner's check; a refused one waits to be fixed.
        const refusal = protectedEdit(
          resumeData.plan.summary,
          config.paths.protected,
        );

        if (refusal) {
          await ops.record(state.worktree, "The plan was refused", refusal);
          return suspend({
            ...suspendData!,
            message: `The plan was refused: write it again.\n${refusal}`,
          });
        }

        // The ADRs and catalog entries drafted with an earlier plan still wait for approval, unless the plan comes
        // with its own ([] drops them).
        const earlier: Record<string, unknown> =
          suspendData?.kind === "plan-approval" ? suspendData : {};

        const adrs = resumeData.adrs ?? (earlier.adrs as string[] | undefined) ?? [];

        const proposed =
          resumeData.primitives ?? validChanges(earlier.newPrimitives);

        const terms =
          resumeData.terms ?? validChanges(earlier.newTerms, TermChange);

        const carried =
          (!resumeData.adrs && adrs.length > 0) ||
          (!resumeData.primitives && proposed.length > 0) ||
          (!resumeData.terms && terms.length > 0);

        const known: { primitives?: string; context?: string } =
          proposed.length || terms.length
            ? await ops.knowledge(state.baseline)
            : {};

        const newPrimitives = markUpdates(
          proposed,
          catalogEntries(known.primitives ?? ""),
        );

        const newTerms = markUpdates(terms, termEntries(known.context ?? ""));

        if (resumeData.agent)
          await ops.record(
            state.worktree,
            "Your agent revised the plan",
            [
              planText(resumeData.plan),
              adrs.length && `ADRs attached:\n\n${adrs.join("\n\n")}`,
              newPrimitives.length &&
                `Catalog changes attached:\n${newPrimitives.map(catalogLine).join("\n")}`,
              newTerms.length &&
                `Glossary changes attached:\n${newTerms.map(termLine).join("\n")}`,
            ]
              .filter(Boolean)
              .join("\n\n"),
          );

        return suspend({
          kind: "plan-approval",
          message: "Human: read the plan, then approve (or reject with why).",
          plan: resumeData.plan,
          adrs,
          newPrimitives,
          newTerms,
          ...(carried && { carried: true }),
        });
      }

      /** What a re-read on send-back found corrected in the item. */
      let corrected: string[] = [];

      if (resumeData?.reject) {
        await ops.record(
          state.worktree,
          "You sent the plan back",
          resumeData.reject,
        );
        await measure(state, { sendBacks: 1 });
        state = {
          ...state,
          answers: [...(state.answers ?? []), resumeData.reject],
        };
        await setState(state);

        // Before a plan is approved nothing is built: a send-back re-reads the item, so a correction reaches the
        // planner. Once one is approved (a UAT failure replans) the run keeps its copy: the tester judges against it.
        if (!state.plan) {
          const now = await ops.readIssue(state.issue!.number);
          corrected = itemChanges(state.issue!, now);

          if (corrected.length) {
            const lane = state.lane ?? "fast";

            const problems = [
              ...readiness(now),
              ...(laneOf(now.body) === lane
                ? []
                : [
                    `### Lane: this run's lane is ${lane}; the item now says ${laneOf(now.body)}. Put it back, or abandon this run and start the item again.`,
                  ]),
            ];

            if (problems.length) {
              await ops.record(
                state.worktree,
                `Re-read the item: changed ${corrected.join(", ")}, but it can't be used`,
                problems.join("\n"),
              );
              return suspend({ ...suspendData!, itemProblems: problems });
            }

            state = { ...state, issue: now };
            await setState(state);
            await ops.record(
              state.worktree,
              `Re-read the item: changed ${corrected.join(", ")}`,
              `${now.title}\n\n${now.body}`,
            );
          }
        }
      }

      // At `full` the tester writes the item's check alongside, from the item alone; again for a corrected item or a
      // send-back to both. Every wait below has it first.
      const testerNote = resumeData?.reject && resumeData.to === "both" ? resumeData.reject : "";

      if (resumeData?.retry && resumeData.baseline) {
        state = await moveBaseline(state, resumeData.baseline);
        await setState(state);
      }

      const testing =
        levelOf(state) === "full" && (!state.check || testerNote || corrected.length)
          ? testCheck(state, testerNote)
          : undefined;

      testing?.catch(() => {}); // awaited by wait(); a planner failure first must not leave it unhandled

      const wait = async (payload: Parameters<typeof suspend>[0]) => {
        if (testing) {
          state = { ...state, check: await testing };
          await setState(state);
        }

        return suspend(payload);
      };

      // The planner drafts (or revises) the plan; the human approves it. A rejection, a UAT failure and earlier
      // decisions are what it revises against. state.feedback stays for the coder.
      const why = [
        resumeData?.reject && `Plan sent back: ${resumeData.reject}`,
        corrected.length &&
          `The item was corrected since the last draft (${corrected.join(", ")}): plan against it as it is now.`,
        state.feedback,
        ...(state.decisions ?? []),
      ]
        .filter(Boolean)
        .join("\n");

      const previous =
        suspendData?.kind === "plan-approval"
          ? (suspendData.plan as Plan)
          : state.plan;

      const known = await ops.knowledge(state.baseline);
      const catalog = catalogEntries(known.primitives ?? "");

      const knowledge = {
        adrs: adrSection(known.adrs),
        answers: state.answers ?? [],
        template: known.adrTemplate,
        docs: [docsSection(known, PRIMITIVES_USE.plan, TERMS_USE), retiredSection(known)]
          .filter(Boolean)
          .join("\n\n"),
        protectedPaths: config.paths.protected,
        maxChangedLines: config.pullRequests.maxChangedLines,
      };

      // An agent never records a decision the human did not make: no answer, no ADR.
      const fromHuman = <T extends { adrs: string[] }>(d: T | null): T | null =>
        d && (knowledge.answers.length ? d : { ...d, adrs: [] });

      /** The planner's check of a plan, read-only: what it finds is the human's to answer, never a rewrite. */
      const check = async (p: Plan) => {
        const checked = fromHuman(
          parseCheck(
            await ask(
              state,
              "planner",
              planPrompt(state.issue!, { check: p, notes: why }, state.scope, knowledge),
            ),
          ),
        );

        return (
          checked ?? {
            ...parseCheck("```json\n{}\n```")!,
            blocking: [
              "The planner's check gave no readable result: send the plan back to check it again.",
            ],
          }
        );
      };

      /** One round of the standard lane's plan reviewers; `earlier`, a follow-up that only checks those were fixed. */
      const review = async (
        p: Plan,
        questions: string[],
        title: string,
        earlier: Finding[] = [],
      ) => {
        const reviews = await runReviewers(
          PLAN_REVIEWERS,
          (skill) =>
            planReviewPrompt(
              state.issue!,
              p,
              questions,
              skill,
              state.scope,
              knowledge.adrs,
              earlier.length ? describeFindings(earlier) : undefined,
            ),
          (prompt) => ask(state, "review", prompt),
        );

        const open = reviews.findings.filter((f) => f.severity !== "low");
        await ops.record(
          state.worktree,
          `${title}: ${open.length ? `${open.length} to address` : "nothing to address"}`,
          describeReviews(reviews),
        );
        return { reviews, open };
      };

      /** The plan approval: the plan, what the planner found and proposed, and the reviewers' findings. */
      const approval = (
        p: Plan,
        d: PlanExtras,
        reviews: Reviews | undefined,
        extra: Record<string, unknown>,
      ) => {
        // Over the limit, the planner's slices are offered as a stack (`ask`) or approving applies them (`auto`).
        const limit = config.pullRequests.maxChangedLines;
        const split = config.pullRequests.split;

        const over =
          split !== "off" &&
          !state.scope &&
          (d.estimate ?? 0) > limit &&
          d.slices.length > 1;

        return wait({
          kind: "plan-approval",
          message:
            "Human: read the plan, then approve (or send it back with what to change).",
          plan: p,
          questions: d.questions,
          reliedOn: d.reliedOn,
          adrs: d.adrs,
          usesPrimitives: d.usesPrimitives.map((id) => {
            const entry = catalog.find((e) => e.id === id);
            return entry ? `${entry.name} (${id})` : id;
          }),
          newPrimitives: markUpdates(d.newPrimitives, catalog),
          newTerms: markUpdates(d.newTerms, termEntries(known.context ?? "")),
          ...(reviews && {
            findings: reviews.findings,
            proposedPrs: reviews.proposed,
            unreviewed: reviews.unparsed,
          }),
          ...(state.scope && { scope: state.scope }),
          ...(d.estimate && { estimate: d.estimate, limit }),
          ...(over && { slices: d.slices, splitMode: split }),
          ...extra,
        });
      };

      // The developer's own plan, before one is approved, for the whole item: checked (and reviewed in the
      // standard lane), never rewritten. What the planner or reviewers find waits for the developer: they correct the
      // item or answer, then send it back. A replan after approval (a UAT failure) drafts, as without one.
      const given =
        !state.plan && !state.scope
          ? formSection(state.issue!.body, SECTIONS.implementationPlan)
          : "";

      if (given) {
        const mine: Plan = { summary: given, tests: GIVEN_TESTS };

        // A send-back of a reviewed plan is the follow-up round: were the last round's findings fixed?
        const earlier =
          suspendData?.kind === "plan-approval" && suspendData.given
            ? ((suspendData.findings as Finding[] | undefined) ?? []).filter(
                (f) => f.severity !== "low",
              )
            : [];

        const reviewed =
          state.lane === "standard"
            ? await review(mine, [], "Plan review of your plan", earlier)
            : undefined;

        const checked = await check(mine);
        const refusal = protectedEdit(given, config.paths.protected);

        const blocking = [refusal, ...checked.blocking].filter(
          (q): q is string => !!q,
        );

        await ops.record(
          state.worktree,
          `The planner checked your plan: ${blocking.length ? `${blocking.length} question${blocking.length > 1 ? "s" : ""} for you` : "ready"}`,
          checkText(blocking, checked.minor),
        );
        await measure(state, { questions: blocking.length });

        return approval(mine, checked, reviewed?.reviews, {
          given: true,
          blocking,
          minor: checked.minor,
          ...(blocking.length && {
            message:
              "The planner has questions about your plan. Correct the item or answer them, then send it back: it is checked again.",
          }),
        });
      }

      // A plan that edits a protected path is as unusable as none: a work item can't change them.
      const refused = (d: ReturnType<typeof parsePlan>) =>
        d && protectedEdit(d.plan.summary, config.paths.protected);

      /** The planner's draft; one it drafts with a protected-path edit goes back to it once, with the reason. */
      const draft = async (revise?: Parameters<typeof planPrompt>[1]) => {
        const reply = async (r: typeof revise) =>
          fromHuman(
            parsePlan(
              await ask(
                state,
                "planner",
                planPrompt(state.issue!, r, state.scope, knowledge),
              ),
            ),
          );

        const first = await reply(revise);
        const refusal = refused(first);

        if (!first || !refusal) return { drafted: first, refusal };

        await ops.record(
          state.worktree,
          "The planner's draft was refused",
          `${refusal}\n\n${first.plan.summary}`,
        );
        await measure(state, { planRevisions: 1 });

        const again = await reply({
          ...revise,
          draft: first.plan,
          notes: [revise?.notes, refusal].filter(Boolean).join("\n"),
        });

        return { drafted: again, refusal: refused(again) };
      };

      const first = await draft(
        why || previous ? { draft: previous, notes: why } : undefined,
      );

      let drafted = first.drafted;

      if (!drafted || first.refusal)
        // The planner gave nothing usable: the human or the driver writes it, as before. The board shows the lines
        // after the first.
        return wait({
          kind: "plan",
          message: [
            "The planner gave no usable plan. Write it here, or ask the driver.",
            first.refusal,
            why,
          ]
            .filter(Boolean)
            .join("\n"),
          issue: state.issue,
        });

      await ops.record(
        state.worktree,
        "The planner drafted a plan",
        draftText(drafted),
      );

      // A draft that replaces an earlier one (sent back, UAT failed, split) is a revision.
      if (previous) await measure(state, { planRevisions: 1 });

      // Standard: reviewers check every draft; what they find goes back to the planner up to MAX_PLAN_REVISIONS
      // times, each later round only checking the last one's findings were fixed; then the plan waits for you with
      // whatever is still open. A PR split is only ever proposed.
      // ponytail: a restart mid-review starts the drafting and review over; save each round if restarts get common.
      let reviews: Reviews | undefined;

      if (state.lane === "standard") {
        let earlier: Finding[] = [];

        for (let revision = 0; ; revision++) {
          const current = drafted;

          const round = await review(
            current.plan,
            current.questions,
            `Plan review${revision ? ` of revision ${revision}` : ""}`,
            earlier,
          );

          reviews = round.reviews;

          if (!round.open.length || revision >= MAX_PLAN_REVISIONS) break;

          // A revision still refused after its retry is dropped: the earlier, passing draft waits for you.
          const { drafted: revised, refusal: still } = await draft({
            draft: current.plan,
            notes: why,
            findings: describeFindings(round.open),
          });

          if (!revised || still) break;

          drafted = revised;
          earlier = round.open;
          await measure(state, { planRevisions: 1 });
          await ops.record(
            state.worktree,
            `The planner revised the plan (revision ${revision + 1})`,
            draftText(revised),
          );
        }
      }

      // The same check as a given plan's, on the final draft.
      const checked = await check(drafted.plan);

      if (checked.blocking.length || checked.minor.length)
        await ops.record(
          state.worktree,
          `The planner checked its plan: ${checked.blocking.length ? `${checked.blocking.length} question${checked.blocking.length > 1 ? "s" : ""} for you` : "ready"}`,
          checkText(checked.blocking, checked.minor),
        );

      await measure(state, {
        questions: drafted.questions.length + checked.blocking.length,
      });

      return approval(drafted.plan, drafted, reviews, {
        blocking: checked.blocking,
        minor: checked.minor,
      });
    },
  );

  // Before the plan: the planner reads the code in the worktree.
  const provision = laneStep(
    "provision",
    Delivery,
    Delivery,
    async ({ inputData, state, setState }) => {
      if (state.worktree) {
        await ops.checkWorktree(state.worktree);
      } else {
        const worktree = await ops.provision(state.workItem, state.base, levelOf(state) === "full");
        await setState({ ...state, worktree });

        if (state.lane === "standard")
          await ops.checkSkills(worktree, [
            ...new Set([...PLAN_REVIEWERS, ...CODE_REVIEWERS]),
          ]);
      }

      return inputData;
    },
  );

  const implement = laneStep(
    "implement",
    Build,
    Build,
    async ({ state, setState, resumeData, suspendData, suspend, paused }) => {
      // Carry on past the size limit: the round is done, so its change goes to the checks as it is.
      if (resumeData?.approve && suspendData?.kind === "size-limit") {
        await ops.record(
          state.worktree,
          "You carried on past the size limit",
          `${String(suspendData.lines)} changed lines. No more size stops this run.`,
        );
        await setState({ ...state, sizeAccepted: true });
        return { ok: true, approved: false };
      }

      if (state.cycles >= MAX_BUILD_CYCLES && !resumeData?.retry) {
        await ops.record(
          state.worktree,
          `Stopped after ${MAX_BUILD_CYCLES} rounds`,
          "Waiting for Retry or Abandon.",
        );

        return suspend({
          kind: "cycle-limit",
          message: `${MAX_BUILD_CYCLES} build cycles without an approved outcome. flowline retry allows ${MAX_BUILD_CYCLES} more; or abort.`,
          feedback: state.feedback,
        });
      }

      // Another round would only swap one half of a contradiction for the other: the human decides first.
      if (state.conflict && !resumeData?.retry)
        return suspend({
          kind: "cycle-limit",
          message: `The reviewers disagree with the plan or with the last round:\n${state.conflict}\n\nDecide, then Retry.`,
          feedback: state.feedback,
          conflict: state.conflict,
        });

      if (state.conflict) state = { ...state, conflict: undefined };

      const cycles =
        resumeData?.retry && state.cycles >= MAX_BUILD_CYCLES
          ? 0
          : state.cycles;

      const note = resumeData?.retry ? resumeData.note?.trim() : undefined;

      if (note) {
        await ops.record(state.worktree, "You retried with a decision", note);

        state = {
          ...state,
          decisions: [...(state.decisions ?? []), note],
          answers: [...(state.answers ?? []), note],
          feedback: [note, state.feedback].filter(Boolean).join("\n\n"),
        };
      }

      if (resumeData?.retry && resumeData.baseline)
        state = await moveBaseline(state, resumeData.baseline);

      if (resumeData?.retry && resumeData.proceed) {
        await ops.record(
          state.worktree,
          `Round ${cycles} · you sent the change to the checks as it is`,
        );
        await setState({ ...state, cycles, feedback: "" });
        return { ok: true, approved: false };
      }

      // The approved check's assumptions are requirements, in words; the coder never sees the check.
      const known = await ops.knowledge(state.baseline);

      const knowledge = [
        knowledgeText(known, PRIMITIVES_USE.code),
        levelOf(state) === "full" && state.check?.approved
          ? assumptionsSection(state.check.assumptions)
          : "",
      ]
        .filter(Boolean)
        .join("\n\n");

      // An approved plan's steps go to the coder one call each (saved as they go), then one whole-plan call with any
      // feedback. Once given, later rounds are just that last call.
      // A plan without numbered steps (a spec pasted as is) is split by a read-only planner that reads the code, as
      // Swamp's controller did by hand. An unusable split leaves it one step, as before.
      let steps = state.steps;

      if (!steps) {
        steps = planSteps(state.plan!.summary);

        if (!steps.length)
          steps =
            parseSteps(
              await ops.runPi(
                state.worktree,
                "planner",
                breakdownPrompt(state.plan!),
              ),
            ) ?? [];

        state = { ...state, steps };
        await setState(state);
      }

      const replies: string[] = [];
      const round = cycles + 1;
      // Restarted while the whole-plan call's unfinished steps were being given out: that call is done.
      const resuming = !!state.rerun?.length;

      // Restarted mid-round, the steps already given are in the worktree, so there is nothing to compare against.
      const midRound =
        resuming ||
        ((state.stepsDone ?? 0) > 0 && state.stepsDone! < steps.length);

      const before = midRound ? null : await ops.fingerprint(state.worktree);

      const giveStep = async (index: number, again: boolean) => {
        const stepReply = await ask(
          state,
          "coder",
          coderPrompt(
            state.issue!,
            state.plan!,
            "",
            state.decisions,
            { index, total: steps.length, text: steps[index] },
            knowledge,
          ),
        );

        replies.push(`Step ${index + 1}${again ? " again" : ""}: ${stepReply}`);
        await ops.record(
          state.worktree,
          `Round ${round} · coder, step ${index + 1} of ${steps.length}${again ? " again" : ""}`,
          `${steps[index]}\n\nThe coder said:\n${stepReply}`,
        );
      };

      // Pauses between coder calls only where a restart picks up exactly there (mid-round, or mid re-run).
      for (let index = state.stepsDone ?? 0; index < steps.length; index++) {
        if (index > (state.stepsDone ?? 0) && (await paused()))
          return suspend(PAUSED);

        await giveStep(index, false);
        await setState({
          ...state,
          stepsDone: index + 1,
          coderReply: replies.join("\n\n").slice(-6000),
        });
      }

      if (!resuming) {
        const reply = await ask(
          state,
          "coder",
          coderPrompt(
            state.issue!,
            state.plan!,
            state.feedback,
            state.decisions,
            undefined,
            knowledge,
            known.prTemplate,
          ),
        );

        replies.push(reply);

        const written = parsePrSections(
          reply,
          coderSections(known.prTemplate).map((p) => p.heading),
        );

        const { files } = await ops.inspect(state.worktree);
        const rerun = parseUnfinished(reply, steps.length);

        await ops.record(
          state.worktree,
          `Round ${round} · coder`,
          [
            state.feedback && `Asked to fix:\n${state.feedback.slice(-2000)}`,
            `The coder said:\n${reply}`,
            `Files in the change now: ${files.length ? files.join(", ") : "none"}`,
            rerun.length &&
              `Steps ${rerun.join(", ")} each get their own call now.`,
          ]
            .filter(Boolean)
            .join("\n\n"),
        );
        state = {
          ...state,
          stepsDone: steps.length,
          rerun,
          coderReply: replies.join("\n\n").slice(-6000),
          prSections: { ...state.prSections, ...written },
        };
        await setState(state);
      }

      // A whole-plan call faced with big unfinished steps gives up on them; one call per step gets them done.
      while (state.rerun?.length) {
        if (await paused()) return suspend(PAUSED);

        const [step, ...rest] = state.rerun;
        await giveStep(step - 1, true);
        state = {
          ...state,
          rerun: rest,
          coderReply: replies.join("\n\n").slice(-6000),
        };
        await setState(state);
      }

      const { files } = await ops.inspect(state.worktree);
      const reply = replies.at(-1) ?? state.coderReply ?? "";
      await setState({
        ...state,
        cycles: cycles + 1,
        feedback: "",
        stepsDone: steps.length,
        rerun: [],
        coderReply: replies.join("\n\n").slice(-6000) || state.coderReply,
      });

      // Nothing new to test: the coder stopped (blocked, or it thinks it's done). Its reply says why; testing would only
      // send it the same failure again. A changed plan or a fix outside the worktree comes first. Earlier rounds'
      // files don't count, so this compares with the round's start, not with the base.
      if (
        !files.length ||
        (before !== null && (await ops.fingerprint(state.worktree)) === before)
      )
        return suspend({
          kind: "no-change",
          message: `The coder changed nothing this round. It said:\n${reply.slice(-3000)}\n\nRetry with a note, or Proceed to test the change as it is.`,
          reply,
        });

      // The PR's size after each round; past SIZE_STOP times the limit the human decides, unless splitting is off.
      const size = await ops.changeSize(state.worktree);
      const limit = config.pullRequests.maxChangedLines;
      const biggest = size.files.slice(0, 5).map((f) => `${f.file} (${f.lines})`);

      await ops.record(
        state.worktree,
        `Round ${round} · ${size.lines} changed lines (limit ${limit})`,
        biggest.join("\n"),
      );

      if (config.pullRequests.split !== "off" && !state.sizeAccepted && size.lines > limit * SIZE_STOP)
        return suspend({
          kind: "size-limit",
          message: `This PR has ${size.lines} changed lines, past ${Math.round(limit * SIZE_STOP)} (${SIZE_STOP} × the limit of ${limit}). Biggest files: ${biggest.join(", ")}. Carry on (no more size stops this run), or abandon.`,
          lines: size.lines,
          limit,
          files: size.files.slice(0, 5),
        });

      return { ok: true, approved: false };
    },
  );

  const test = laneStep(
    "test",
    Build,
    Build,
    async ({ inputData, state, setState }) => {
      if (!inputData.ok) return inputData;

      const result = await ops.runGates(state.worktree);

      await measure(state, {
        checkRounds: 1,
        checkFailures: result.ok ? 0 : 1,
        blockedHosts: result.ok ? [] : result.blocked,
      });

      await ops.record(
        state.worktree,
        `Round ${state.cycles} · checks ${result.ok ? "passed" : `failed at "${result.gate}"`}`,
        result.ok ? "" : `\`\`\`\n${result.output.trim()}\n\`\`\``,
      );

      if (!result.ok) {
        await setState({
          ...state,
          feedback: `Test gate "${result.gate}" failed:\n${result.output}`,
        });
        return { ok: false, approved: false };
      }

      await setState({
        ...state,
        testedDigest: await ops.fingerprint(state.worktree),
      });
      return inputData;
    },
  );

  const review = laneStep(
    "review",
    Build,
    Build,
    async ({
      inputData,
      state,
      setState,
      resumeData,
      suspendData,
      suspend,
    }) => {
      if (!inputData.ok) return inputData;

      const call = (prompt: string) => ask(state, "review", prompt);

      const knowledge = [
        knowledgeText(await ops.knowledge(state.baseline), PRIMITIVES_USE.review),
        diffSection(await ops.diff(state.worktree)),
      ]
        .filter(Boolean)
        .join("\n\n");

      // Standard: four more reviewers alongside the main one. Their findings are kept while the main one's wait for
      // `flowline findings`, so answering that doesn't run them again.
      const last = state.reviewed
        ? { findings: state.reviewed, reply: state.coderReply ?? "" }
        : undefined;

      const extras: Promise<Reviews> =
        state.lane !== "standard"
          ? Promise.resolve({ findings: [], unparsed: [], proposed: [] })
          : suspendData?.kind === "findings" && suspendData.extra
            ? Promise.resolve(suspendData.extra as Reviews)
            : runReviewers(
                CODE_REVIEWERS,
                (skill) =>
                  reviewPrompt(
                    `origin/${state.base}`,
                    state.plan!,
                    state.decisions,
                    skill,
                    knowledge,
                    last,
                  ),
                call,
              );

      extras.catch(() => {}); // awaited below; a failure while the main review runs must not go unhandled
      let findings: Finding[] | null = resumeData?.findings ?? null;
      let reply = "";

      if (!findings) {
        reply = await call(
          reviewPrompt(
            `origin/${state.base}`,
            state.plan!,
            state.decisions,
            undefined,
            knowledge,
            last,
          ),
        );
        findings =
          parseFindings(reply) ??
          parseFindings(await call(findingsFormatPrompt(reply)));
      }

      const extra = await extras;

      if (!findings)
        return suspend({
          kind: "findings",
          message:
            "The reviewer gave no parseable findings, even when asked again. Retry runs the review again.",
          reply,
          extra,
        });

      if (extra.unparsed.length)
        await ops.record(
          state.worktree,
          `Round ${state.cycles} · skipped reviewers`,
          `No parseable findings from: ${extra.unparsed.join(", ")}.`,
        );

      findings = [...findings, ...extra.findings];
      const blocking = blockingFindings(findings);
      const conflicts = findings.filter((f) => f.severity === "conflict");
      await measure(state, { reviewRounds: 1 });

      const lowNotes = findings
        .filter((f) => !blocking.includes(f) && !conflicts.includes(f))
        .map((f) => `${f.severity} ${f.file}:${f.line} ${f.description}`);

      await ops.record(
        state.worktree,
        `Round ${state.cycles} · review: ${blocking.length ? `${blocking.length} blocking` : "nothing blocking"}${conflicts.length ? `, ${conflicts.length} plan conflict${conflicts.length > 1 ? "s" : ""}` : ""}`,
        [
          conflicts.length && `Plan conflicts:\n${describeFindings(conflicts)}`,
          blocking.length && describeFindings(blocking),
          lowNotes.length && `Notes:\n${lowNotes.join("\n")}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      );
      await setState({
        ...state,
        lowNotes,
        reviewed: describeFindings(blocking),
        conflict: describeFindings(conflicts) || undefined,
        feedback: blocking.length
          ? `Code review findings:\n${describeFindings(blocking)}`
          : "",
      });
      return {
        ok: blocking.length === 0 && conflicts.length === 0,
        approved: false,
      };
    },
  );

  const outcome = laneStep(
    "outcome",
    Build,
    Build,
    async ({
      inputData,
      state,
      setState,
      resumeData,
      suspendData,
      suspend,
    }) => {
      if (!inputData.ok) return inputData;

      if (resumeData?.reject) {
        await ops.record(
          state.worktree,
          `Round ${state.cycles} · you sent the change back`,
          resumeData.reject,
        );
        await measure(state, { sendBacks: 1 });

        await setState({
          ...state,
          decisions: [...(state.decisions ?? []), resumeData.reject],
          answers: [...(state.answers ?? []), resumeData.reject],
          cycles: 0,
          feedback: `Outcome rejected by the human: ${resumeData.reject}`,
        });
        return { ok: false, approved: false };
      }

      const { files, sensitive, deleted } = await ops.inspect(state.worktree);
      const digest = await ops.fingerprint(state.worktree);

      const proposed = validChanges(state.proposedPrimitives);
      const stale = (state.proposedPrimitives?.length ?? 0) - proposed.length;
      const catalog = checkCatalog(proposed, files, deleted);

      if (digest !== state.testedDigest)
        return suspend({
          kind: "changed",
          message:
            'Files changed after testing. Revert those edits and flowline retry, or flowline reject "<why>" to send it back to implement.',
          files,
        });

      if (resumeData?.approve) {
        // Approval is for what was shown: the digest the gate suspended with.
        if (suspendData?.digest === digest) {
          if (resumeData.baseline)
            state = await moveBaseline(state, resumeData.baseline);

          await ops.record(
            state.worktree,
            `Round ${state.cycles} · you approved the change`,
            `Files: ${files.join(", ")}`,
          );

          const dropped = [
            ...catalog.flatMap((c) => (c.dropped ? [`${c.entry.id}: ${c.dropped}`] : [])),
            ...(stale ? [`${stale} in an older catalog shape: propose ${stale > 1 ? "them" : "it"} again`] : []),
          ];

          if (dropped.length)
            await ops.record(
              state.worktree,
              "Dropped proposed catalog changes",
              dropped.join("\n"),
            );

          await setState({
            ...state,
            approvedDigest: digest,
            sensitive,
            proposedPrimitives: [],
            primitives: [
              ...(state.primitives ?? []),
              ...catalog.filter((c) => !c.dropped).map((c) => c.entry),
            ],
          });
          return { ok: true, approved: true };
        }
        // Someone edited the worktree while the gate waited: ask again.
      }

      return suspend({
        kind: "outcome-approval",
        message:
          "Human: review the diff (wx open <work item>), then approve (or reject with why).",
        digest,
        files,
        sensitive,
        lowNotes: state.lowNotes,
        catalog,
      });
    },
  );

  const build = createWorkflow({
    id: "build",
    inputSchema: Build,
    outputSchema: Build,
    stateSchema: LaneState,
  })
    .then(implement)
    .then(test)
    .then(review)
    .then(outcome)
    .commit();

  const prepare = laneStep(
    "prepare",
    Build,
    Build,
    async ({ inputData, state, setState }) => {
      const digest = await ops.fingerprint(state.worktree);

      if (digest !== state.approvedDigest || digest !== state.testedDigest)
        throw new Error("Worktree differs from the approved, tested change");

      // The title only: GitHub appends "(#PR)" on squash, and the PR body already links the issue.
      const sha = await ops.commitAndPush(state.worktree, state.issue!.title);
      await setState({ ...state, pushedSha: sha });
      return inputData;
    },
  );

  const uat = laneStep(
    "uat",
    Build,
    Delivery,
    async ({ state, setState, resumeData, suspendData, suspend }) => {
      const level = levelOf(state);

      // `off`: no UAT at all; the draft PR says the change is not acceptance-tested.
      if (level === "off") {
        await ops.record(state.worktree, "UAT skipped", ACCEPTANCE_NOTES.off);
        return { uatPassed: true };
      }

      const twice = suspendData?.kind === "check-failed";
      const atCheck = suspendData?.kind === "check-approval";

      // The same check failed twice: the human chose to fix the code, which goes back through the lane with the note.
      if (twice && resumeData?.fix === "code") {
        const note = resumeData.note?.trim();
        await ops.record(state.worktree, "You chose to fix the code", note);

        await setState({
          ...state,
          ...(note && {
            decisions: [...(state.decisions ?? []), note],
            answers: [...(state.answers ?? []), note],
            feedback: [state.feedback, note].filter(Boolean).join("\n\n"),
          }),
        });
        return { uatPassed: false };
      }

      // Or to fix the check: the tester revises it (or the developer edits it), and the revision is approved again.
      // A merged regression check is not revised here (the board offers Fix the code only): the wait stays as it was.
      if (twice && resumeData?.fix === "check" && !suspendData.own) return suspend(suspendData);

      const revise = (twice && resumeData?.fix === "check") || (atCheck && !!resumeData?.reject);

      if (revise || (atCheck && resumeData?.checkFiles)) {
        const note =
          resumeData!.note?.trim() ||
          resumeData!.reject ||
          "It failed twice in a row on the built change: make sure it tests the acceptance criteria as written.";

        if (revise) await ops.record(state.worktree, "You sent the check back to the tester", note);

        state = {
          ...state,
          check: resumeData!.checkFiles
            ? await editCheck(state, resumeData!.checkFiles)
            : await testCheck(state, note),
        };
        await setState(state);

        return suspend({
          kind: "check-approval",
          message:
            "The revised check waits for your approval. Approving runs UAT again on the same change; or send it back to the tester, or edit it.",
        });
      }

      if (atCheck && resumeData?.approve) {
        await ops.record(state.worktree, "You approved the revised check", checkSummary(state.check!));
        state = { ...state, check: { ...state.check!, approved: true }, failedChecks: [] };
        await setState(state);
      }

      // Retrying a failed acceptance run is where a fixed adapter arrives, so --baseline has to land here too.
      if (resumeData?.baseline)
        state = await moveBaseline(state, resumeData.baseline);

      if ((await ops.pushedHead(state.worktree)) !== state.pushedSha)
        throw new Error("Task branch moved since it was pushed");

      // The merged checks the change could break, from the pinned base branch: at every level but `off`.
      const merged = await ops.mergedChecks(state.baseline);
      delete merged[state.workItem];

      const regression = selectRegression(
        Object.fromEntries(Object.entries(merged).map(([name, files]) => [name, coversOf(files.covers)])),
        (await ops.inspect(state.worktree)).files,
        config.acceptance.runAllWhen,
      );

      const withCheck = level === "full" && !!state.check?.approved;

      const { run, report } = await ops.runUat(
        state.workItem,
        state.baseline,
        withCheck ? state.check!.hash : undefined,
        Object.fromEntries(Object.keys(regression).map((name) => [name, merged[name]])),
      );

      if (report.commit !== state.pushedSha)
        throw new Error(
          `UAT tested ${report.commit}, expected ${state.pushedSha}`,
        );

      if (report.pass) requireReported(report, [...(withCheck ? [state.workItem] : []), ...Object.keys(regression)]);

      await ops.record(
        state.worktree,
        `UAT ${report.pass ? "passed" : "failed"} (run ${run})`,
        [regressionNote(regression), !report.pass && report.detail].filter(Boolean).join("\n\n"),
      );

      const failed = report.pass
        ? []
        : Object.entries(report.checks ?? {}).flatMap(([name, r]) => (r === "pass" ? [] : [name]));

      const again = failed.filter((name) => state.failedChecks?.includes(name));

      await setState({
        ...state,
        uatRun: run,
        uatReport: report,
        regression,
        failedChecks: failed,
        feedback: report.pass ? "" : report.detail,
      });

      // Two failures in a row of the same check: the code or the check is wrong, and the human says which. A merged
      // regression check was approved with its own item: here only the code is fixed; the check, by hand on the base branch.
      if (again.length) {
        const own = again.includes(state.workItem);

        return suspend({
          kind: "check-failed",
          message: own
            ? `The check ${again.join(", ")} failed twice in a row. Fix the code: back to the coder with your note. Fix the check: back to the tester, and you approve the revised check before UAT runs again.`
            : `The regression check ${again.join(", ")} failed twice in a row. Fix the code: back to the coder with your note. If the merged check itself is wrong, fix or delete it under ${CHECKS_PATH}/ on the base branch by hand: a work item can't change it.`,
          checks: again,
          own,
          detail: report.detail,
        });
      }

      return { uatPassed: report.pass };
    },
  );

  const delivery = createWorkflow({
    id: "delivery",
    inputSchema: Delivery,
    outputSchema: Delivery,
    stateSchema: LaneState,
  })
    .then(provision)
    .then(plan)
    .dountil(build, async ({ inputData }) => inputData.approved)
    .then(prepare)
    .then(uat)
    .commit();

  const draftPr = laneStep(
    "draft-pr",
    Delivery,
    z.object({ prUrl: z.string() }),
    async ({ state, setState }) => {
      if (
        (await ops.pushedHead(state.worktree)) !==
        (state.adrCommit || state.checkCommit || state.pushedSha)
      )
        throw new Error("Task branch moved since UAT");

      // The item's approved check joins the regression suite in a commit of its own, before the ADRs: the change the
      // human approved and UAT tested stays the coder's alone.
      if (levelOf(state) === "full" && state.check?.approved && !state.checkCommit && !state.adrCommit && !state.prUrl) {
        state = {
          ...state,
          checkCommit: await ops.commitCheck(state.worktree, state.workItem, state.check.hash, state.check.covers ?? []),
        };
        await setState(state);
        await ops.record(state.worktree, "Added the item's check to the regression suite", state.checkCommit);
      }

      // Approved ADRs go on last, in a commit of their own: what was tested and approved stays the coder's change.
      // ponytail: a crash between the push and this save leaves the branch "moved"; adopt a head whose only change is
      // ADRs if that ever happens.
      const adrs = state.adrs ?? [];
      const primitives = validChanges(state.primitives);
      const terms = validChanges(state.terms, TermChange);
      const stale = (state.primitives?.length ?? 0) - primitives.length;

      if (
        (adrs.length || primitives.length || terms.length) &&
        !state.adrCommit &&
        !state.prUrl
      ) {
        const committed = await ops.commitAdrs(
          state.worktree,
          adrs,
          primitives,
          terms,
          state.issue?.number ?? state.workItem,
        );

        const { head } = committed;

        const skipped = [
          ...committed.skipped,
          ...(stale ? [`${stale} in an older catalog shape`] : []),
        ];

        state = { ...state, adrCommit: head };
        await setState(state);

        if (skipped.length)
          await ops.record(
            state.worktree,
            `Skipped ${skipped.length} catalog or glossary change${skipped.length > 1 ? "s" : ""}`,
            skipped.join("\n"),
          );

        const applied =
          primitives.length + terms.length - committed.skipped.length;

        if (adrs.length || applied)
          await ops.record(
            state.worktree,
            `Committed ${[
              adrs.length &&
                `${adrs.length} approved ADR${adrs.length > 1 ? "s" : ""}`,
              applied &&
                `${applied} catalog or glossary change${applied > 1 ? "s" : ""}`,
            ]
              .filter(Boolean)
              .join(" and ")}`,
            state.adrCommit,
          );
      }

      const facts = {
        lowNotes: state.lowNotes,
        written: state.prSections,
        sensitive: state.sensitive,
        reliedOn: state.reliedOn,
        adrs: state.adrs,
        friction: await ops.frictionOf(state.worktree).catch(() => null),
      };

      const body = prBody((await ops.knowledge(state.baseline)).prTemplate, {
        ...facts,
        issue: state.issue!,
        plan: state.plan!,
        report: state.uatReport,
        uatRun: state.uatRun,
        level: levelOf(state),
      });

      const prUrl =
        state.prUrl ||
        (await ops.openDraftPr(state.worktree, state.issue!.title, body));

      if (state.base !== config.base)
        await ops.recordMemberPr(state.base, state.issue!.number, { ...facts, url: prUrl, summary: state.plan!.summary });

      await setState({ ...state, prUrl });

      await ops.record(state.worktree, "Draft PR opened", prUrl);

      await ops.commentOnIssue(state.issue!.number, `Draft PR: ${prUrl}`);
      return { prUrl };
    },
  );

  return createWorkflow({
    id: "fast-lane",
    description:
      "Fast lane: GitHub issue → approved plan → tested, reviewed, approved change → UAT → draft PR",
    inputSchema: Input,
    outputSchema: z.object({ prUrl: z.string() }),
    stateSchema: LaneState,
  })
    .then(intake)
    .dountil(delivery, async ({ inputData }) => inputData.uatPassed)
    .then(draftPr)
    .commit();
}
