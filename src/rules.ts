// Pure rules of the fast lane: naming, path policy, prompts, review parsing, UAT verdicts and the PR body.
// Everything here is side-effect free so it can be tested without git, Pi or GitHub.
import { createHash } from "node:crypto";
import { matchesGlob } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

export type Issue = {
  number: string;
  title: string;
  body: string;
  url: string;
  author: string;
  comments: string[];
};
export type Plan = { summary: string; tests: string };
export type Finding = {
  /** `conflict`: the plan contradicts itself or the last round's fix; never sent to the coder, the human decides. */
  severity: "critical" | "high" | "medium" | "low" | "conflict";
  file: string;
  line: number;
  description: string;
};
export type UatReport = {
  ref: string;
  commit: string;
  pass: boolean;
  detail: string;
  /** Each `$CHECKS/<name>/run` the adapter ran: exit 0 `pass`, 1 `fail`, anything else `error` (it could not run). */
  checks?: Record<string, CheckResult>;
};
export type CheckResult = "pass" | "fail" | "error";

export const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** Branch and worktree name for an issue: `<number>-<title slug>`, at most about 30 characters. */
/** Words that carry no meaning in a short name. */
const FILLER = new Set(
  "a an the and or of to in on at by for from with into is are be can when".split(
    " ",
  ),
);

/**
 * A short name for the branch, worktree and tmux window: the issue number and the first meaningful words of its
 * title, cut at a word, at most about 30 characters. A stack member's "2/6 " prefix and "(#1423)" suffix are dropped.
 * e.g. "2/6 Read offers from an uploaded document in the background (#1423)" → "1425-read-offers-uploaded".
 */
export function workItemName(issue: { number: string; title: string }): string {
  const words = issue.title
    .replace(/^\s*\d+\/\d+\s+/, "")
    .replace(/\s*\(#\d+\)\s*$/, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !FILLER.has(word));

  // A local item's id is already a slug made from its title.
  if (!/^\d+$/.test(issue.number)) return issue.number;

  let name = issue.number;

  for (const word of words) {
    if (name.length + 1 + word.length > 30) break;

    name += `-${word}`;
  }

  // A first word too long to fit is cut rather than left out.
  if (name === issue.number && words.length) {
    name = `${name}-${words[0]}`.slice(0, 30);
  }

  return name;
}

/** The plan's numbered steps ("1. ...", each with the lines under it). Fewer than two: the plan is one step. */
export function planSteps(summary: string): string[] {
  const parts = summary
    .split(/\n(?=\d+\.\s)/)
    .filter((part) => /^\d+\.\s/.test(part));

  return parts.length > 1 ? parts.map((part) => part.trim()) : [];
}

/** A read-only Pi call that splits a plan or spec that has no numbered steps into coder-sized steps. */
export function breakdownPrompt(plan: Plan): string {
  return [
    "Split this approved plan into the steps a coder will do, one coder call each. Read-only: read the code it touches first.",
    "Each step: one coherent piece (about one or two files and their tests), in dependency order, naming the files and what changes in them, with the details from the plan it needs. Usually 2 to 8 steps. Cover the whole plan and its tests; add nothing it does not ask for.",
    `## Plan\n${plan.summary}\n\n## Tests to add or change\n${plan.tests}`,
    'End your reply with exactly one ```json block: {"steps":["...","..."]}',
  ].join("\n\n");
}

/**
 * The planner writes the plan itself from the issue and the code (read-only), so a complete issue needs no chat
 * with the driver. `revise` carries its previous draft and what the human said about it. With `check`, it checks
 * that plan instead (the developer's own or its draft) and never rewrites it: the human answers what it finds.
 */
export function planPrompt(
  issue: Issue,
  revise?: { draft?: Plan; notes: string; findings?: string; check?: Plan },
  scope?: string,
  knowledge: {
    adrs: string;
    answers: string[];
    template: string;
    docs?: string;
    /** paths.protected: a work item may never change these. */
    protectedPaths?: string[];
    /** pullRequests.maxChangedLines: the planner estimates the PR against it, and slices work over it. */
    maxChangedLines?: number;
  } = {
    adrs: "",
    answers: [],
    template: "",
  },
): string {
  const check = revise?.check;

  return [
    check
      ? `Check the implementation plan for work item ${issue.number}: ${issue.title}. Never rewrite it or add to it: the human answers every problem you find.`
      : `Write the implementation plan for work item ${issue.number}: ${issue.title}`,
    `Read-only. First read the project's agent and contributor docs where present (AGENTS.md, CLAUDE.md, CONTRIBUTING.md, docs/) and any glossary below, any stack design in .agents/artefacts/stack/, and the code the issue touches; trace the real flow.${check ? "" : " Then plan the narrowest change that meets the issue."}`,
    `## Issue\n${issue.body}`,
    knowledge.adrs &&
      `${knowledge.adrs}\n\nName the ADRs this plan relies on in reliedOn, by number.`,
    knowledge.docs,
    scope &&
      `## This PR is only part of the issue\nThe issue was split into several PRs. Plan only this part; the other parts are separate PRs, so leave them out (name them under \`Not changed:\`).\n${scope}`,
    revise?.draft &&
      `## Your previous draft\n${revise.draft.summary}\n\nTests:\n${revise.draft.tests}`,
    check && `## The plan to check\n${check.summary}\n\nTests:\n${check.tests}`,
    revise?.notes &&
      `## What the human said (it overrides ${check ? "the plan" : "your draft and your defaults"})\n${revise.notes}`,
    revise?.findings &&
      `## What the plan reviewers found\nRevise the draft to close these gaps: add the missing steps, tests and edge cases, split oversized steps, fix wrong claims and order. Apply each finding that fits the issue; skip one that would grow scope or contradict the human, and say which and why in questions. Never split the PR yourself: a proposed PR split is the human's call.\n${revise.findings}`,
    check
      ? [
          "## What to check",
          "- Every claim the plan makes about the code, against the source (/skill:goldfish-codebase-details).",
          "- Each decision it leaves to the coder (/skill:goldfish-implementation-readiness), and each edge case it leaves uncovered.",
          "- blocking: what would make the coder guess or fail: a wrong claim about the code, a decision left open that changes the result, an edge case the acceptance criteria need that no step covers, no tests for the change. Each as a question to the developer, with the evidence (file:line, or the plan or issue quoted). An empty list when the plan is ready.",
          "- minor: worth knowing but not worth stopping for, one line each.",
          estimateText(knowledge.maxChangedLines, scope),
          "Respect the issue's Out of scope: work beyond it is not a gap. Never answer your own questions.",
        ]
          .filter(Boolean)
          .join("\n")
      : [
      "## What to write",
      "- summary: one short line on scope, then numbered steps (`1. `, `2. `, …) in dependency order, one coherent piece each, naming the files and exactly what changes there. Finish with a `Not changed:` line for related things you deliberately leave alone.",
      "- tests: the tests to add or change, by spec file, following the project's testing rules, or the existing tests where it states none. Only tests the coder can write; checking the running app in a browser is UAT's job, not a test.",
      "- questions: only decisions the issue leaves open that would change the plan. For each, say the default you planned and why. An empty list when there are none.",
      estimateText(knowledge.maxChangedLines, scope),
      "Respect the issue's Out of scope. Never grow scope; put extras in `Not changed:`.",
      knowledge.protectedPaths?.length &&
        `- Never plan a step that edits ${knowledge.protectedPaths.map((p) => `\`${p}\``).join(", ")}: a work item can't change them. A catalog add, update or retire goes in newPrimitives, a glossary one in newTerms, an ADR in adrs.`,
      "- The coder edits files in this worktree and can run commands in its sandbox, tests included; the factory's gates run the tests again afterwards. It can read git history but not commit, it can't see UAT runs or their logs, and UAT journeys are human-owned and outside the worktree. Never plan a step that asks it to investigate a run or change a journey. After a UAT failure, read the failed journey (it is in the failure) against the code. If the journey no longer matches what the issue asks for (say it skips a field the issue makes required), plan no code for it; put it in questions with the exact journey change the human must make.",
    ]
      .filter(Boolean)
      .join("\n"),
    knowledge.answers.length &&
      [
        "## Record the human's decisions as ADRs",
        "These answers are the human's. For each one that settles a lasting question about the project (not a one-off correction to this plan), draft one ADR in adrs, following the template below exactly. Status: accepted. Keep `NNNN` and `YYYY-MM-DD` as written: Flowline fills them in when it commits the ADR. Write the Context after the Decision, from the answer and the code; a Decision is often a no that names what already covers the need. Record only what the human decided, never a choice of your own. Most answers need no ADR; then adrs is [].",
        knowledge.answers.map((a) => `- ${a}`).join("\n"),
        `Template:\n${knowledge.template}`,
      ].join("\n\n"),
    `End your reply with exactly one \`\`\`json block: {${check ? '"blocking":["..."],"minor":["..."]' : '"summary":"...","tests":"...","questions":["..."]'},"reliedOn":["0001"],"adrs":["# NNNN: ..."]${knowledge.maxChangedLines ? `,"estimate":120${scope ? "" : ',"slices":[{"title":"...","acceptance":["..."]}]'}` : ""}} (reliedOn and adrs empty when there are none).`,
    FRICTION_ASK,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The plan's size estimate, and its slices over the limit (none for one part of a split). */
const estimateText = (limit?: number, scope?: string) =>
  limit &&
  `- estimate: the PR's changed lines (added + removed, without lockfiles, snapshots and generated files), your judgment from the plan and the code it touches.${scope ? "" : ` When it is over ${limit}, also give slices: the work as vertical slices in order, each one PR of at most ${limit} lines that works on its own, with a short title and its share of the issue's acceptance criteria, copied as written (together they cover every criterion). Otherwise slices is [].`}`;

const EDIT_VERB = /^(?:edit|change|update|modify|delete|remove|add|create|write)$/i;

/**
 * Why a plan must be refused: its first step that edits a protected path, or null. Only numbered step lines count
 * (so `Not changed:` is free), and on them only a path that leads the step or follows an edit verb, so a step that
 * reads or cites a protected file passes.
 */
export function protectedEdit(
  summary: string,
  patterns: string[],
): string | null {
  for (const line of summary.split("\n")) {
    const words = line.match(/^\s*\d+\.\s+(.*)/)?.[1].split(/\s+/) ?? [];

    const paths = words
      .map((w) => w.replace(/^[`'"*(]+|[`'"*),.:;]+$/g, ""))
      .filter((w, i, all) => i === 0 || EDIT_VERB.test(all[i - 1]));

    const hit = paths.find((p) => patterns.some((g) => matchesGlob(p, g)));

    if (hit)
      return `The plan edits ${hit}, which a work item can't change (paths.protected). Drop that step; propose catalog, ADR or glossary changes as entries (newPrimitives, adrs, newTerms), or note them for the developer.`;
  }

  return null;
}

/** The plan from the planner's last ```json block, or null when it has none or it is unusable. */
export function parsePlan(text: string): (PlanExtras & { plan: Plan }) | null {
  const o = lastJson(text);

  if (typeof o?.summary !== "string" || !o.summary.trim()) return null;

  if (typeof o.tests !== "string" || !o.tests.trim()) return null;

  return {
    plan: { summary: o.summary.trim(), tests: o.tests.trim() },
    ...planExtras(o),
  };
}

/** The planner's check of a plan from its last ```json block: its questions, as blocking or minor. Null when unreadable. */
export function parseCheck(
  text: string,
): (PlanExtras & { blocking: string[]; minor: string[] }) | null {
  const o = lastJson(text);

  if (!o || typeof o !== "object") return null;

  return { blocking: strings(o.blocking), minor: strings(o.minor), ...planExtras(o) };
}

function lastJson(text: string) {
  const block = [...text.matchAll(/```json\s*([\s\S]*?)```/g)].at(-1)?.[1];

  try {
    return JSON.parse(block ?? "");
  } catch {
    return null;
  }
}

const strings = (list: unknown) =>
  Array.isArray(list)
    ? list.filter((q): q is string => typeof q === "string" && !!q.trim())
    : [];

export type PlanExtras = {
  questions: string[];
  reliedOn: string[];
  adrs: string[];
  usesPrimitives: string[];
  newPrimitives: CatalogChange[];
  newTerms: TermChange[];
  /** The planner's estimate of the PR's changed lines, when it gave one. */
  estimate?: number;
  /** Over the limit: the work as stack members in order, each with its share of the criteria. */
  slices: StackMember[];
};

const planExtras = (o: any): PlanExtras => ({
  questions: strings(o.questions),
  reliedOn: strings(o.reliedOn),
  adrs: strings(o.adrs)
    .map((a) => a.trim())
    .filter((a) => ADR_DRAFT.test(a)),
  usesPrimitives: strings(o.usesPrimitives),
  newPrimitives: validChanges(o.newPrimitives),
  newTerms: validChanges(o.newTerms, TermChange),
  ...(Number.isInteger(o.estimate) && o.estimate > 0 && { estimate: o.estimate }),
  slices: validSlices(o.slices),
});

/**
 * The plan steps the coder's whole-plan call says are not yet in the code, from its last "Unfinished steps:" line
 * (1-based, within the plan). None, or no such line: [].
 */
export function parseUnfinished(reply: string, total: number): number[] {
  const line =
    [...reply.matchAll(/^\W*Unfinished steps:(.*)$/gim)].at(-1)?.[1] ?? "";

  const numbers = [...line.matchAll(/\d+/g)].map(Number);
  return [...new Set(numbers)]
    .filter((n) => n >= 1 && n <= total)
    .sort((a, b) => a - b);
}

/** The steps from the planner's last ```json block, or null when it has none or it is malformed. */
export function parseSteps(text: string): string[] | null {
  const block = [...text.matchAll(/```json\s*([\s\S]*?)```/g)].at(-1)?.[1];

  try {
    const { steps } = JSON.parse(block ?? "");
    return Array.isArray(steps) &&
      steps.length &&
      steps.every((s) => typeof s === "string" && s.trim())
      ? steps.map((s, i) => `${i + 1}. ${s.trim().replace(/^\d+\.\s*/, "")}`)
      : null;
  } catch {
    return null;
  }
}

/**
 * The coder does one bounded piece per call and stops (it did so under Swamp too, whose controller re-prompted it
 * step by step). So a first round gives it one plan step per call, then a whole-plan call that finishes what's left.
 */
export function coderPrompt(
  issue: Issue,
  plan: Plan,
  feedback: string,
  decisions: string[] = [],
  step?: { index: number; total: number; text: string },
  knowledge = "",
  prTemplate = "",
): string {
  const prSections = coderSections(prTemplate).map((p) => p.text.trim());

  return [
    `Implement the approved plan for work item ${issue.number}: ${issue.title}`,
    `## Plan\n${plan.summary}\n\n## Tests to add or change\n${plan.tests}`,
    decisionsText(decisions),
    knowledge,
    feedback && `## Fix this first\n${feedback}`,
    `## Issue\n${issue.body}`,
    "Write no code comments: name things so the code explains itself, and name any deliberate shortcut and its limit in your reply instead. This overrides any skill that asks for comments.",
    step
      ? `## This call: step ${step.index + 1} of ${step.total} only\n${step.text}\n\nEarlier steps are already in the worktree; read them, don't redo them. Part of this step may be there too; finish what is missing. Leave later steps to later calls. Write this step's tests from the list above. You can run the tests in your sandbox; the factory runs them again after the last step. Stop when this step is done, or when you are blocked; then say which, and why.`
      : "## When you are done\nThe worktree may already hold part of this plan. Check every numbered plan step and every listed test against the files, and finish whatever is missing before you stop. You can run the tests in your sandbox; the factory runs them again afterwards. Stop only when the whole plan is in the code, or when you are blocked; then say which, and why. A step too big to finish here can wait: each step you name as unfinished gets its own call next.\n\nEnd your reply with one line naming the plan steps not fully in the code, such as `Unfinished steps: 3, 6`, or `Unfinished steps: none`.",
    !step &&
      prSections.length &&
      `## The pull request\nBefore that line, write these sections of the pull request for the whole change, each under its own \`## \` heading as below, in place of the guidance under it:\n\n${prSections.join("\n\n")}`,
    FRICTION_ASK,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Where a project keeps its decisions (docs/setup.md): `NNNN-short-title.md`, one per ADR. */
export const ADR_DIR = ".factory/docs/adrs";

export type AdrFile = { name: string; text: string };

/** An ADR's heading and Status line ("" when it has none); the title falls back to the file name. */
export const adrMeta = ({ name, text }: AdrFile) => ({
  title: /^#\s+(.+)$/m.exec(text)?.[1].trim() ?? name,
  status: /^\W*Status:\W*(.+)$/im.exec(text)?.[1].trim() ?? "",
});

/**
 * The base branch's ADRs as a prompt section: an accepted one in full, a superseded one only as a line pointing at its
 * successor. "" when there are none.
 */
export function adrSection(adrs: AdrFile[]): string {
  if (!adrs.length) return "";

  const entries = adrs.map((adr) => {
    const { status, title } = adrMeta(adr);

    return /^superseded/i.test(status)
      ? `- ${title}: ${status}.`
      : adr.text.trim();
  });

  return `## The project's decisions (ADRs in ${ADR_DIR} on the base branch)\nFollow the accepted ones; a superseded one is listed only to point at its successor.\n\n${entries.join("\n\n")}`;
}

/** The project's building blocks and its terms (docs/setup.md). */
export const PRIMITIVES_PATH = ".factory/docs/primitives.yaml";
/** Entries a plan retired, moved out of the catalog with when, by which item and why. */
export const RETIRED_PATH = ".factory/docs/retired/primitives.yaml";
/** The project's glossary, and the terms a plan retired from it. */
export const CONTEXT_PATH = ".factory/docs/context.yaml";
export const RETIRED_TERMS_PATH = ".factory/docs/retired/context.yaml";
/** The glossary's old Markdown form: no longer read, and `flowline check docs` asks to convert it. */
export const OLD_CONTEXT_PATH = ".factory/docs/context.md";

const text = z.string().trim().min(1);

const Id = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "id must be kebab-case, like http-client");

/** The catalog is read with YAML's failsafe schema (every scalar a string), so `version: 1` reads as "1". */
const Version = z.coerce
  .number()
  .pipe(z.literal(1, { error: "version must be 1" }));

export const Group = z.object({ id: Id, name: text });
export type Group = z.infer<typeof Group>;

/**
 * One catalog entry, in Kody's shape: `id` is its stable kebab-case key (plans and dedupe use it; it never changes),
 * `group` a groups id, `name` a label, `code` its ownership roots (directories preferred), `docs` the docs explaining
 * it, `adrs` the ADR files that shape it ([] when none). `not` is Flowline's own: when not to use it.
 */
export const Primitive = z.object({
  id: Id,
  group: Id,
  name: text,
  summary: text,
  code: z.array(text).min(1),
  docs: z.array(text).default([]),
  adrs: z.array(text),
  not: text.optional(),
});
export type Primitive = z.infer<typeof Primitive>;

export type Catalog = { groups: Group[]; primitives: Primitive[] };

export const RetiredPrimitive = Primitive.extend({
  retired: text,
  item: text,
  reason: text,
});
export type RetiredPrimitive = z.infer<typeof RetiredPrimitive>;

/** A plan retiring an entry: its id and why. On delivery the entry moves to RETIRED_PATH. */
export const Retire = z.object({
  id: Id,
  retire: z.object({ reason: text }),
});

/**
 * A plan's catalog proposal: a retire, or a whole entry. Flowline sets `update` when the entry's id is already in the
 * base branch's catalog (the entry replaces that one's fields); otherwise it is an add. A planner's own `update` is
 * ignored. An add in a group the catalog lacks carries `groupName`, and the group is added with it.
 */
export const CatalogChange = z.union([
  Retire,
  Primitive.extend({
    groupName: text.optional(),
    update: z.boolean().optional(),
  }),
]);
export type CatalogChange = z.infer<typeof CatalogChange>;

/**
 * One glossary term: `id` its stable kebab-case key (never changes, stays taken once retired), `term` the word as
 * written, `meaning` what it means here, `not` what it is not or is confused with, `adrs` the ADR files behind it
 * ([] when none, which is most terms).
 */
export const Term = z.object({
  id: Id,
  term: text,
  meaning: text,
  not: text.optional(),
  adrs: z.array(text),
});
export type Term = z.infer<typeof Term>;

export const RetiredTerm = Term.extend({ retired: text, item: text, reason: text });
export type RetiredTerm = z.infer<typeof RetiredTerm>;

/** A plan's glossary proposal, shaped like a catalog one: a retire, or a whole term (`update` set by Flowline). */
export const TermChange = z.union([
  Retire,
  Term.extend({ update: z.boolean().optional() }),
]);
export type TermChange = z.infer<typeof TermChange>;

/** The valid changes in `list` (catalog ones unless `schema` says); anything else (an older shape kept in run state) is dropped. */
export function validChanges(list: unknown): CatalogChange[];
export function validChanges<T>(list: unknown, schema: z.ZodType<T>): T[];

export function validChanges(list: unknown, schema: z.ZodType = CatalogChange) {
  return (Array.isArray(list) ? list : []).flatMap((c) => {
    const parsed = schema.safeParse(c);
    return parsed.success ? [parsed.data] : [];
  });
}

/** Each proposal marked as an update (its id is in `listed`) or an add; a retire stays as it is. */
export const markUpdates = <C extends { id: string }>(
  proposed: C[],
  listed: { id: string }[],
): C[] =>
  proposed.map((change) => {
    if ("retire" in change) return change;

    const { update: _, ...entry } = change as C & { update?: boolean };
    return (
      listed.some((p) => p.id === entry.id) ? { ...entry, update: true } : entry
    ) as C;
  });

/** A catalog proposal for people: "update `auth`: …", "add `toast`: …" or "retire `cron`: why". */
export const catalogLine = (p: CatalogChange) =>
  "retire" in p
    ? `retire \`${p.id}\`: ${p.retire.reason}`
    : `${p.update ? "update" : "add"} \`${p.id}\`: ${p.name} (${p.groupName ? `new group ${p.groupName}` : p.group}) · ${p.code.join(", ")}: ${p.summary}${p.not ? ` Not for: ${p.not}` : ""}`;

/** A glossary proposal for people: "add `basket`: Basket: …" or "retire `cart`: why". */
export const termLine = (t: TermChange) =>
  "retire" in t
    ? `retire \`${t.id}\`: ${t.retire.reason}`
    : `${t.update ? "update" : "add"} \`${t.id}\`: ${t.term}: ${t.meaning}${t.not ? ` Not: ${t.not}` : ""}`;

/** An ADR draft keeps the template's `# NNNN: Title` heading, so Flowline can number it. */
export const ADR_DRAFT = /^# NNNN: \S/;

const issues = (error: z.ZodError) =>
  error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");

const twice = (ids: string[]) => ids.find((id, i) => ids.indexOf(id) !== i);

/** The catalog's groups and entries, or what is wrong with it. An empty file is an empty catalog. */
export function parsePrimitives(yaml: string): Catalog | { error: string } {
  try {
    const parsed = z
      .object({
        version: Version,
        groups: z.array(Group),
        primitives: z.array(Primitive),
      })
      .safeParse(
        parseYaml(yaml, { schema: "failsafe" }) ?? {
          version: "1",
          groups: [],
          primitives: [],
        },
      );

    if (!parsed.success) return { error: issues(parsed.error) };

    const { groups, primitives } = parsed.data;
    const group = twice(groups.map((g) => g.id));
    const id = twice(primitives.map((p) => p.id));
    const stray = primitives.find((p) => !groups.some((g) => g.id === p.group));

    if (group) return { error: `group ${group} is listed twice` };

    if (id) return { error: `id ${id} is listed twice` };

    if (stray)
      return { error: `${stray.id}: group ${stray.group} is not in groups` };

    return { groups, primitives };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** The entries of a catalog that parses, else none. */
export const catalogEntries = (yaml: string): Primitive[] => {
  const catalog = parsePrimitives(yaml);
  return "error" in catalog ? [] : catalog.primitives;
};

/** A `version: 1` file's `key` list, or what is wrong with it. An empty file has none. */
function parseList<T>(
  yaml: string,
  key: string,
  entry: z.ZodType<T>,
): T[] | { error: string } {
  try {
    const parsed = z
      .object({ version: Version, [key]: z.array(entry) })
      .safeParse(
        parseYaml(yaml, { schema: "failsafe" }) ?? { version: "1", [key]: [] },
      );

    return parsed.success
      ? (parsed.data[key] as T[])
      : { error: issues(parsed.error) };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** The retired entries, or what is wrong with the file. An empty file has none. */
export const parseRetired = (yaml: string) =>
  parseList(yaml, "primitives", RetiredPrimitive);

/** The glossary's terms, or what is wrong with it. An empty file is an empty glossary. */
export function parseTerms(yaml: string): Term[] | { error: string } {
  const terms = parseList(yaml, "terms", Term);

  if (!Array.isArray(terms)) return terms;

  const id = twice(terms.map((t) => t.id));
  return id ? { error: `id ${id} is listed twice` } : terms;
}

/** The terms of a glossary that parses, else none. */
export const termEntries = (yaml: string): Term[] => {
  const terms = parseTerms(yaml);
  return Array.isArray(terms) ? terms : [];
};

/** The retired terms, or what is wrong with the file. An empty file has none. */
export const parseRetiredTerms = (yaml: string) =>
  parseList(yaml, "terms", RetiredTerm);

/** What each role is told to do with the catalog. */
export const PRIMITIVES_USE = {
  plan: 'Name the primitives this plan uses in the json block\'s usesPrimitives, by id. Propose catalog changes in newPrimitives; most plans change none: then newPrimitives is []. Change the catalog only to add, retire or materially reshape a primitive, never to reword a summary. Add: when the plan adds a reusable module the rest of the project should use too (or the issue, the human\'s answers or an ADR you draft say it is meant for reuse), a whole entry {"id","group","name","summary","code":[roots, directories preferred],"docs":[],"adrs":[ADR file paths, [] when none],"not"?} with a new kebab-case id that neither the catalog nor the retired list uses; a group the catalog lacks also takes "groupName". The human confirms it with the outcome if its code is in the change. Update: when the change makes a listed entry wrong (its code moves, its summary or not is no longer true), the corrected whole entry under the same id. Retire: when the change deletes a primitive\'s code or makes it obsolete, {"id","retire":{"reason"}}; never an update for code the change deletes. Before adding, check the retired list: if one had the same purpose, say in the plan why it is back.',
  code: "Reuse a listed primitive rather than writing a new one.",
  review:
    "New code that duplicates a listed primitive is a finding naming the primitive to use instead; its severity is your call.",
};

/** What the planner is told to do with the glossary. */
export const TERMS_USE =
  'Propose glossary changes in newTerms, shaped like catalog changes; most plans change none: then newTerms is []. Add: a term the change introduces that the project will keep using, a whole entry {"id","term","meaning","not"?,"adrs":[ADR file paths, [] when none]} with a new kebab-case id that neither the glossary nor the retired list uses. Update: when the change makes a listed meaning wrong, the corrected whole entry under the same id. Retire: when the change removes the concept, {"id","retire":{"reason"}}. Never reword a meaning for style.';

/** The glossary one line per term; a glossary that does not parse as written. */
function glossaryText(yaml: string): string {
  const terms = parseTerms(yaml);

  if (!Array.isArray(terms)) return `\`\`\`yaml\n${yaml.trim()}\n\`\`\``;

  return terms
    .map((t) =>
      [
        `- \`${t.id}\` ${t.term}: ${t.meaning}`,
        t.not && `Not: ${t.not}`,
        t.adrs.length && `ADRs: ${t.adrs.join(", ")}.`,
      ]
        .filter(Boolean)
        .join(" "),
    )
    .join("\n");
}

/** One entry as a compact line: `id` name: summary, then its code, docs, ADRs and when not to use it. */
const entryLine = (p: Primitive) =>
  [
    `- \`${p.id}\` ${p.name}: ${p.summary}`,
    `Code: ${p.code.join(", ")}.`,
    p.docs.length && `Docs: ${p.docs.join(", ")}.`,
    p.adrs.length && `ADRs: ${p.adrs.join(", ")}.`,
    p.not && `Not for: ${p.not}`,
  ]
    .filter(Boolean)
    .join(" ");

/** The catalog by group, compact; a catalog that does not parse as written. */
function catalogText(yaml: string): string {
  const catalog = parsePrimitives(yaml);

  if ("error" in catalog) return `\`\`\`yaml\n${yaml.trim()}\n\`\`\``;

  return catalog.groups
    .map((g) => {
      const entries = catalog.primitives.filter((p) => p.group === g.id);
      return entries.length
        ? `### ${g.name} (group \`${g.id}\`)\n${entries.map(entryLine).join("\n")}`
        : "";
    })
    .filter(Boolean)
    .join("\n\n");
}

/**
 * The base branch's glossary and primitives catalog as prompt sections, `use` saying what to do with the catalog and
 * `termsUse` with the glossary (the planner's); "" for each that is missing.
 */
export function docsSection(
  { context = "", primitives = "" }: { context?: string; primitives?: string },
  use: string,
  termsUse = "",
): string {
  return [
    context.trim() &&
      `## The project's terms (${CONTEXT_PATH} on the base branch)\n${termsUse && `${termsUse}\n\n`}${glossaryText(context)}`,
    primitives.trim() &&
      `## The project's building blocks (${PRIMITIVES_PATH} on the base branch)\n${use}\n\n${catalogText(primitives)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The retired entries and terms as short lists for the planner (id, name, why); "" for each with none. */
export function retiredSection({
  retired = "",
  retiredTerms = "",
}: {
  retired?: string;
  retiredTerms?: string;
}): string {
  const list = <T extends { id: string; reason: string; retired: string; item: string }>(
    title: string,
    path: string,
    entries: T[] | { error: string },
    name: (e: T) => string,
  ) =>
    Array.isArray(entries) && entries.length
      ? `## ${title} (${path} on the base branch)\nIds stay taken. Read the file for an entry in full.\n${entries.map((e) => `- \`${e.id}\` ${name(e)}: ${e.reason} (${e.retired}, ${e.item})`).join("\n")}`
      : "";

  return [
    list("Retired building blocks", RETIRED_PATH, parseRetired(retired), (p) => p.name),
    list("Retired terms", RETIRED_TERMS_PATH, parseRetiredTerms(retiredTerms), (t) => t.term),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * `flowline check docs`: what no longer resolves in `.factory/docs/`. Each live catalog entry's code, docs and adrs
 * paths exist, and each live entry's and term's adrs are ADR files that are not superseded; ids are unique across live
 * and retired entries, and across live and retired terms (retired ones only parse: their code is gone on purpose);
 * every superseded-by link names an ADR; a leftover context.md is to be converted. [] when all is well.
 */
export function docsFindings(
  {
    primitives = "",
    retired = "",
    context = "",
    retiredTerms = "",
  }: { primitives?: string; retired?: string; context?: string; retiredTerms?: string },
  adrs: AdrFile[],
  exists: (path: string) => boolean,
): string[] {
  const numbers = new Set(
    adrs.map(({ name }) => Number(/^(\d+)-/.exec(name)?.[1] ?? NaN)),
  );

  const resolves = (n: string) => numbers.has(Number(n));
  const catalog = parsePrimitives(primitives);
  const gone = parseRetired(retired);
  const terms = parseTerms(context);
  const goneTerms = parseRetiredTerms(retiredTerms);

  const adrFinding = (path: string) => {
    if (!exists(path)) return `${path} does not exist`;

    const adr = adrs.find((a) => path === `${ADR_DIR}/${a.name}`);

    if (!adr) return `${path} is not an ADR in ${ADR_DIR}`;

    const { status } = adrMeta(adr);

    return /^superseded/i.test(status)
      ? `${path} is ${status}: link the current one`
      : null;
  };

  const adrFindings = (id: string, paths: string[]) =>
    paths.flatMap((path) => {
      const found = adrFinding(path);
      return found ? [`${id}: ${found}`] : [];
    });

  /** Retired ids also live, or retired twice; or the retired file's own error. */
  const taken = (
    path: string,
    live: { id: string }[],
    dead: { id: string }[] | { error: string },
  ) =>
    Array.isArray(dead)
      ? [
          ...new Set(
            dead
              .map((e) => e.id)
              .filter(
                (id, i, ids) =>
                  ids.indexOf(id) !== i || live.some((e) => e.id === id),
              ),
          ),
        ].map((id) => `${id} is both live and retired, or retired twice: ids stay unique`)
      : [`${path} is invalid: ${dead.error}`];

  return [
    ...("error" in catalog
      ? [`${PRIMITIVES_PATH} is invalid: ${catalog.error}`]
      : catalog.primitives.flatMap((p) => [
          ...[...p.code, ...p.docs]
            .filter((path) => !exists(path))
            .map((path) => `${p.id}: ${path} does not exist`),
          ...adrFindings(p.id, p.adrs),
        ])),
    ...taken(RETIRED_PATH, "error" in catalog ? [] : catalog.primitives, gone),
    ...(Array.isArray(terms)
      ? terms.flatMap((t) => adrFindings(t.id, t.adrs))
      : [`${CONTEXT_PATH} is invalid: ${terms.error}`]),
    ...taken(RETIRED_TERMS_PATH, Array.isArray(terms) ? terms : [], goneTerms),
    ...adrs.flatMap(({ name, text }) => {
      const to = /superseded by\W*(\d+)/i.exec(
        /^\W*Status:\W*(.+)$/im.exec(text)?.[1] ?? "",
      )?.[1];

      return to && !resolves(to)
        ? [`${name}: superseded by ${to}, which does not exist`]
        : [];
    }),
    ...(exists(OLD_CONTEXT_PATH)
      ? [`${OLD_CONTEXT_PATH} is no longer read: convert it to ${CONTEXT_PATH} (version: 1, terms with id, term, meaning, not?, adrs) and delete it`]
      : []),
  ];
}

/**
 * Approved ADR drafts as files numbered on from `taken` (the ADR file names already on the base branch), with the
 * template's NNNN and date filled in.
 */
export function numberAdrs(
  drafts: string[],
  taken: string[],
  date: string,
): { path: string; text: string }[] {
  let next =
    Math.max(0, ...taken.map((n) => Number(/^(\d+)-/.exec(n)?.[1] ?? 0))) + 1;

  return drafts.map((draft) => {
    const number = String(next++).padStart(4, "0");
    const text = `${draft.replace("NNNN", number).replace("YYYY-MM-DD", date).trim()}\n`;

    const slug = (/^#\s*\d+:\s*(.+)$/m.exec(text)?.[1] ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 50)
      .replace(/^-+|-+$/g, "");

    return { path: `${ADR_DIR}/${number}-${slug || "decision"}.md`, text };
  });
}

/** The human's decisions since the plan was approved, as a prompt section; empty when there are none. */
const decisionsText = (decisions: string[]) =>
  decisions.length
    ? `## The human's decisions since the plan was approved (they override the plan where they differ)\n${decisions.map((d, i) => `${i + 1}. ${d}`).join("\n")}`
    : "";

/** The fast lane's one cold reviewer. It must end with a JSON findings block the controller can parse. */
/** Most of a review's prompt can be the patch; past this, reviewers read the rest of the files themselves. */
const DIFF_MAX = 80_000;

/** The task's patch as a prompt section, cut at a file boundary when it is very long. */
export function diffSection(diff: string): string {
  if (!diff.trim()) return "";

  let shown = diff;

  if (diff.length > DIFF_MAX) {
    const cut = diff.lastIndexOf("\ndiff --git ", DIFF_MAX);
    shown = `${diff.slice(0, cut > 0 ? cut : DIFF_MAX)}\n[The patch continues; read the remaining changed files.]`;
  }

  return `## The change\n\`\`\`diff\n${shown}\n\`\`\``;
}

export function reviewPrompt(
  base: string,
  plan: Plan,
  decisions: string[] = [],
  skill?: string,
  knowledge = "",
  last?: { findings: string; reply: string },
): string {
  return [
    skill
      ? `Cold review of a change with /skill:${skill}: report only what that skill looks for.`
      : "Cold correctness and security review.",
    "Report actionable findings by severity. Read-only. Give file:line and a precise correction.",
    `The change against ${base} (committed and uncommitted) is the patch below; anything else on the branch is already reviewed. Read the files it touches for context.`,
    `The approved plan:\n${plan.summary}`,
    `The tests it lists:\n${plan.tests}`,
    decisionsText(decisions) &&
      `${decisionsText(decisions)}\nWhere a decision changes the plan, judge the change against the decision; following it is never a finding.`,
    knowledge,
    last &&
      `## The last round\nThe last review sent these back to the coder:\n${last.findings}\nThe coder replied:\n${last.reply.slice(-3000)}\nA finding that would undo a fix the last round asked for is not blocking.`,
    "Where the plan contradicts itself, or a finding would undo a fix the last round asked for, report it as one finding with severity \"conflict\" that names both asks; the human decides, so it is never critical or high.",
    !skill &&
      "Also check completeness: each plan step or listed test that the change does not implement is a high finding naming the step.",
    !skill &&
      "Also review with /skill:ponytail-review (correctness, safety, load, tests, speed, leanness), reporting in this prompt's format and severities rather than the skill's: each thing to cut or simplify is a low finding saying what replaces it, unless it hides a bug.",
    !skill &&
      "Also review comments with /skill:no-comments: each comment to delete is a low finding quoting it, and each symbol that needs a rename, extract or type instead of prose is a low finding naming the symbol and the fix. This includes `ponytail:` and `shortcut:` comments, whatever ponytail-review says.",
    "Judge the change against the plan. Critical and high are for defects in what the plan asks for: it breaks, loses or leaks data, or a step is missing. Anything the plan does not ask for (a new feature, limit, quota, hardening or work in another repository) is at most medium, as a follow-up.",
    "Black-box acceptance checks run after review, so a check only a running app can do is never a finding.",
    'End your reply with exactly one ```json block: {"findings":[{"severity":"critical|high|medium|low|conflict","file":"path","line":1,"description":"..."}]} (an empty array when there are none).',
    FRICTION_ASK,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Told to every reviewer: hand the findings in, with the reply's block kept as the fallback. */
export const submitFindingsPrompt = (command: string) =>
  [
    "Submit your findings before you finish, as well as writing them out. In bash:",
    `  <your findings as JSON> | ${command}`,
    'in the shape {"findings":[{"severity":"high","file":"path","line":1,"description":"..."}]}, an empty array when there are none.',
    "It exits non-zero and lists what is wrong when they do not match that shape: correct them and submit again.",
    "End your reply with the ```json block as well: it is the fallback for when submitting does not work.",
  ].join("\n");

/** When a reviewer forgets its findings block: a second call that turns its own reply into one. */
export function findingsFormatPrompt(reply: string): string {
  return [
    "A code reviewer wrote the findings below but left out the machine-readable block. Convert them exactly; add, drop or re-judge nothing. No findings means an empty array.",
    `## The review\n${reply.slice(-12000)}`,
    'Reply with exactly one ```json block: {"findings":[{"severity":"critical|high|medium|low|conflict","file":"path","line":1,"description":"..."}]}',
  ].join("\n\n");
}

/** The last ```json block in a reviewer's reply, or null when it has none or it is malformed. */
export function parseFindings(text: string): Finding[] | null {
  const block = [...text.matchAll(/```json\s*([\s\S]*?)```/g)].at(-1)?.[1];

  if (!block) return null;

  try {
    const { findings } = JSON.parse(block);

    if (!Array.isArray(findings)) return null;

    const severities = ["critical", "high", "medium", "low", "conflict"];
    return findings.every(
      (f) =>
        severities.includes(f?.severity) && typeof f.description === "string",
    )
      ? findings
      : null;
  } catch {
    return null;
  }
}

/** Only critical and high go back to the coder; medium and low are shown at "Your OK" for you to judge. */
export const blockingFindings = (findings: Finding[]) =>
  findings.filter((f) => f.severity === "critical" || f.severity === "high");
export const describeFindings = (findings: Finding[]) =>
  findings
    .map((f) => `- ${f.severity} ${f.file}:${f.line}: ${f.description}`)
    .join("\n");

const templateParts = (template: string) =>
  template.split(/^(?=## )/m).map((text) => ({
    text,
    heading: /^## +(.+?)\s*$/m.exec(text)?.[1] ?? "",
  }));

const FACT = /\{\{(\w+)\}\}/g;

export const coderSections = (template: string) =>
  templateParts(template).filter((p) => p.heading && !p.text.match(FACT));

export function parsePrSections(reply: string, headings: string[]): Record<string, string> {
  const found: Record<string, string> = {};
  let current: string | undefined;

  for (const line of reply.split("\n")) {
    const heading = /^#{1,2}\s+(.+?)\s*$/.exec(line)?.[1];

    if (heading !== undefined || /^\W*(Unfinished steps|Friction):/i.test(line)) {
      current = headings.find((h) => h.toLowerCase() === heading?.toLowerCase());

      if (current) found[current] = "";
    } else if (current) found[current] += `${line}\n`;
  }

  return Object.fromEntries(
    Object.entries(found)
      .map(([h, text]) => [h, text.trim()])
      .filter(([, text]) => text),
  );
}

const PR_PART_MAX = 6000;

const PR_MEMBERS_MAX = 20_000;

const clip = (text: string, max = PR_PART_MAX) =>
  text.length > max ? `${text.slice(0, max)}\n\n(cut to fit)` : text;

const own = (record: Record<string, string> | undefined, key: string) =>
  record && Object.hasOwn(record, key) ? record[key] : "";

const NONE = "None.";

const bullets = (lines: string[]) => lines.map((l) => `- ${l}`).join("\n") || NONE;

type PrFacts = {
  written?: Record<string, string>;
  sensitive?: string[];
  lowNotes?: string[];
  reliedOn?: string[];
  adrs?: string[];
  friction?: Friction | null;
};

export type MemberPr = PrFacts & {
  number?: string;
  title: string;
  byHand?: boolean;
  url?: string;
  summary?: string;
};

const itemFacts = (args: PrFacts) => ({
  sensitive: bullets(args.sensitive ?? []),
  lowNotes: args.lowNotes?.join("\n") || NONE,
  adrs: bullets(
    [
      args.reliedOn?.length && `Relied on: ${args.reliedOn.join(", ")}`,
      args.adrs?.length &&
        `Added: ${args.adrs.map((a) => /^#\s+NNNN:\s*(.+)$/m.exec(a)?.[1].trim() ?? a).join("; ")}`,
    ].filter((l): l is string => !!l),
  ),
  friction: bullets(
    args.friction
      ? [
          ...measuredLines(args.friction.measured),
          ...args.friction.reported.map((e) => `${e.role}, ${e.kind}: ${e.text}`),
        ]
      : [],
  ),
});

const coderText = (args: { written?: Record<string, string>; summary?: string }, heading: string) =>
  own(args.written, heading) || (heading.toLowerCase() === "summary" ? (args.summary ?? "") : "");

export function prBody(
  template: string,
  args: PrFacts & {
    issue: Issue;
    plan?: Plan;
    report?: UatReport;
    uatRun?: string;
    level?: AcceptanceLevel;
    stack?: { members: MemberPr[]; acceptance: string };
  },
): string {
  const { report, level, issue, stack } = args;
  const sections = coderSections(template).map((p) => p.heading!);
  const per = Math.floor(PR_MEMBERS_MAX / Math.max(sections.length, 1));
  const label = (m: MemberPr) => `#${m.number} ${m.title}`;

  const listed = (heading: string) =>
    clip(
      stack!.members
        .map((m, i) =>
          clip(
            [`### ${i + 1}. ${label(m)}${m.byHand ? " (by hand)" : ""}`, m.url, coderText(m, heading)]
              .filter(Boolean)
              .join("\n\n"),
            Math.max(Math.floor(per / stack!.members.length) - 16, 0),
          ),
        )
        .join("\n\n"),
      per,
    );

  const each = stack?.members.map((m) => [m, itemFacts(m)] as const);

  const combined = (key: keyof ReturnType<typeof itemFacts>) =>
    each!
      .filter(([, f]) => f[key] !== NONE)
      .map(([m, f]) => `**${label(m)}**\n\n${f[key]}`)
      .join("\n\n") || NONE;

  const facts: Record<string, string> = {
    issue: stack ? `Closes #${issue.number}` : `Refs ${issue.number}: ${issue.title}`,
    intent: formSection(issue.body, SECTIONS.outcome) || "Not given.",
    why: formSection(issue.body, SECTIONS.why) || "Not given.",
    acceptance:
      stack?.acceptance ??
      (level === "off" || !report
        ? "- Not acceptance-tested: acceptance is off for this item."
        : `- Acceptance: ${report.pass ? "pass" : "fail"} (run ${args.uatRun}, commit ${report.commit})${level === "full" ? `\n- ${ACCEPTANCE_NOTES.full}` : ""}\n${report.detail}`),
    ...(stack
      ? {
          sensitive: combined("sensitive"),
          lowNotes: combined("lowNotes"),
          adrs: combined("adrs"),
          friction: combined("friction"),
        }
      : itemFacts(args)),
  };

  const body = templateParts(template)
    .map(({ text, heading }) =>
      !heading || text.match(FACT)
        ? text.replace(FACT, (raw, fact: string) => (Object.hasOwn(facts, fact) ? clip(facts[fact]) : raw))
        : `## ${heading}\n\n${stack ? listed(heading) : clip(coderText({ written: args.written, summary: args.plan?.summary }, heading) || "Not written.")}\n\n`,
    )
    .join("")
    .trim();

  return stack && !sections.length ? `${body}\n\n## PRs\n\n${listed("PRs")}` : body;
}

/** What the PR size count leaves out unless `pullRequests.ignore` replaces it: lockfiles and snapshots. */
export const SIZE_IGNORED = [
  "**/*.lock",
  "**/pnpm-lock.yaml",
  "**/package-lock.json",
  "**/yarn.lock",
  "**/go.sum",
  "**/__snapshots__/**",
  "**/*.snap",
];

/** Past this many times `pullRequests.maxChangedLines`, a build stops and asks the human. */
export const SIZE_STOP = 1.2;

export type FileSize = { file: string; lines: number };

/** `git diff --numstat -z --no-renames`: each file's added + removed lines; a binary file (`-`) counts 0. */
export const numstatLines = (out: string): FileSize[] =>
  out
    .split("\0")
    .filter(Boolean)
    .map((record) => {
      const [added, removed, file] = record.split("\t");
      return { file, lines: (Number(added) || 0) + (Number(removed) || 0) };
    });

/** The change's size as the PR limit judges it: ignored globs and generated files left out, biggest file first. */
export function changeSize(files: FileSize[], ignore: string[], generated: string[]) {
  const counted = files
    .filter((f) => !generated.includes(f.file) && !ignore.some((g) => matchesGlob(f.file, g)))
    .sort((a, b) => b.lines - a.lines);

  return { lines: counted.reduce((n, f) => n + f.lines, 0), files: counted };
}

export const ACCEPTANCE_LEVELS = ["full", "build", "off"] as const;
export type AcceptanceLevel = (typeof ACCEPTANCE_LEVELS)[number];

/** Each level as the card, the history and the PR say it. */
export const ACCEPTANCE_NOTES: Record<AcceptanceLevel, string> = {
  full: "Acceptance level full: the project's acceptance adapter runs the change and the item's own check, written by the tester.",
  build: "Acceptance level build: the project's acceptance adapter builds and runs the change.",
  off: "Acceptance off: not acceptance-tested. The change is delivered once you approve it.",
};

/**
 * The acceptance level a run uses: the item's `Acceptance mode`, else its lane's default (`acceptance.fast` and
 * `acceptance.standard` in the config). A stack member's sub-issue already carries its own mode, else the stack's.
 */
export function acceptanceLevel(
  defaults: Record<Lane, AcceptanceLevel>,
  lane: Lane,
  body: string,
): AcceptanceLevel {
  const mode = firstLine(formSection(body, SECTIONS.acceptanceMode));
  // An invalid mode never gets this far: readiness refuses it.
  return ACCEPTANCE_LEVELS.find((l) => l === mode) ?? defaults[lane];
}

/** Where the tester writes the item's check in its checkout of the base branch; the factory stores it outside. */
export const CHECK_DIR = ".flowline-check";

/** The item's check as the run knows it; its files live outside every worktree, pinned by `hash` once approved. */
export const ItemCheck = z.object({
  hash: z.string(),
  /** The criteria as plain-language assertions, as the tester wrote them. */
  assertions: z.array(z.string()),
  /** User-visible facts the check relies on that don't exist yet: the coder's requirements, in words. */
  assumptions: z.array(z.string()),
  /** Paths or globs besides the item's changed files whose change should run it again once merged. */
  covers: z.array(z.string()).optional(),
  /** On the base branch it must fail; one that passes doesn't test the change, one that can't run is reported. */
  trial: z.enum(["fails", "passes", "cannot-run"]),
  detail: z.string(),
  approved: z.boolean().optional(),
});
export type ItemCheck = z.infer<typeof ItemCheck>;

export const TRIAL_NOTES: Record<ItemCheck["trial"], string> = {
  fails: "fails on the base branch, as it should before the change",
  passes: "already passes on the base branch — it does not test this change",
  "cannot-run": "could not run on the base branch",
};

/** A check's files (path → text) as one hash: what an approval pins. */
export const checkHash = (files: Record<string, string>) =>
  sha256(JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))));

/** The trial's outcome from the adapter's verdict on the base branch (or why it never gave one) for check `name`. */
export function trialOf(
  verdict: UatReport | Error,
  name: string,
): Pick<ItemCheck, "trial" | "detail"> {
  if (verdict instanceof Error) return { trial: "cannot-run", detail: verdict.message };

  requireReported(verdict, [name]);
  const result = verdict.checks![name];

  return { trial: result === "fail" ? "fails" : result === "pass" ? "passes" : "cannot-run", detail: verdict.detail };
}

export function requireReported(report: UatReport, names: string[]) {
  const missing = names.filter((name) => !report.checks?.[name]);

  if (missing.length)
    throw new Error(
      `The acceptance adapter did not report running ${missing.join(", ")}: its checks section must run each $CHECKS/*/run (flowline setup acceptance). ${report.detail}`,
    );
}

/** The tester's reply: its assertions and assumptions, from its last ```json block. */
export function parseTester(text: string): Pick<ItemCheck, "assertions" | "assumptions" | "covers"> {
  const o = lastJson(text);
  return { assertions: strings(o?.assertions), assumptions: strings(o?.assumptions), covers: strings(o?.covers) };
}

/**
 * The tester sees the item's Why, Outcome and Acceptance and the base branch's code: never the plan, the change or its
 * tests. With `note`, its earlier check is already in CHECK_DIR to revise.
 */
export function testerPrompt(issue: Issue, note = ""): string {
  const section = (name: string) => `## ${name}\n${formSection(issue.body, name)}`;

  return [
    `Write the acceptance check for work item ${issue.number}: ${issue.title}. It proves the acceptance criteria below from the outside, as a user would see them, once the change is built. You never see the plan or the change; this checkout is the base branch, before the change.`,
    section(SECTIONS.why),
    section(SECTIONS.outcome),
    section(SECTIONS.acceptance),
    note && `## Revise your check\nYour earlier check is in \`${CHECK_DIR}/\`. The developer says:\n${note}`,
    `## What to write\nWrite the check into \`${CHECK_DIR}/\` (you may write nowhere else): an executable \`${CHECK_DIR}/run\` (start it with a \`#!\` line) and any files it needs. Read \`.factory/acceptance/\` first: the acceptance adapter runs \`run\` offline, after it has built and started the project, with \`APP_URL\` (the running app) and \`PROJECT_DIR\` (the unpacked, built project) set, using only the toolchain its assets provide (for a web UI, Playwright in the staged browser image). Find elements by role and visible text, never by implementation (no CSS classes, test ids or internal names). \`run\` exits 0 when every criterion holds, 1 when one does not (print which, and what it saw), and anything else only when it could not run. It is first tried on this base branch, where it must fail.`,
    `## Reply\nEnd with one \`\`\`json block: {"assertions": ["each criterion as a plain-language assertion the check makes"], "assumptions": ["each user-visible fact the check relies on that does not exist yet, e.g. a toggle labelled Dark mode on /settings"], "covers": ["optional: globs of other files whose change could break what it checks, e.g. src/styles/**; the files the change touches are covered anyway"]}.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The approved check's assumptions, for the coder: requirements in words, never the script. */
export const assumptionsSection = (assumptions: string[]) =>
  assumptions.length
    ? `## The acceptance check relies on these\nA separate check (you will not see it) judges the change from the outside. Make each of these user-visible facts true:\n${assumptions.map((a) => `- ${a}`).join("\n")}`
    : "";

/** The check for the history, the card and the developer's agent; the script only when `files` are given. */
export const checkSummary = (c: ItemCheck, files?: Record<string, string>) =>
  [
    `On the base branch it ${TRIAL_NOTES[c.trial]}.${c.trial === "fails" ? "" : `\n${c.detail}`}`,
    c.assertions.length && `Assertions:\n${c.assertions.map((a) => `- ${a}`).join("\n")}`,
    c.assumptions.length && `Assumptions (given to the coder):\n${c.assumptions.map((a) => `- ${a}`).join("\n")}`,
    c.covers?.length && `Once merged it also runs when these change: ${c.covers.join(", ")}`,
    files &&
      Object.entries(files)
        .map(([f, t]) => `${f}:\n\`\`\`\n${t}\n\`\`\``)
        .join("\n\n"),
  ]
    .filter(Boolean)
    .join("\n\n");

/** A stack's final check: what it ran and found. */
export type FinalCheck = {
  commit: string;
  pass: boolean;
  detail: string;
  checks?: Record<string, string>;
  /** Every merged check, by name. */
  regression: string[];
  /** The stack's own check ran too (acceptance `full`). */
  own: boolean;
  run: string;
};

/** The final check for the history and the developer's agent. */
export const finalNote = (f: FinalCheck) =>
  [
    `${f.pass ? "Passed" : "Failed"} on ${f.commit.slice(0, 12)}${f.own ? ", with the stack's own check" : ""}.`,
    f.regression.length ? `Every merged check: ${f.regression.join(", ")}` : "No merged checks yet.",
    !f.pass && f.detail,
  ]
    .filter(Boolean)
    .join("\n\n");

/** Where a delivered item's check lives on the base branch, one directory per item: the regression suite. */
export const CHECKS_PATH = ".factory/acceptance/checks";

/** Matches a path literally or as a glob (a literal path may hold glob characters, e.g. app/[id]/page.tsx). */
const covered = (file: string, pattern: string) => file === pattern || matchesGlob(file, pattern);

/**
 * The merged checks (name → its `covers`) a change to `changed` runs, each with why: every one when a changed file
 * matches `runAllWhen`, otherwise those whose `covers` match a changed file. `flowline acceptance --all` runs every one.
 */
export function selectRegression(
  merged: Record<string, string[]>,
  changed: string[],
  runAllWhen: string[],
): Record<string, string> {
  const all = changed.find((f) => runAllWhen.some((g) => covered(f, g)));

  return Object.fromEntries(
    Object.entries(merged).flatMap(([name, covers]) => {
      if (all) return [[name, `${all} matches acceptance.runAllWhen`]];

      const hit = changed.find((f) => covers.some((g) => covered(f, g)));
      return hit ? [[name, `covers ${hit}`]] : [];
    }),
  );
}

/** A check's `covers` file: one path or glob per line. */
export const coversOf = (text = "") =>
  text.split("\n").map((l) => l.trim()).filter(Boolean);

const filled = (message: string) => z.string().trim().min(1, message);

/**
 * A work item (docs/config.md): the sections of its body. One schema for the intake check, `flowline
 * check`, the board's New item template and the stack's members.
 */
export const WorkItem = z.object({
  title: z.string(),
  why: filled("missing: why this work is needed"),
  outcome: filled("missing: what is true when it is done"),
  acceptance: z
    .array(z.string())
    .min(
      1,
      "no criteria: list the observable facts that show it is done, one `- ` line each",
    ),
  outOfScope: z.string().optional(),
  implementationPlan: z.string().optional(),
  lane: z.enum(["fast lane", "standard"], "must be `fast lane` or `standard`"),
  /** This item's acceptance level (acceptanceLevel). Empty: the lane's default. */
  acceptanceMode: z
    .enum(
      ACCEPTANCE_LEVELS,
      "must be `full`, `build` or `off`, or empty for the lane's default",
    )
    .optional(),
});
export type WorkItem = z.infer<typeof WorkItem>;

/**
 * A stack member: its own sections under its `####` heading in `PRs in order`; any it omits but Acceptance are the
 * stack's (memberIssue). A proposed PR member has only its title.
 */
export const StackMember = WorkItem.partial().extend({
  title: z.string(),
  byHand: z.boolean(),
  number: z.string().optional(),
});
export type StackMember = z.infer<typeof StackMember>;

/** A stack: a work item for the whole feature, plus its members in order. */
export const Stack = WorkItem.extend({
  items: z
    .array(StackMember)
    .min(1, "no PRs: one `####` heading per PR, `(by hand)` on any you do yourself")
    .superRefine((items, ctx) =>
      items.forEach((m, i) => {
        if (!m.byHand && !m.acceptance?.length)
          ctx.addIssue({ code: "custom", path: [i, "acceptance"], message: "no criteria" });
      }),
    ),
});
export type Stack = z.infer<typeof Stack>;

/** Each field's `###` heading, in the order the template writes them. */
export const SECTIONS = {
  why: "Why",
  outcome: "Outcome",
  acceptance: "Acceptance",
  outOfScope: "Out of scope",
  implementationPlan: "Implementation plan",
  items: "PRs in order",
  lane: "Lane",
  acceptanceMode: "Acceptance mode",
} as const;

/** A body with a `### PRs in order` heading is a stack. */
export const isStack = (body: string) => /^###\s+PRs in order\s*$/im.test(body);

/** A section as a list: one entry per `- `, `* ` or `1. ` line with the lines under it; text with no list is one entry. */
export function listItems(text: string): string[] {
  const marker = /^\s*(?:[-*+]|\d+[.)])(?:\s+|$)/;
  const lines = text.split("\n");

  if (!lines.some((l) => marker.test(l))) return text.trim() ? [text.trim()] : [];

  const items: string[] = [];

  for (const line of lines) {
    if (marker.test(line)) items.push(line.replace(marker, ""));
    else if (items.length && line.trim()) items[items.length - 1] += `\n${line.trim()}`;
  }

  return items.map((i) => i.trim()).filter(Boolean);
}

const firstLine = (text: string) => text.split("\n")[0].trim().toLowerCase();

/** The item's sections, unchecked: a required one that is missing is "" or [], an optional one undefined. */
export function parseWorkItem(issue: { title: string; body: string }, level = 3) {
  const section = (name: string) => formSection(issue.body, name, level);
  const optional = (name: string) => section(name) || undefined;

  return {
    title: issue.title,
    why: section(SECTIONS.why),
    outcome: section(SECTIONS.outcome),
    acceptance: listItems(section(SECTIONS.acceptance)),
    outOfScope: optional(SECTIONS.outOfScope),
    implementationPlan: optional(SECTIONS.implementationPlan),
    lane: firstLine(section(SECTIONS.lane)),
    acceptanceMode: firstLine(section(SECTIONS.acceptanceMode)) || undefined,
  };
}

/** Only the sections an item fills in: no "", [] or undefined. */
const given = <T extends object>(item: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(item).filter(
      ([, v]) => v !== undefined && v !== "" && !(Array.isArray(v) && !v.length),
    ),
  ) as Partial<T>;

/** What keeps an item (or a stack) from starting: one line per missing or invalid section; [] when it is ready. */
export function readiness(issue: { title: string; body: string }): string[] {
  const item = parseWorkItem(issue);

  const members = parseStack(issue.body).members;

  const result = isStack(issue.body)
    ? Stack.safeParse({ ...item, items: members })
    : WorkItem.safeParse(item);

  if (result.success) return [];

  const heading = (key: PropertyKey) =>
    SECTIONS[key as keyof typeof SECTIONS] ?? String(key);

  return [
    ...new Set(
      result.error.issues.map((i) => {
        const [key, index, field] = i.path;

        // A member's own section: `PR 2 "Saved cards UI": ##### Acceptance: no criteria`.
        if (key === "items" && field !== undefined) {
          const n = Number(index);
          return `PR ${n + 1} "${members[n].title}": ##### ${heading(field)}: ${i.message}`;
        }

        return `### ${heading(key)}: ${i.message}`;
      }),
    ),
  ];
}

/** The comment an item that is not ready gets at intake. */
export const notReadyComment = (missing: string[]) =>
  `Not ready to start. Fix these in the work item, then retry:\n\n${missing.map((m) => `- ${m}`).join("\n")}`;

type ItemText = { title: string; body: string; comments: string[] };

/**
 * What changed between the copy of an item a run read and the item now: "title" and each `###` section that differs
 * ("text" for anything above the first). The trackers append comments to the body; they don't count. [] when the same.
 */
export function itemChanges(was: ItemText, now: ItemText): string[] {
  const sections = (i: ItemText) => {
    const comments = i.comments.map((c) => `\n\n---\n\n${c}`).join("");
    const own = comments && i.body.endsWith(comments) ? i.body.slice(0, -comments.length) : i.body;
    const [lead, ...rest] = own.split(/^### /m);

    return new Map([
      ["text", lead.trim()],
      ...rest.map((s) => {
        const [heading, ...text] = s.split("\n");
        return [heading.trim(), text.join("\n").trim()] as [string, string];
      }),
    ]);
  };

  const a = sections(was);
  const b = sections(now);

  return [
    ...(was.title.trim() === now.title.trim() ? [] : ["title"]),
    ...[...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)),
  ];
}

/** The New item (or New stack) body: the sections to fill in. An empty Acceptance mode is the lane's default. */
export function itemTemplate(stack: boolean): string {
  const start: Partial<Record<keyof typeof SECTIONS, string>> = {
    acceptance: "- ",
    implementationPlan: "1. ",
    items: "#### First PR\n\n##### Acceptance\n\n- ",
    lane: "fast lane",
  };

  const keys = (Object.keys(SECTIONS) as Array<keyof typeof SECTIONS>).filter(
    (key) => (stack ? key !== "implementationPlan" : key !== "items"),
  );

  return keys.map((key) => `### ${SECTIONS[key]}\n\n${start[key] ?? ""}\n`).join("\n");
}

/**
 * A section of an issue-form body: the text under `### <name>` up to the next heading as high or `---` (the local
 * tracker puts comments after one). GitHub's "_No response_" for an empty field is empty. A stack member's
 * sections are `#####`: `level` 5.
 */
export function formSection(body: string, name: string, level = 3): string {
  const lines = body.split("\n");
  const hashes = "#".repeat(level);

  const start = lines.findIndex(
    (l) => l.trim().toLowerCase() === `${hashes} ${name.toLowerCase()}`,
  );

  if (start < 0) return "";

  const below = new RegExp(`^(?:#{1,${level}} |---\\s*$)`);
  const end = lines.findIndex((l, i) => i > start && below.test(l));

  const text = lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join("\n")
    .trim();

  return text === "_No response_" ? "" : text;
}

/**
 * The stack form's "PRs in order": a `####` heading per PR, its title ("(by hand)" marking one the factory must not
 * do) over its own `#####` sections.
 */
export function parseStack(body: string): {
  members: StackMember[];
  lane: string;
} {
  const section = formSection(body, SECTIONS.items);

  const members = section
    .split(/^#### /m)
    .slice(1)
    .map((chunk) => {
      const [heading, ...rest] = chunk.split("\n");
      const own = parseWorkItem({ title: "", body: rest.join("\n") }, 5);
      // Unchecked until readiness parses the stack.
      return { ...given(own), ...memberOf(heading) } as StackMember;
    });

  return {
    members,
    lane: formSection(body, "Lane").split("\n")[0].trim().toLowerCase(),
  };
}

/** An item's sections as the forms write them: `###`, or a stack member's `#####`. Only those it has. */
function sectionsText(
  item: Partial<Record<keyof typeof SECTIONS, string | string[]>>,
  level = 3,
): string {
  return (Object.keys(SECTIONS) as Array<keyof typeof SECTIONS>)
    .filter((key) => key !== "items" && item[key]?.length)
    .map((key) => {
      const value = item[key]!;
      const text = Array.isArray(value) ? value.map((c) => `- ${c}`).join("\n") : value;
      return `${"#".repeat(level)} ${SECTIONS[key]}\n\n${text}`;
    })
    .join("\n\n");
}

/**
 * A member's sub-issue: the Factory task form's shape, with the member's own sections and the stack's for any it
 * omits but Acceptance and Implementation plan, plus the approved design every member's plan follows.
 */
export function memberIssue(args: {
  parent: Issue;
  branch: string;
  design: string;
  index: number;
  total: number;
  member: StackMember;
  lane?: Lane;
}) {
  const { parent, member, index, total } = args;
  // No "(#parent)": the title becomes the PR's, and the sub-issue link already ties it to the stack.
  const title = `${index + 1}/${total} ${member.title}`.slice(0, 250);

  const item = {
    ...given(parseWorkItem(parent)),
    acceptance: undefined,
    implementationPlan: undefined,
    ...member,
  };

  const body = [
    sectionsText({
      ...item,
      why: item.why ?? `Part of #${parent.number}.`,
      outcome: `${item.outcome ?? member.title}\n\nPR ${index + 1} of ${total} in the stack #${parent.number} (${parent.title}). It builds on what earlier PRs merged into \`${args.branch}\`, and must follow the technical design below.`,
      lane: undefined,
      acceptanceMode: undefined,
    }),
    `### Technical design (approved for the whole stack)\n\n${args.design}`,
    sectionsText({
      lane: member.byHand ? "by hand" : (member.lane ?? laneName(args.lane ?? "fast")),
      acceptanceMode: item.acceptanceMode,
    }),
  ].join("\n\n");

  return { title, body };
}

/** The issue form's lane. `standard` adds plan review and a wider code review; anything else is the fast lane. */
export type Lane = "fast" | "standard";
export const laneOf = (body: string): Lane =>
  formSection(body, "Lane").split("\n")[0].trim().toLowerCase() === "standard"
    ? "standard"
    : "fast";
export const laneName = (lane: Lane) =>
  lane === "standard" ? "standard" : "fast lane";

/** Who reviews what in the standard lane, one fresh read-only Pi call each, in parallel. */
export const PLAN_REVIEWERS = [
  "plan-fitness",
  "goldfish-implementation-readiness",
  "goldfish-codebase-details",
  "architect",
];
export const DESIGN_REVIEWERS = ["plan-fitness", "architect"];
/** Automatic planner revisions on reviewer findings before the plan waits for the human. */
export const MAX_PLAN_REVISIONS = 2;

const FINDINGS_FORMAT =
  'End your reply with exactly one ```json block: {"findings":[{"severity":"critical|high|medium|low","file":"path","line":1,"description":"..."}]} (an empty array when there are none).';

const PLAN_SEVERITIES =
  "Critical only when the outcome can't be met as planned; high for a gap the outcome needs closed; medium for a likely gap worth closing now; low for follow-ups and anything beyond the issue's Outcome or inside its Out of scope. Never add scope. Each finding: the gap, the evidence (file:line, or the plan or issue quoted), and the exact change to the plan. A plan with no file yet: the file the step names, or file \"issue\", line 0.";

/**
 * One standard-lane reviewer of a plan, before the human sees it. `earlier`: a follow-up round, which only checks
 * whether the last round's findings were fixed.
 */
export function planReviewPrompt(
  issue: Issue,
  plan: Plan,
  questions: string[],
  skill: string,
  scope?: string,
  adrs = "",
  earlier?: string,
): string {
  return [
    `Review the plan for work item ${issue.number}: ${issue.title} with /skill:${skill}, before any code is written.`,
    "Read-only. Read the code the plan touches before judging it.",
    `## Issue\n${issue.body}`,
    scope && `## This PR covers only this part of the issue\n${scope}`,
    adrs,
    `## The plan\n${plan.summary}\n\nTests:\n${plan.tests}`,
    questions.length &&
      `## Its open questions (each with the default it chose)\n${questions.map((q) => `- ${q}`).join("\n")}`,
    PLAN_SEVERITIES,
    earlier
      ? `## A follow-up review\nThe plan was changed for these findings from the last round. Check only whether each was fixed: report each one still open, as it was, and raise nothing new.\n${earlier}`
      : "When the work is clearly more than one reviewable PR, don't make that a finding: give the split at the end, under `Proposed PRs:`, one numbered line each, as `N. <outcome>: <scope>`. The first PR is what this plan keeps. Whether to split is the human's call.",
    FINDINGS_FORMAT,
    FRICTION_ASK,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** One reviewer of a standard stack's design and PR list, before the human approves it. */
export function designReviewPrompt(
  issue: Issue,
  design: string,
  members: StackMember[],
  skill: string,
): string {
  return [
    `Review the technical design and PR list for the stacked feature ${issue.number}: ${issue.title} with /skill:${skill}, before any PR starts.`,
    "Read-only. The checkout is the current base branch; read the code the design touches before judging it.",
    `## Issue\n${issue.body}`,
    `## The design (one for every PR)\n${design}`,
    `## PRs in order\n${members.map((m, i) => `${i + 1}. ${m.title}${m.byHand ? " (by hand)" : ""}`).join("\n")}`,
    PLAN_SEVERITIES,
    'When the PR list should change (a PR missing, too big, to merge, or out of order), say so in findings and also give the whole new list at the end, under `Proposed PRs:`, one numbered line each, keeping "(by hand)" on PRs a person does.',
    FINDINGS_FORMAT,
  ].join("\n\n");
}

/** The numbered lines under a reviewer's last `Proposed PRs:` heading; [] when it has none. */
export function parseProposedPrs(text: string): string[] {
  const at = text.lastIndexOf("Proposed PRs:");

  if (at < 0) return [];

  const lines: string[] = [];

  for (const line of text.slice(at + "Proposed PRs:".length).split("\n")) {
    const item = /^\s*\d+[.)]\s+(.+)$/.exec(line)?.[1]?.trim();

    if (item) lines.push(item);
    else if (line.trim().startsWith("```") || (lines.length && line.trim()))
      break;
  }

  return lines;
}

/** A proposed PR line as a stack member: "(by hand)" marks one the factory must not do. */
export const memberOf = (line: string): StackMember => ({
  title: line.replace(/\s*\(by hand\)\s*/i, " ").trim(),
  byHand: /\(by hand\)/i.test(line),
});

/** A finding tagged with the reviewer that made it. */
export const tagged = (skill: string, findings: Finding[]): Finding[] =>
  findings.map((f) => ({ ...f, description: `[${skill}] ${f.description}` }));

/** The issue body with one form section's text replaced (added at the end when missing). */
export function replaceSection(
  body: string,
  name: string,
  text: string,
): string {
  const lines = body.split("\n");

  const start = lines.findIndex(
    (l) => l.trim().toLowerCase() === `### ${name.toLowerCase()}`,
  );

  if (start < 0) return `${body.trimEnd()}\n\n### ${name}\n\n${text}\n`;

  const end = lines.findIndex((l, i) => i > start && /^#{1,3} /.test(l));
  return [
    ...lines.slice(0, start + 1),
    "",
    text,
    "",
    ...(end < 0 ? [] : lines.slice(end)),
  ].join("\n");
}

/** A PR list as the stack form writes it: each member's heading and own sections. */
export const membersText = (members: StackMember[]) =>
  members
    .map((m) =>
      [`#### ${m.title}${m.byHand ? " (by hand)" : ""}`, sectionsText(m, 5)]
        .filter(Boolean)
        .join("\n\n"),
    )
    .join("\n\n");

/** The board's New item form as an issue body: the item's sections, and a stack's PRs under `PRs in order`. */
export function itemBody(item: Partial<WorkItem> & { items?: StackMember[] }): string {
  const { items, ...own } = item;

  return [sectionsText(own), items?.length && `### ${SECTIONS.items}\n\n${membersText(items)}`]
    .filter(Boolean)
    .join("\n\n");
}

/** The planner's slices that are usable stack members: a title and at least one criterion each. */
export const validSlices = (slices: unknown): StackMember[] =>
  (Array.isArray(slices) ? slices : []).flatMap((s) => {
    const title = typeof s?.title === "string" ? s.title.trim() : "";

    const acceptance = Array.isArray(s?.acceptance)
      ? s.acceptance.filter((c: unknown): c is string => typeof c === "string" && !!c.trim())
      : [];

    return title && acceptance.length ? [{ title, byHand: false, acceptance }] : [];
  });

/**
 * A split's PRs as stack members, from the human's list of titles: a planner's slice with that title keeps its
 * share of the criteria; any other line gets all of the item's, its Outcome saying which part it is.
 * ponytail: a title-only PR is told every criterion; its Outcome and the other PRs bound it.
 */
export function splitMembers(parts: string[], slices: StackMember[], parent: Issue): StackMember[] {
  const criteria = listItems(formSection(parent.body, SECTIONS.acceptance));

  return parts.map(
    (part) =>
      slices.find((s) => s.title === part) ?? {
        ...memberOf(part),
        outcome: part,
        acceptance: criteria,
      },
  );
}

/** What slowed an agent down, as it reports it at the end of its reply (WORKFLOW.md). */
export const FRICTION_KINDS = [
  "missing-doc",
  "wrong-doc",
  "unclear-item",
  "setup",
  "tooling",
] as const;

export type FrictionKind = (typeof FRICTION_KINDS)[number];
export type FrictionRole = "planner" | "coder" | "reviewer";
export type FrictionScope = "factory" | "project";

export type FrictionEntry = {
  role: FrictionRole;
  kind: FrictionKind;
  text: string;
  /** Set only when the human marked it; otherwise it follows the kind (frictionScope). */
  scope?: FrictionScope;
  /** What the human made of it on the board: a work item's id, an issue's URL on Flowline's repository. */
  workItem?: string;
  issue?: string;
};

/** Counted by Flowline at points the lane already passes; no agent involved. */
export const MEASURED = [
  "checkRounds",
  "checkFailures",
  "planRevisions",
  "questions",
  "sendBacks",
  "reviewRounds",
  "errors",
  "retries",
] as const;

export type Friction = {
  measured: Record<(typeof MEASURED)[number], number> & {
    blockedHosts: string[];
    /** Milliseconds waiting at each human gate, by the wait's kind. */
    waits: Record<string, number>;
  };
  reported: FrictionEntry[];
};

export type FrictionDelta = Partial<
  Record<(typeof MEASURED)[number], number>
> & {
  blockedHosts?: string[];
  waits?: Record<string, number>;
  reported?: FrictionEntry[];
};

/** Asked of every planner, coder and reviewer, after everything else its prompt asks for. */
export const FRICTION_ASK = `Then, as the very last lines of your reply, say what slowed you down, at most three lines, or \`Friction: none\`:\nFriction:\n- missing-doc: no doc says which tests need the database running\nKinds: missing-doc (no doc says it), wrong-doc (a doc contradicts the code), unclear-item (the work item leaves it open), setup (the sandbox or project setup got in the way), tooling (Flowline or your tools got in the way). One plain sentence each.`;

/**
 * The entries under the reply's last `Friction:` line: known kinds only, at most three. None, `none`, or no such
 * line: [].
 */
export function parseFriction(
  reply: string,
): Array<{ kind: FrictionKind; text: string }> {
  const at = [...reply.matchAll(/^[^\w\n]*Friction:.*$/gim)].at(-1);

  if (!at) return [];

  const entries: Array<{ kind: FrictionKind; text: string }> = [];

  for (const line of reply.slice(at.index + at[0].length).split("\n")) {
    if (!line.trim()) continue;

    const m = /^\s*[-*]\s*[`*]*([\w-]+)[`*]*\s*:\s*(.*\S)\s*$/.exec(line);

    if (!m) break;

    const kind = m[1].toLowerCase() as FrictionKind;

    if (FRICTION_KINDS.includes(kind))
      entries.push({ kind, text: m[2].slice(0, 500) });
  }

  return entries.slice(0, 3);
}

/** Who fixes it: `setup` and `tooling` are Flowline's by default, the rest the project's, until the human says. */
export const frictionScope = (e: FrictionEntry): FrictionScope =>
  e.scope ?? (e.kind === "setup" || e.kind === "tooling" ? "factory" : "project");

/** The item's friction with one more measurement or report added; a repeated report is kept once. */
export function addFriction(
  current: Friction | null,
  delta: FrictionDelta,
): Friction {
  const was = current?.measured;

  const measured = {
    ...Object.fromEntries(
      MEASURED.map((k) => [k, (was?.[k] ?? 0) + (delta[k] ?? 0)]),
    ),
    blockedHosts: [
      ...new Set([...(was?.blockedHosts ?? []), ...(delta.blockedHosts ?? [])]),
    ],
    waits: { ...was?.waits },
  } as Friction["measured"];

  for (const [gate, ms] of Object.entries(delta.waits ?? {}))
    measured.waits[gate] = (measured.waits[gate] ?? 0) + ms;

  const reported = [...(current?.reported ?? [])];

  for (const e of delta.reported ?? [])
    if (!reported.some((r) => r.kind === e.kind && r.text === e.text))
      reported.push(e);

  return { measured, reported };
}

/** Flowline's measurements as one line each; nothing for a zero. Numbers only, so no project content. */
export function measuredLines(m: Friction["measured"]): string[] {
  const n = (count: number, one: string, many = `${one}s`) =>
    count ? `${count} ${count === 1 ? one : many}` : "";

  return [
    m.checkRounds &&
      `${n(m.checkRounds, "check round")}${m.checkFailures ? `, ${m.checkFailures} failed` : ""}`,
    n(m.blockedHosts.length, "host blocked by the sandbox", "hosts blocked by the sandbox"),
    n(m.planRevisions, "plan revision"),
    n(m.questions, "planner question"),
    n(m.sendBacks, "send-back"),
    n(m.reviewRounds, "review round"),
    n(m.errors, "error"),
    n(m.retries, "retry", "retries"),
    ...Object.entries(m.waits).map(
      ([gate, ms]) => `${Math.round(ms / 60000)} min waiting at ${gate}`,
    ),
  ].filter((l): l is string => !!l);
}

/** Paths, code and quoted text out of a friction sentence: what Flowline's issue tracker must never see. */
export const stripProject = (text: string) =>
  text
    .replace(/```[\s\S]*?(```|$)/g, "[code]")
    .replace(/`[^`]*`?/g, "[code]")
    .replace(/"[^"]*"?|“[^”]*”?/g, "[quoted]")
    .replace(/\S*[/\\]\S*/g, "[path]")
    .replace(/\b[\w-]+(?:\.[\w-]+)*\.[a-z][a-z0-9]{0,5}\b/gi, "[path]");

/** An issue for Flowline's own repository about factory friction: kind, role, numbers and the stripped sentence. */
export function flowlineIssue(e: FrictionEntry, m: Friction["measured"]) {
  return {
    title: `Friction: ${e.kind} reported by the ${e.role}`,
    body: [
      `**Kind:** ${e.kind}\n**Reported by:** the ${e.role}`,
      stripProject(e.text),
      `**Measured on that run:**\n${
        measuredLines(m)
          .map((l) => `- ${l}`)
          .join("\n") || "- nothing"
      }`,
      "Sent from a Flowline board on a click; project paths, code and item text were stripped.",
    ].join("\n\n"),
  };
}

/** A work item to fix a friction entry: the New item template with Why filled in; readiness asks for the rest. */
export const frictionItem = (e: FrictionEntry, workItem: string) => ({
  title: `Fix ${e.kind}: ${e.text}`.slice(0, 120),
  body: replaceSection(
    itemTemplate(false),
    SECTIONS.why,
    `${e.text}\n\nReported by the ${e.role} on ${workItem} as ${e.kind} friction.`,
  ),
});

export const RECORDS = [".agents/artefacts/factory", ".agents/artefacts/stack"];

export function refusedChanges(
  role: string,
  before: Map<string, string>,
  after: Map<string, string>,
  scope: string[] = [],
) {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((f) => before.get(f) !== after.get(f))
    .filter(
      (f) =>
        RECORDS.some((dir) => f === dir || f.startsWith(`${dir}/`)) ||
        (role !== "coder" && !scope.some((g) => covered(f, g))),
    )
    .sort();
}
