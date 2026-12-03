import assert from "node:assert/strict";
import { test } from "node:test";
import {
  adrSection,
  numberAdrs,
  parsePlan,
  laneOf,
  memberIssue,
  memberOf,
  parseProposedPrs,
  replaceSection,
  blockingFindings,
  type Finding,
  planSteps,
  parseFindings,
  workItemName,
} from "../src/rules.ts";

test("work item names are short: number and meaningful title words", () => {
  assert.equal(
    workItemName({ number: "1412", title: "Inquiries hang when Slack is down!" }),
    "1412-inquiries-hang-slack-down",
  );
  assert.equal(
    workItemName({
      number: "1425",
      title:
        "2/6 Read offers from an uploaded document in the background (#1423)",
    }),
    "1425-read-offers-uploaded",
  );
  assert.equal(
    workItemName({
      number: "1423",
      title: "Suppliers can import leasing and sale offers from a PDF or CSV",
    }),
    "1423-suppliers-import-leasing",
  );

  const long = workItemName({
    number: "9",
    title: "Supercalifragilisticexpialidocious-ness everywhere",
  });

  assert.ok(long.length <= 30 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(long), long);
});

test("reviewer findings come from the last json block, or not at all", () => {
  const reply =
    'Draft:\n```json\n{"findings":[]}\n```\nFinal:\n```json\n{"findings":[{"severity":"high","file":"a.ts","line":2,"description":"x"}]}\n```';

  assert.equal(parseFindings(reply)?.[0].severity, "high");
  assert.equal(parseFindings("no block"), null);
  assert.equal(
    parseFindings(
      '```json\n{"findings":[{"severity":"blocker","description":"x"}]}\n```',
    ),
    null,
  );
});

test("parseStack reads the Factory stack form", async () => {
  const { parseStack, formSection } = await import("../src/rules.ts");

  const body =
    "### Outcome\n\nImport offers\n\n### PRs in order\n\n1. Database (by hand)\n2. Read offers\n3) Review them\nnot a PR line\n\n### Lane\n\nfast lane\n\n---\n\n## Design\n### Lane\n\nstandard";

  assert.deepEqual(parseStack(body), {
    members: [
      { title: "Database", byHand: true },
      { title: "Read offers", byHand: false },
      { title: "Review them", byHand: false },
    ],
    lane: "fast lane",
  });
  assert.equal(formSection(body, "Missing"), "");
});

test("planSteps splits on numbered lines and keeps each step's lines; an unnumbered plan is one step", () => {
  assert.deepEqual(
    planSteps("Intro.\n\n1. Move it.\n- a\n2. Add b.\n\nNote."),
    ["1. Move it.\n- a", "2. Add b.\n\nNote."],
  );
  assert.deepEqual(planSteps("Just fix it."), []);
  assert.deepEqual(planSteps("1. Only one step."), []);
});

test("only critical and high findings block", () => {
  const finding = (severity: Finding["severity"]) => ({
    severity,
    file: "a.ts",
    line: 1,
    description: severity,
  });

  assert.deepEqual(
    blockingFindings(
      ["critical", "high", "medium", "low"].map((s) =>
        finding(s as Finding["severity"]),
      ),
    ).map((f) => f.severity),
    ["critical", "high"],
  );
});

test('standard lane rules: lane, proposed PRs, section replace', () => {
  assert.equal(laneOf('### Outcome\n\nX\n\n### Lane\n\nstandard'), 'standard')
  assert.equal(laneOf('### Lane\n\nfast lane'), 'fast')
  assert.equal(laneOf('no form'), 'fast')
  assert.deepEqual(parseProposedPrs('findings…\n\nProposed PRs:\n\n1. A: x\n2) B (by hand)\n\nWhy: because'), ['A: x', 'B (by hand)'])
  assert.deepEqual(parseProposedPrs('```json\n{}\n```'), [])
  assert.deepEqual(memberOf('B (by hand)'), { title: 'B', byHand: true })
  assert.equal(replaceSection('### Outcome\n\nX\n\n### PRs in order\n\n1. A\n\n### Lane\n\nstandard', 'PRs in order', '1. A\n2. B'),
    '### Outcome\n\nX\n\n### PRs in order\n\n1. A\n2. B\n\n### Lane\n\nstandard')
  assert.equal(replaceSection('### Outcome\n\nX', 'Lane', 'standard'), '### Outcome\n\nX\n\n### Lane\n\nstandard\n')
  assert.match(memberIssue({ parent: { number: "1", title: 'T', body: '', url: '', author: '', comments: [] }, branch: 'stack/x', design: 'd', index: 0, total: 1, member: { title: 'A', byHand: false }, lane: 'standard' }).body, /### Lane\n\nstandard$/)
})

test("a work item's sections parse into the schema; readiness names exactly what is missing", async () => {
  const { parseWorkItem, readiness, WorkItem } = await import("../src/rules.ts");

  const body =
    "# Add a health endpoint\n\n### Why\n\nThe load balancer needs it.\n\n### Outcome\n\nGET /health returns 200.\n\n### Acceptance\n\n- Anonymous requests get 200\n  and the documented body.\n* Other routes keep working.\n\n### Out of scope\n\n_No response_\n\n### Implementation plan\n\n1. Add the route.\n2. Test it.\n\n### Lane\n\nStandard\n\n### Acceptance mode\n\nbuild\n\n---\n\n- a comment that is not a criterion";

  assert.deepEqual(WorkItem.parse(parseWorkItem({ title: "T", body })), {
    title: "T",
    why: "The load balancer needs it.",
    outcome: "GET /health returns 200.",
    acceptance: ["Anonymous requests get 200\nand the documented body.", "Other routes keep working."],
    outOfScope: undefined,
    implementationPlan: "1. Add the route.\n2. Test it.",
    lane: "standard",
    acceptanceMode: "build",
  });
  assert.deepEqual(readiness({ title: "T", body }), []);

  // Prose with no list is one criterion; an empty bullet (the template's) is none.
  assert.deepEqual(parseWorkItem({ title: "T", body: "### Acceptance\n\nIt answers." }).acceptance, ["It answers."]);
  assert.deepEqual(parseWorkItem({ title: "T", body: "### Acceptance\n\n- " }).acceptance, []);

  assert.deepEqual(readiness({ title: "T", body: "### Outcome\n\nX\n\n### Acceptance\n\n- \n\n### Lane\n\nslow lane\n\n### Acceptance mode\n\nsome" }), [
    "### Why: missing: why this work is needed",
    "### Acceptance: no criteria: list the observable facts that show it is done, one `- ` line each",
    "### Lane: must be `fast lane` or `standard`",
    "### Acceptance mode: must be `full`, `build` or `off`, or empty for the lane's default",
  ]);
});

test("stacks: today's PRs in order list still parses, as members with only a title, and readiness covers the stack", async () => {
  const { readiness, Stack, parseWorkItem, parseStack, isStack } = await import("../src/rules.ts");

  const old = "### Outcome\n\nImport offers\n\n### PRs in order\n\n1. Database (by hand)\n2. Read offers\n\n### Lane\n\nfast lane";
  assert.ok(isStack(old));
  assert.deepEqual(readiness({ title: "T", body: old }), [
    "### Why: missing: why this work is needed",
    "### Acceptance: no criteria: list the observable facts that show it is done, one `- ` line each",
  ]);

  const ready = `### Why\n\nW\n\n### Acceptance\n\n- An uploaded PDF lists its offers.\n\n${old}`;
  assert.deepEqual(readiness({ title: "T", body: ready }), []);
  assert.deepEqual(Stack.parse({ ...parseWorkItem({ title: "T", body: ready }), items: parseStack(ready).members }).items, [
    { title: "Database", byHand: true },
    { title: "Read offers", byHand: false },
  ]);
  assert.deepEqual(readiness({ title: "T", body: ready.replace(/1\. Database[^\n]*\n2\. Read offers/, "") }), [
    "### PRs in order: no PRs: one numbered line per PR, `(by hand)` on any you do yourself",
  ]);
});

test("members and split parts carry their share of the criteria, so they pass their own intake", async () => {
  const { readiness, splitIssue, itemTemplate } = await import("../src/rules.ts");

  const parent = { number: "1", title: "T", body: "### Why\n\nW\n\n### Outcome\n\nO\n\n### Acceptance\n\n- A PDF lists its offers.\n\n### Lane\n\nfast lane", url: "", author: "", comments: [] };
  const member = memberIssue({ parent, branch: "stack/x", design: "d", index: 0, total: 2, member: { title: "Read offers", byHand: false } });
  assert.match(member.body, /### Acceptance\n\nThis part's share of the criteria of #1[^\n]*\n\n- A PDF lists its offers\./);
  assert.deepEqual(readiness(member), []);
  assert.match(memberIssue({ parent, branch: "stack/x", design: "d", index: 0, total: 1, member: { title: "A", byHand: false, acceptance: ["Own fact"] } }).body, /### Acceptance\n\n- Own fact\n/);
  assert.deepEqual(readiness(splitIssue(parent, "Retry later: queue", "standard")), []);

  // A parent with no criteria (started before they were required) gives its parts none: they stop at intake.
  assert.doesNotMatch(splitIssue({ ...parent, body: "### Outcome\n\nO" }, "P", "fast").body, /Acceptance/);

  // The New item template is the sections intake checks, still to be filled in.
  assert.deepEqual(readiness({ title: "T", body: itemTemplate(false) }).map((m) => m.split(":")[0]), ["### Why", "### Outcome", "### Acceptance"]);
  assert.match(itemTemplate(true), /### PRs in order\n\n1. \n/);
});

test("agents get accepted ADRs in full and a superseded one only as a pointer to its successor", () => {
  const section = adrSection([
    { name: "0001-no-queue.md", text: "# 0001: No queue\n\n- **Status:** superseded by 0002\n\n## Decision\n\nUse cron." },
    { name: "0002-a-queue.md", text: "# 0002: A queue\n\n- **Status:** accepted\n\n## Decision\n\nUse the job queue." },
  ]);

  assert.match(section, /- 0001: No queue: superseded by 0002\./);
  assert.doesNotMatch(section, /Use cron/);
  assert.match(section, /## Decision\n\nUse the job queue\./);
  assert.equal(adrSection([]), "", "no ADR folder: nothing added");
});

test("approved ADR drafts are numbered after the base branch's and named from their title", () => {
  assert.deepEqual(
    numberAdrs(
      ["# NNNN: Retry Slack by hand!\n\n- **Date:** YYYY-MM-DD", "# NNNN: Keep one worker"],
      ["0001-a.md", "0007-b.md", "README.md"],
      "2026-12-03",
    ),
    [
      { path: ".factory/docs/adrs/0008-retry-slack-by-hand.md", text: "# 0008: Retry Slack by hand!\n\n- **Date:** 2026-12-03\n" },
      { path: ".factory/docs/adrs/0009-keep-one-worker.md", text: "# 0009: Keep one worker\n" },
    ],
  );
  assert.equal(numberAdrs(["# NNNN: First"], [], "d")[0].path, ".factory/docs/adrs/0001-first.md");
});

test("the planner's reply carries the ADRs it relied on and its drafts; a draft without the numbered heading is dropped", () => {
  const parsed = parsePlan(
    '```json\n{"summary":"s","tests":"t","reliedOn":["0002"],"adrs":["# NNNN: No queue","Decided: no queue"]}\n```',
  );

  assert.deepEqual(parsed?.reliedOn, ["0002"]);
  assert.deepEqual(parsed?.adrs, ["# NNNN: No queue"]);
});
