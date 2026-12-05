import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addFriction,
  flowlineIssue,
  frictionItem,
  frictionScope,
  parseFriction,
  itemChanges,
  readiness,
  adrSection,
  docsFindings,
  docsSection,
  numberAdrs,
  parsePrimitives,
  parsePlan,
  planPrompt,
  markUpdates,
  catalogLine,
  PRIMITIVES_USE,
  protectedEdit,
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
  diffSection,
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
  assert.equal(workItemName({ number: "replace-loading-bar", title: "Replace loading bar" }), "replace-loading-bar");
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
    "### Outcome\n\nImport offers\n\n### PRs in order\n\n#### Database (by hand)\n\n#### Read offers\n\n#### Review them\n\n### Lane\n\nfast lane\n\n---\n\n## Design\n### Lane\n\nstandard";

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

test("stacks: each member is a work item under its own heading; readiness names a member without criteria", async () => {
  const { readiness, Stack, parseWorkItem, parseStack, isStack } = await import("../src/rules.ts");

  const stack =
    "### Why\n\nW\n\n### Outcome\n\nCheckout\n\n### Acceptance\n\n- Anyone can buy\n\n### PRs in order\n\n" +
    "#### Guest checkout API\n##### Outcome\nPOST /checkout accepts an order with no account.\n##### Acceptance\n- A guest can pay without creating an account\n##### Out of scope\nSaved cards.\n\n" +
    "#### Saved cards UI\n##### Acceptance\n- A signed-in user sees their saved cards at payment\n\n" +
    "#### Confirmation email (by hand)\n\n### Lane\n\nfast lane";

  assert.ok(isStack(stack));
  assert.deepEqual(readiness({ title: "T", body: stack }), []);
  assert.deepEqual(Stack.parse({ ...parseWorkItem({ title: "T", body: stack }), items: parseStack(stack).members }).items, [
    { title: "Guest checkout API", byHand: false, outcome: "POST /checkout accepts an order with no account.", acceptance: ["A guest can pay without creating an account"], outOfScope: "Saved cards." },
    { title: "Saved cards UI", byHand: false, acceptance: ["A signed-in user sees their saved cards at payment"] },
    { title: "Confirmation email", byHand: true },
  ]);

  // A member that is not by hand needs its own criteria; the stack's do not count for it.
  assert.deepEqual(readiness({ title: "T", body: stack.replace("##### Acceptance\n- A signed-in user sees their saved cards at payment\n", "") }), [
    'PR 2 "Saved cards UI": ##### Acceptance: no criteria',
  ]);

  assert.deepEqual(readiness({ title: "T", body: "### Why\n\nW\n\n### Outcome\n\nO\n\n### Acceptance\n\n- A\n\n### PRs in order\n\n\n\n### Lane\n\nfast lane" }), [
    "### PRs in order: no PRs: one `####` heading per PR, `(by hand)` on any you do yourself",
  ]);
});

test("a member's sub-issue carries its own criteria and sections and the stack's Why and Lane; split parts share the parent's", async () => {
  const { readiness, splitIssue, itemTemplate, parseWorkItem } = await import("../src/rules.ts");

  const parent = { number: "1", title: "T", body: "### Why\n\nW\n\n### Outcome\n\nO\n\n### Acceptance\n\n- A PDF lists its offers.\n\n### Out of scope\n\nEmail.\n\n### Lane\n\nstandard", url: "", author: "", comments: [] };
  const args = { parent, branch: "stack/x", design: "d", index: 1, total: 2, lane: "standard" as const };
  const own = memberIssue({ ...args, member: { title: "Read offers", byHand: false, outcome: "Offers are read.", acceptance: ["Own fact"], implementationPlan: "1. Parse." } });
  assert.equal(own.title, "2/2 Read offers");
  assert.deepEqual(readiness(own), []);
  const item = parseWorkItem(own);
  assert.deepEqual(item.acceptance, ["Own fact"]);
  assert.match(item.outcome, /^Offers are read\.\n\nPR 2 of 2 in the stack #1/);
  assert.deepEqual([item.why, item.outOfScope, item.implementationPlan, item.lane], ["W", "Email.", "1. Parse.", "standard"]);

  // Without its own criteria a member gets none of the stack's: it stops at its own intake.
  const bare = memberIssue({ ...args, member: { title: "Read offers", byHand: false } });
  assert.doesNotMatch(bare.body, /Acceptance|A PDF lists/);
  assert.match(readiness(bare).join("\n"), /### Acceptance: no criteria/);

  assert.deepEqual(readiness(splitIssue(parent, "Retry later: queue", "standard")), []);
  // A parent with no criteria (started before they were required) gives its parts none: they stop at intake.
  assert.doesNotMatch(splitIssue({ ...parent, body: "### Outcome\n\nO" }, "P", "fast").body, /Acceptance/);

  // The New item template is the sections intake checks, still to be filled in.
  assert.deepEqual(readiness({ title: "T", body: itemTemplate(false) }).map((m) => m.split(":")[0]), ["### Why", "### Outcome", "### Acceptance"]);
  assert.match(itemTemplate(true), /### PRs in order\n\n#### First PR\n\n##### Acceptance\n\n- \n/);
  assert.deepEqual(readiness({ title: "T", body: itemTemplate(true) }).at(-1), 'PR 1 "First PR": ##### Acceptance: no criteria');
});

test("the board's New item form writes the body intake reads back", async () => {
  const { readiness, itemBody, parseWorkItem, parseStack } = await import("../src/rules.ts");

  const item = { why: "W", outcome: "O", acceptance: ["A", "B"], implementationPlan: "1. Do it.", lane: "standard" as const };
  const body = itemBody(item);
  assert.deepEqual(readiness({ title: "T", body }), []);
  assert.deepEqual(parseWorkItem({ title: "T", body }), { title: "T", ...item, outOfScope: undefined, acceptanceMode: undefined });

  const stack = itemBody({
    ...item,
    implementationPlan: undefined,
    items: [
      { title: "Schema", byHand: true },
      { title: "API", byHand: false, acceptance: ["Returns offers"] },
    ],
  });

  assert.deepEqual(readiness({ title: "T", body: stack }), []);
  assert.deepEqual(
    parseStack(stack).members.map((m) => [m.title, m.byHand, m.acceptance]),
    [["Schema", true, undefined], ["API", false, ["Returns offers"]]],
  );
  assert.match(readiness({ title: "T", body: itemBody({ ...item, items: [{ title: "API", byHand: false }] }) }).join("\n"), /PR 1 "API": ##### Acceptance: no criteria/);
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

test("the primitives catalog: id, name, path and use required, ids kebab-case and unique, ADR numbers kept as written; bad YAML says why", () => {
  assert.deepEqual(
    parsePrimitives("- id: http-client\n  name: http client\n  path: src/lib/http.ts\n  use: every outbound call\n  not: the UI\n  adrs: [0004]\n"),
    [{ id: "http-client", name: "http client", path: "src/lib/http.ts", use: "every outbound call", not: "the UI", adrs: ["0004"] }],
  );
  assert.deepEqual(parsePrimitives(""), [], "an empty catalog");
  assert.match((parsePrimitives("- id: x\n  name: x\n  path: y\n") as { error: string }).error, /0\.use/);
  assert.match((parsePrimitives("- name: x\n  path: y\n  use: u\n") as { error: string }).error, /0\.id/, "missing id");
  assert.match((parsePrimitives("- id: Http Client\n  name: x\n  path: y\n  use: u\n") as { error: string }).error, /kebab-case/);
  assert.match(
    (parsePrimitives("- id: x\n  name: a\n  path: y\n  use: u\n- id: x\n  name: b\n  path: z\n  use: u\n") as { error: string }).error,
    /id x is listed twice/,
  );
  assert.match((parsePrimitives("name: x") as { error: string }).error, /array/);
  assert.ok("error" in (parsePrimitives("- [unclosed") as object));
});

test("docs as prompt sections: context.md and the catalog with what to do with it; missing files add nothing", () => {
  const text = docsSection({ context: "- basket: an order\n", primitives: "- name: q\n" }, "Reuse them.");
  assert.match(text, /## The project's terms \(\.factory\/docs\/context\.md on the base branch\)\n- basket: an order/);
  assert.match(text, /## The project's building blocks .*\nReuse them\.\n\n```yaml\n- name: q\n```/);
  assert.equal(docsSection({ context: "", primitives: "  " }, "Reuse them."), "");
  assert.equal(docsSection({}, "Reuse them."), "");
});

test("the planner's reply names the primitives it uses and proposes valid catalog entries only", () => {
  const parsed = parsePlan(
    '```json\n{"summary":"s","tests":"t","usesPrimitives":["job-queue"],"newPrimitives":[{"id":"n","name":"n","path":"p","use":"u"},{"name":"n","path":"p","use":"u"},{"name":"n"},"x"]}\n```',
  );

  assert.deepEqual(parsed?.usesPrimitives, ["job-queue"]);
  assert.deepEqual(parsed?.newPrimitives, [{ id: "n", name: "n", path: "p", use: "u" }]);
  assert.deepEqual(parsePlan('```json\n{"summary":"s","tests":"t"}\n```')?.newPrimitives, []);
});

test("a catalog proposal whose id the catalog lists is an update, told to the planner and shown as one", () => {
  assert.match(PRIMITIVES_USE.plan, /makes a listed entry wrong[\s\S]*corrected entry under the same id: it replaces that entry/);
  const listed = [{ id: "auth", name: "Auth", path: "src/auth.ts", use: "via the proxy" }];
  const marked = markUpdates([{ id: "auth", name: "Auth", path: "src/auth.ts", use: "directly" }, { id: "toast", name: "Toast", path: "src/t.ts", use: "errors", update: true }], listed);
  assert.deepEqual(marked.map((p) => p.update), [true, undefined], "Flowline decides, not the planner");
  assert.deepEqual(marked.map(catalogLine), ["update `auth`: Auth · src/auth.ts: directly", "add `toast`: Toast · src/t.ts: errors"]);
});

test("the planner is told never to edit protected paths; a plan step that edits one is refused", () => {
  const issue = { number: "7", title: "t", body: "b", url: "u", author: "a", comments: [] };

  const prompt = planPrompt(issue, undefined, undefined, {
    adrs: "",
    answers: [],
    template: "",
    protectedPaths: [".factory/**"],
  });

  assert.match(prompt, /Never plan a step that edits `\.factory\/\*\*`/);
  assert.doesNotMatch(planPrompt(issue), /Never plan a step that edits/);

  const patterns = [".factory/**"];

  const reason =
    "The plan edits .factory/docs/primitives.yaml, which a work item can't change (paths.protected). Drop that step; propose catalog or ADR changes as entries, or note them for the developer.";

  assert.equal(
    protectedEdit(
      "Auth.\n1. src/auth.ts: add the check.\n7. `.factory/docs/primitives.yaml`: in the `authentication` entry, change the `use` line.",
      patterns,
    ),
    reason,
  );
  assert.equal(protectedEdit("2. Update .factory/docs/primitives.yaml with it.", patterns), reason);
  assert.equal(
    protectedEdit(
      "1. Read .factory/docs/context.md, then src/a.ts: change the call.\n2. src/b.ts: match the `use` in .factory/docs/primitives.yaml.\nNot changed: .factory/docs/primitives.yaml (the developer updates its auth entry).",
      patterns,
    ),
    null,
  );
});

test("check docs: catalog paths that are gone, and catalog and superseded-by ADR links that do not resolve", () => {
  const adrs = [
    { name: "0001-no-queue.md", text: "# 0001: No queue\n\n- **Status:** superseded by 0002\n" },
    { name: "0002-queue.md", text: "# 0002: Queue\n\n- **Status:** superseded by 0009\n" },
    { name: "0003-cron.md", text: "# 0003: Cron\n\n- **Status:** accepted\n" },
  ];

  const catalog = "- id: queue\n  name: Queue\n  path: src/queue.ts\n  use: u\n  adrs: [0002, 7]\n- id: gone\n  name: Gone\n  path: src/gone.ts\n  use: u\n";

  assert.deepEqual(docsFindings(catalog, adrs, (p) => p === "src/queue.ts"), [
    "queue: ADR 7 does not exist",
    "gone: src/gone.ts does not exist",
    "0002-queue.md: superseded by 0009, which does not exist",
  ]);
  assert.deepEqual(docsFindings("", [], () => false), [], "no catalog, no ADRs: nothing to report");
  assert.match(docsFindings("- name: x", [], () => true)[0], /primitives\.yaml is invalid/);
  assert.match(
    docsFindings("- id: q\n  name: a\n  path: p\n  use: u\n- id: q\n  name: b\n  path: p\n  use: u\n", [], () => true)[0],
    /primitives\.yaml is invalid: id q is listed twice/,
  );
});

test("friction: known kinds from the reply's last Friction block, at most three; none or no block is nothing", () => {
  assert.deepEqual(
    parseFriction(
      "Done.\nFriction:\n- missing-doc: no doc says which tests need the database\n- typo: dropped\n- **wrong-doc**: bold kind\n- `setup`: slow install\n- tooling: a\n- unclear-item: fourth\n\nthe end",
    ),
    [
      { kind: "missing-doc", text: "no doc says which tests need the database" },
      { kind: "wrong-doc", text: "bold kind" },
      { kind: "setup", text: "slow install" },
    ],
  );
  assert.deepEqual(parseFriction("Friction: none"), []);
  assert.deepEqual(parseFriction("Friction:\n- none: nothing"), []);
  assert.deepEqual(parseFriction("no block at all"), []);
});

test("friction: setup and tooling are Flowline's until the human says otherwise; a repeat is kept once", () => {
  const e = (kind: "setup" | "tooling" | "missing-doc" | "wrong-doc" | "unclear-item") => ({ role: "coder" as const, kind, text: "x" });
  assert.deepEqual(
    (["setup", "tooling", "missing-doc", "wrong-doc", "unclear-item"] as const).map((k) => frictionScope(e(k))),
    ["factory", "factory", "project", "project", "project"],
  );
  assert.equal(frictionScope({ ...e("setup"), scope: "project" }), "project");

  const f = addFriction(addFriction(null, { checkRounds: 1, blockedHosts: ["a"], waits: { "plan-approval": 60000 }, reported: [e("setup")] }), {
    checkRounds: 1,
    blockedHosts: ["a", "b"],
    waits: { "plan-approval": 60000 },
    reported: [e("setup")],
  });

  assert.equal(f.measured.checkRounds, 2);
  assert.deepEqual(f.measured.blockedHosts, ["a", "b"]);
  assert.deepEqual(f.measured.waits, { "plan-approval": 120000 });
  assert.equal(f.reported.length, 1);
});

test("friction: the issue for Flowline carries kind, role and numbers, never paths, code, quotes or hosts", () => {
  const measured = addFriction(null, { checkRounds: 3, checkFailures: 2, blockedHosts: ["internal.corp.example"], retries: 1 }).measured;

  const { title, body } = flowlineIssue(
    { role: "coder", kind: "setup", text: 'sbx exec failed in src/db/seed.ts running `pnpm db:seed` for "Acme orders"; see context.md' },
    measured,
  );

  assert.equal(title, "Friction: setup reported by the coder");
  assert.match(body, /\*\*Kind:\*\* setup/);
  assert.match(body, /3 check rounds, 2 failed/);
  assert.match(body, /1 host blocked by the sandbox/);
  assert.match(body, /1 retry/);
  assert.match(body, /sbx exec failed in \[path\] running \[code\] for \[quoted\]; see \[path\]/);

  for (const leak of ["src/db", "seed.ts", "pnpm", "Acme", "context.md", "internal.corp"]) assert.doesNotMatch(body, new RegExp(leak));
});

test("friction: a work item from an entry is the New item template with Why filled in", () => {
  const { title, body } = frictionItem({ role: "planner", kind: "missing-doc", text: "no doc says which tests need the database" }, "12-orders");
  assert.equal(title, "Fix missing-doc: no doc says which tests need the database");
  assert.match(body, /### Why\n\nno doc says which tests need the database\n\nReported by the planner on 12-orders as missing-doc friction\./);
  assert.ok(readiness({ title, body }).length, "the readiness check still asks for the rest");
});

test("a review's patch is cut at a file boundary when very long", () => {
  assert.equal(diffSection("  "), "");
  const file = (n: number) => `diff --git a/f${n} b/f${n}\n${"+x\n".repeat(20_000)}`;
  const shown = diffSection([file(1), file(2)].join(""));
  assert.match(shown, /f1/);
  assert.doesNotMatch(shown, /f2/);
  assert.match(shown, /patch continues/);
});

test("itemChanges names the title and sections a correction changed; comments don't count", () => {
  const body = "### Why\n\nA\n\n### Acceptance\n\n- x";
  const was = { title: "T", body, comments: [] };

  assert.deepEqual(itemChanges(was, { title: "T", body: `${body}\n\n---\n\nlooks good`, comments: ["looks good"] }), []);
  assert.deepEqual(
    itemChanges(was, { title: "T2", body: "### Why\n\nA\n\n### Acceptance\n\n- y\n\n### Lane\n\nfast", comments: [] }),
    ["title", "Acceptance", "Lane"],
  );
});
