import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  coversOf,
  selectRegression,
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
  parseRetired,
  parseRetiredTerms,
  parseTerms,
  retiredSection,
  TermChange,
  termLine,
  TERMS_USE,
  validChanges,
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
  trialOf,
  TRIAL_NOTES,
  checkHash,
  testerPrompt,
  parseTester,
  assumptionsSection,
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

test("acceptance level: the item's Acceptance mode, else the lane's default; a stack member's own, else the stack's", async () => {
  const { acceptanceLevel, readiness, memberIssue, prBody } = await import("../src/rules.ts");
  const defaults = { fast: "off", standard: "build" } as const;
  const body = (mode: string) => `### Why\n\nW\n\n### Outcome\n\nO\n\n### Acceptance\n\n- A\n\n### Lane\n\nfast lane\n\n### Acceptance mode\n\n${mode}`;

  assert.equal(acceptanceLevel(defaults, "fast", body("")), "off");
  assert.equal(acceptanceLevel(defaults, "standard", body("_No response_")), "build");
  assert.equal(acceptanceLevel(defaults, "fast", body("Full")), "full");
  assert.deepEqual(readiness({ title: "T", body: body("full") }), []);
  assert.deepEqual(readiness({ title: "T", body: body("strict") }), [
    "### Acceptance mode: must be `full`, `build` or `off`, or empty for the lane's default",
  ]);

  const parent = { number: "1", title: "T", body: body("build"), url: "", author: "", comments: [] };
  const args = { parent, branch: "stack/x", design: "d", index: 0, total: 1, lane: "fast" as const };
  const member = (own = {}) => memberIssue({ ...args, member: { title: "M", byHand: false, acceptance: ["F"], ...own } }).body;
  assert.equal(acceptanceLevel(defaults, "fast", member()), "build");
  assert.equal(acceptanceLevel(defaults, "fast", member({ acceptanceMode: "off" })), "off");

  const template = await readFile(new URL("../templates/pr.md", import.meta.url), "utf8");
  const pr = { issue: parent, plan: { summary: "S", tests: "T" }, uatRun: "", lowNotes: [] };
  assert.match(prBody(template, { ...pr, level: "off" }), /## Verification\n\n- Not acceptance-tested: acceptance is off for this item\./);
  const report = { ref: "b", commit: "c", pass: true, detail: "Passed" };
  assert.match(prBody(template, { ...pr, report, uatRun: "r", level: "full" }), /- Acceptance: pass \(run r, commit c\)\n- Acceptance level full: the project's acceptance adapter runs the change and the item's own check/);
  assert.doesNotMatch(prBody(template, { ...pr, report, uatRun: "r", level: "build" }), /level full/);
});

test("PR body: the coder writes the template's sections without facts, Flowline fills the facts, a project's template replaces the package's", async () => {
  const { prBody, coderSections, parsePrSections, coderPrompt, addFriction } = await import("../src/rules.ts");
  const template = await readFile(new URL("../templates/pr.md", import.meta.url), "utf8");
  const issue = { number: "7", title: "Fail fast", body: "### Why\n\nInquiries hang\n\n### Outcome\n\nA reply in a second", url: "", author: "", comments: [] };
  const plan = { summary: "1. Time out the Slack call", tests: "T" };
  const headings = coderSections(template).map((s) => s.heading);
  assert.deepEqual(headings, ["Summary"]);
  assert.match(coderPrompt(issue, plan, "", [], undefined, "", template), /## The pull request\n[\s\S]*## Summary\n\nWhat changed, by area/, "the whole-plan call asks for them");
  assert.doesNotMatch(coderPrompt(issue, plan, "", [], { index: 0, total: 2, text: "s" }, "", template), /## The pull request/, "a step call does not");

  const reply = "Done.\n\n## Summary\n\nA timeout in the Slack client.\n### Files\n- slack.ts\n\nUnfinished steps: none\n\nFriction: none";
  const written = parsePrSections(reply, headings);
  assert.deepEqual(written, { Summary: "A timeout in the Slack client.\n### Files\n- slack.ts" });

  const friction = addFriction(null, { sendBacks: 1, reported: [{ role: "coder", kind: "missing-doc", text: "no doc on timeouts" }] });

  const body = prBody(template, {
    issue, plan, uatRun: "", lowNotes: ["- low a.ts:1: n"], level: "off", written,
    sensitive: ["src/auth.ts"], reliedOn: ["0002"], adrs: ["# NNNN: Time out every call\n\n- **Status:** accepted"], friction,
  });

  assert.match(body, /^## Intent\n\nA reply in a second\n\n## Why\n\nInquiries hang\n\n## Summary\n\nA timeout in the Slack client\./, "the item's Outcome and Why, the coder's Summary");
  assert.match(body, /## Sensitive files\n\n- src\/auth\.ts/);
  assert.match(body, /## Low review notes\n\n- low a\.ts:1: n/);
  assert.match(body, /## ADRs\n\n- Relied on: 0002\n- Added: Time out every call/);
  assert.match(body, /## Friction\n\n- 1 send-back\n- coder, missing-doc: no doc on timeouts/);
  assert.match(body, /Refs 7: Fail fast\n\nHuman review required; no auto-merge\.$/);
  assert.doesNotMatch(body, /\{\{|Door|Cleanup/);

  const none = prBody(template, { issue, plan, uatRun: "", lowNotes: [], level: "off" });
  assert.match(none, /## Intent\n\nA reply in a second\n\n## Why\n\nInquiries hang\n\n## Summary\n\n1\. Time out the Slack call/, "nothing written: the plan");
  assert.match(prBody(template, { issue: { ...issue, body: "### Outcome\n\nO" }, plan, uatRun: "", lowNotes: [], level: "off" }), /## Why\n\nNot given\./, "no Why on the item");
  assert.match(none, /## Sensitive files\n\nNone\./);

  const own = "## What\n\nOne line.\n\n## Checks\n\n{{acceptance}}\n\n{{issue}} {{unknown}}";
  assert.deepEqual(coderSections(own).map((s) => s.heading), ["What"]);
  assert.equal(
    prBody(own, { issue, plan, uatRun: "", lowNotes: [], level: "off", written: { What: "Mine." } }),
    "## What\n\nMine.\n\n## Checks\n\n- Not acceptance-tested: acceptance is off for this item.\n\nRefs 7: Fail fast {{unknown}}",
  );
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

test("a member's sub-issue carries its own criteria and sections and the stack's Why and Lane; a split's PRs get theirs", async () => {
  const { readiness, splitMembers, itemTemplate, parseWorkItem } = await import("../src/rules.ts");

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

  // A split's PRs: a planner's slice keeps its share of the criteria; a line of the human's own gets all of the item's.
  const slice = { title: "Read offers", byHand: false, acceptance: ["Own fact"] };
  assert.deepEqual(splitMembers(["Read offers", "Review: accept each"], [slice], parent), [
    slice,
    { title: "Review: accept each", byHand: false, outcome: "Review: accept each", acceptance: ["A PDF lists its offers."] },
  ]);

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

const KODY = `# header
version: 1
groups:
  - id: net
    name: Networking
primitives:
  - id: http-client
    group: net
    name: http client
    summary: every outbound call
    code: [src/lib/http/]
    adrs: [.factory/docs/adrs/0004-one-client.md]
    not: the UI
`;

const entry = (id: string, more = "") =>
  `  - id: ${id}\n    group: net\n    name: ${id}\n    summary: s\n    code: [src/${id}/]\n    adrs: []\n${more}`;

const catalogOf = (...entries: string[]) => `version: 1\ngroups:\n  - id: net\n    name: Networking\nprimitives:\n${entries.join("")}`;

test("the primitives catalog, Kody's shape: version 1, groups, entries with group, summary, code roots, docs and required adrs; ids kebab-case and unique; bad YAML says why", () => {
  assert.deepEqual(parsePrimitives(KODY), {
    groups: [{ id: "net", name: "Networking" }],
    primitives: [
      { id: "http-client", group: "net", name: "http client", summary: "every outbound call", code: ["src/lib/http/"], docs: [], adrs: [".factory/docs/adrs/0004-one-client.md"], not: "the UI" },
    ],
  });
  assert.deepEqual(parsePrimitives(""), { groups: [], primitives: [] }, "an empty catalog");
  const error = (yaml: string) => (parsePrimitives(yaml) as { error: string }).error;
  assert.match(error(KODY.replace("    adrs: [.factory/docs/adrs/0004-one-client.md]\n", "")), /primitives\.0\.adrs/, "adrs is required");
  assert.match(error(KODY.replace("    code: [src/lib/http/]\n", "")), /primitives\.0\.code/);
  assert.match(error(KODY.replace("id: http-client", "id: Http Client")), /kebab-case/);
  assert.match(error(KODY.replace("version: 1", "version: 2")), /version must be 1/);
  assert.match(error(KODY.replace("group: net", "group: web")), /http-client: group web is not in groups/);
  assert.match(error(catalogOf(entry("x"), entry("x"))), /id x is listed twice/);
  assert.match(error("- id: x\n  name: x\n  path: y\n  use: u\n"), /object/, "the old list shape is refused");
  assert.ok("error" in (parsePrimitives("- [unclosed") as object));
  assert.deepEqual(parseRetired(""), []);
  assert.deepEqual(
    parseRetired(`version: 1\nprimitives:\n${entry("cron", "    retired: 2026-12-05\n    item: 42\n    reason: gone\n")}`),
    [{ id: "cron", group: "net", name: "cron", summary: "s", code: ["src/cron/"], docs: [], adrs: [], retired: "2026-12-05", item: "42", reason: "gone" }],
  );
  assert.match(JSON.stringify(parseRetired(`version: 1\nprimitives:\n${entry("cron")}`)), /retired/, "a retired entry says when, by which item and why");
});

const TERMS = `# the glossary
version: 1
terms:
  - id: basket
    term: Basket
    meaning: an order before checkout
    not: an order
    adrs: [.factory/docs/adrs/0003-cron.md]
`;

const termEntry = (id: string, more = "") => `  - id: ${id}\n    term: ${id}\n    meaning: m\n    adrs: []\n${more}`;

test("the glossary: version 1, terms with id, term, meaning, not? and required adrs (may be []); ids kebab-case and unique; retired terms say when, by which item and why", () => {
  assert.deepEqual(parseTerms(TERMS), [
    { id: "basket", term: "Basket", meaning: "an order before checkout", not: "an order", adrs: [".factory/docs/adrs/0003-cron.md"] },
  ]);
  assert.deepEqual(parseTerms(""), [], "an empty glossary");
  const error = (yaml: string) => (parseTerms(yaml) as { error: string }).error;
  assert.match(error(TERMS.replace("    adrs: [.factory/docs/adrs/0003-cron.md]\n", "")), /terms\.0\.adrs/, "adrs is required");
  assert.match(error(TERMS.replace("id: basket", "id: Basket")), /kebab-case/);
  assert.match(error(`version: 1\nterms:\n${termEntry("x")}${termEntry("x")}`), /id x is listed twice/);
  assert.match(error("# Terms\n\n- basket: an order\n"), /object/, "context.md's Markdown is refused");
  assert.deepEqual(parseRetiredTerms(`version: 1\nterms:\n${termEntry("cart", "    retired: 2026-12-05\n    item: 42\n    reason: r\n")}`), [
    { id: "cart", term: "cart", meaning: "m", adrs: [], retired: "2026-12-05", item: "42", reason: "r" },
  ]);
  assert.ok("error" in (parseRetiredTerms(`version: 1\nterms:\n${termEntry("cart")}`) as object));
});

test("docs as prompt sections: the glossary one line per term and the catalog by group, compact; retired entries and terms only as short lists; missing files add nothing", () => {
  const text = docsSection({ context: TERMS, primitives: KODY }, "Reuse them.", "Propose terms.");
  assert.match(
    text,
    /## The project's terms \(\.factory\/docs\/context\.yaml on the base branch\)\nPropose terms\.\n\n- `basket` Basket: an order before checkout Not: an order ADRs: \.factory\/docs\/adrs\/0003-cron\.md\.\n/,
  );
  assert.doesNotMatch(text, /# the glossary/);
  assert.match(docsSection({ context: TERMS }, "x"), /context\.yaml on the base branch\)\n- `basket`/, "only the planner is told to propose terms");
  assert.match(docsSection({ context: "- basket: x\n" }, "x"), /```yaml\n- basket: x\n```/, "an invalid glossary as written");
  assert.match(
    text,
    /## The project's building blocks .*\nReuse them\.\n\n### Networking \(group `net`\)\n- `http-client` http client: every outbound call Code: src\/lib\/http\/\. ADRs: \.factory\/docs\/adrs\/0004-one-client\.md\. Not for: the UI$/,
  );
  assert.doesNotMatch(text, /# header/, "the file's comments stay out of the prompt");
  assert.match(docsSection({ primitives: "- name: q\n" }, "Reuse them."), /```yaml\n- name: q\n```/, "an invalid catalog as written");
  assert.equal(docsSection({ context: "", primitives: "  " }, "Reuse them."), "");
  assert.equal(docsSection({}, "Reuse them."), "");
  assert.equal(
    retiredSection({
      retired: `version: 1\nprimitives:\n${entry("cron", "    retired: 2026-12-05\n    item: 42\n    reason: jobs run on the queue\n")}`,
      retiredTerms: `version: 1\nterms:\n${termEntry("cart", "    retired: 2026-12-05\n    item: 43\n    reason: it is a basket\n")}`,
    }),
    "## Retired building blocks (.factory/docs/retired/primitives.yaml on the base branch)\nIds stay taken. Read the file for an entry in full.\n- `cron` cron: jobs run on the queue (2026-12-05, 42)\n\n## Retired terms (.factory/docs/retired/context.yaml on the base branch)\nIds stay taken. Read the file for an entry in full.\n- `cart` cart: it is a basket (2026-12-05, 43)",
  );
  assert.equal(retiredSection({}), "");
});

test("the planner's reply names the primitives it uses and proposes valid catalog changes only: whole entries or retires", () => {
  const add = { id: "n", group: "net", name: "n", summary: "s", code: ["src/n/"], adrs: [] };

  const parsed = parsePlan(
    "```json\n" +
      JSON.stringify({
        summary: "s",
        tests: "t",
        usesPrimitives: ["job-queue"],
        newPrimitives: [add, { id: "cron", retire: { reason: "deleted" } }, { id: "old", name: "n", path: "p", use: "u" }, { ...add, adrs: undefined }, "x"],
      }) +
      "\n```",
  );

  assert.deepEqual(parsed?.usesPrimitives, ["job-queue"]);
  assert.deepEqual(parsed?.newPrimitives, [{ ...add, docs: [] }, { id: "cron", retire: { reason: "deleted" } }]);
  assert.deepEqual(parsePlan('```json\n{"summary":"s","tests":"t"}\n```')?.newPrimitives, []);
});

test("the planner's reply proposes valid glossary changes only, marked as updates by id and shown like catalog ones", () => {
  const basket = { id: "basket", term: "Basket", meaning: "an order before checkout", adrs: [] };

  const parsed = parsePlan(
    "```json\n" +
      JSON.stringify({
        summary: "s",
        tests: "t",
        newTerms: [basket, { id: "order", term: "Order", meaning: "a paid basket", adrs: [] }, { id: "cart", retire: { reason: "it is a basket" } }, { id: "x", term: "x" }, { ...basket, adrs: undefined }],
      }) +
      "\n```",
  );

  assert.deepEqual(parsed?.newTerms.length, 3);
  assert.deepEqual(parsePlan('```json\n{"summary":"s","tests":"t"}\n```')?.newTerms, []);
  assert.match(TERMS_USE, /newTerms[\s\S]*\{"id","retire":\{"reason"\}\}/);
  assert.deepEqual(markUpdates(parsed!.newTerms, [basket]).map(termLine), [
    "update `basket`: Basket: an order before checkout",
    "add `order`: Order: a paid basket",
    "retire `cart`: it is a basket",
  ]);
  assert.deepEqual(validChanges([basket, { id: "y" }], TermChange), [basket]);
});

test("a catalog proposal whose id the catalog lists is an update, a retire stays one; told to the planner and shown", () => {
  assert.match(PRIMITIVES_USE.plan, /makes a listed entry wrong[\s\S]*corrected whole entry under the same id/);
  assert.match(PRIMITIVES_USE.plan, /deletes a primitive's code or makes it obsolete, \{"id","retire":\{"reason"\}\}/);
  assert.match(PRIMITIVES_USE.plan, /check the retired list: if one had the same purpose, say in the plan why it is back/);
  const auth = { id: "auth", group: "net", name: "Auth", summary: "via the proxy", code: ["src/auth/"], docs: [], adrs: [] };

  const marked = markUpdates(
    [
      { ...auth, summary: "directly" },
      { id: "toast", group: "ui", groupName: "Interface", name: "Toast", summary: "errors", code: ["src/t.ts"], docs: [], adrs: [], update: true },
      { id: "cron", retire: { reason: "the queue runs jobs" } },
    ],
    [auth],
  );

  assert.deepEqual(marked.map((p) => "update" in p && p.update), [true, false, false], "Flowline decides, not the planner");
  assert.deepEqual(marked.map(catalogLine), [
    "update `auth`: Auth (net) · src/auth/: directly",
    "add `toast`: Toast (new group Interface) · src/t.ts: errors",
    "retire `cron`: the queue runs jobs",
  ]);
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
    "The plan edits .factory/docs/primitives.yaml, which a work item can't change (paths.protected). Drop that step; propose catalog, ADR or glossary changes as entries (newPrimitives, adrs, newTerms), or note them for the developer.";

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
      "1. Read .factory/docs/context.yaml, then src/a.ts: change the call.\n2. src/b.ts: match the `use` in .factory/docs/primitives.yaml.\nNot changed: .factory/docs/primitives.yaml (the developer updates its auth entry).",
      patterns,
    ),
    null,
  );
});

test("check docs: code, docs and adrs paths resolve, adrs are current ADR files, ids unique across live and retired; retired entries only parse", () => {
  const adrs = [
    { name: "0001-no-queue.md", text: "# 0001: No queue\n\n- **Status:** superseded by 0002\n" },
    { name: "0002-queue.md", text: "# 0002: Queue\n\n- **Status:** superseded by 0009\n" },
    { name: "0003-cron.md", text: "# 0003: Cron\n\n- **Status:** accepted\n" },
  ];

  const catalog = catalogOf(
    "  - id: queue\n    group: net\n    name: Queue\n    summary: s\n    code: [src/queue/, src/gone.ts]\n    docs: [docs/queue.md]\n    adrs: [.factory/docs/adrs/0003-cron.md, .factory/docs/adrs/0001-no-queue.md, docs/0003-cron.md, .factory/docs/adrs/0007-x.md]\n",
    entry("cron"),
  );

  const retired = `version: 1\nprimitives:\n${entry("cron", "    retired: 2026-12-05\n    item: 42\n    reason: r\n")}${entry("old", "    retired: 2026-12-05\n    item: 42\n    reason: r\n")}`;
  const real = new Set(["src/queue/", "src/cron/", "docs/queue.md", "docs/0003-cron.md", ".factory/docs/adrs/0001-no-queue.md", ".factory/docs/adrs/0003-cron.md"]);

  const context = `version: 1\nterms:\n${termEntry("basket", "")}  - id: cart\n    term: Cart\n    meaning: m\n    adrs: [.factory/docs/adrs/0001-no-queue.md]\n`;
  const retiredTerms = `version: 1\nterms:\n${termEntry("cart", "    retired: 2026-12-05\n    item: 42\n    reason: r\n")}`;

  assert.deepEqual(docsFindings({ primitives: catalog, retired, context, retiredTerms }, adrs, (p) => real.has(p)), [
    "queue: src/gone.ts does not exist",
    "queue: .factory/docs/adrs/0001-no-queue.md is superseded by 0002: link the current one",
    "queue: docs/0003-cron.md is not an ADR in .factory/docs/adrs",
    "queue: .factory/docs/adrs/0007-x.md does not exist",
    "cron is both live and retired, or retired twice: ids stay unique",
    "cart: .factory/docs/adrs/0001-no-queue.md is superseded by 0002: link the current one",
    "cart is both live and retired, or retired twice: ids stay unique",
    "0002-queue.md: superseded by 0009, which does not exist",
  ]);
  assert.deepEqual(docsFindings({}, [], () => false), [], "no catalog, no glossary, no ADRs: nothing to report");
  assert.match(docsFindings({ primitives: "- name: x" }, [], () => true)[0], /primitives\.yaml is invalid/);
  assert.match(docsFindings({ retired: "primitives: x" }, [], () => true)[0], /retired\/primitives\.yaml is invalid/);
  assert.match(docsFindings({ primitives: catalogOf(entry("q"), entry("q")) }, [], () => true)[0], /primitives\.yaml is invalid: id q is listed twice/);
  assert.match(docsFindings({ context: "- basket: x" }, [], () => true)[0], /context\.yaml is invalid/);
  assert.match(docsFindings({ retiredTerms: "terms: x" }, [], () => true)[0], /retired\/context\.yaml is invalid/);
  assert.deepEqual(
    docsFindings({}, [], (p) => p === ".factory/docs/context.md"),
    [".factory/docs/context.md is no longer read: convert it to .factory/docs/context.yaml (version: 1, terms with id, term, meaning, not?, adrs) and delete it"],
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

test("the tester's trial: failing on the base branch is right; passing is flagged; a broken check can't run; an unreported one throws", () => {
  const verdict = (checks?: Record<string, "pass" | "fail" | "error">) => ({ ref: "main", commit: "c", pass: false, detail: "D", ...(checks && { checks }) });

  assert.deepEqual(trialOf(verdict({ "7-x": "fail" }), "7-x"), { trial: "fails", detail: "D" });
  assert.deepEqual(trialOf(verdict({ "7-x": "pass" }), "7-x"), { trial: "passes", detail: "D" });
  assert.equal(trialOf(verdict({ "7-x": "error" }), "7-x").trial, "cannot-run");
  assert.throws(() => trialOf(verdict(), "7-x"), /did not report running 7-x: its checks section must run each \$CHECKS\/\*\/run/);
  assert.deepEqual(trialOf(new Error("sbx create failed"), "7-x"), { trial: "cannot-run", detail: "sbx create failed" });
  assert.equal(TRIAL_NOTES.passes, "already passes on the base branch — it does not test this change");
  assert.equal(checkHash({ b: "2", a: "1" }), checkHash({ a: "1", b: "2" }));
  assert.notEqual(checkHash({ run: "1" }), checkHash({ run: "2" }));
});

test("the tester sees the item's Why, Outcome and Acceptance only; the coder gets the assumptions in words", () => {
  const body = "### Why\n\nW\n\n### Outcome\n\nO\n\n### Acceptance\n\n- A\n\n### Implementation plan\n\n1. SECRET STEP\n\n### Lane\n\nfast lane";
  const prompt = testerPrompt({ number: "7", title: "T", body, url: "", author: "", comments: [] });

  assert.match(prompt, /## Why\nW[\s\S]*## Outcome\nO[\s\S]*## Acceptance\n- A/);
  assert.doesNotMatch(prompt, /SECRET STEP|Implementation plan/);
  assert.deepEqual(parseTester('x ```json\n{"assertions":["a"],"assumptions":["b",3],"covers":["web/**"]}\n```'), { assertions: ["a"], assumptions: ["b"], covers: ["web/**"] });
  assert.match(assumptionsSection(["A toggle labelled Dark mode on /settings"]), /you will not see it[\s\S]*- A toggle labelled Dark mode on \/settings/);
  assert.equal(assumptionsSection([]), "");
});

test("regression selection: a merged check runs when its covers match a changed file; runAllWhen runs every one", () => {
  const merged = {
    "10-page": coversOf("app/[id]/page.tsx\n\nweb/**\n"),
    "11-api": coversOf("server/api.ts\n"),
  };

  assert.deepEqual(selectRegression(merged, ["app/[id]/page.tsx"], []), { "10-page": "covers app/[id]/page.tsx" });
  assert.deepEqual(selectRegression(merged, ["web/a.css", "server/api.ts"], []), {
    "10-page": "covers web/a.css",
    "11-api": "covers server/api.ts",
  });
  assert.deepEqual(selectRegression(merged, ["README.md"], []), {});
  assert.deepEqual(Object.keys(selectRegression(merged, ["pnpm-lock.yaml"], ["**/pnpm-lock.yaml"])), ["10-page", "11-api"]);
});

test("PR body of a stack: each coder section lists the members, the facts combine theirs by member, it closes the stack's item and stays under GitHub's limit", async () => {
  const { prBody, addFriction } = await import("../src/rules.ts");
  const template = await readFile(new URL("../templates/pr.md", import.meta.url), "utf8");
  const issue = { number: "7", title: "Offers", body: "### Why\n\nRetyping\n\n### Outcome\n\nImported offers", url: "", author: "", comments: [] };

  const members = [
    { number: "8", title: "Database", byHand: true },
    { number: "9", title: "Read", url: "https://github.com/x/pull/3", summary: "Plan.", lowNotes: ["- low a.ts:1: n"], reliedOn: ["0002"] },
    { number: "10", title: "Review", written: { Summary: "Mine." }, friction: addFriction(null, { reported: [{ role: "coder", kind: "missing-doc", text: "t" }] }) },
  ];

  const body = prBody(template, { issue, stack: { members, acceptance: "Passed on abc." } });

  assert.match(body, /^## Intent\n\nImported offers\n\n## Why\n\nRetyping\n\n## Summary\n\n### 1\. #8 Database \(by hand\)\n\n### 2\. #9 Read\n\nhttps:\/\/github\.com\/x\/pull\/3\n\nPlan\.\n\n### 3\. #10 Review\n\nMine\.\n\n## Verification\n\nPassed on abc\.\n\n## Sensitive files\n\nNone\.\n\n## Low review notes\n\n\*\*#9 Read\*\*\n\n- low a\.ts:1: n\n\n## ADRs\n\n\*\*#9 Read\*\*\n\n- Relied on: 0002\n\n## Friction\n\n\*\*#10 Review\*\*\n\n- coder, missing-doc: t\n\nCloses #7\n\n/);

  const many = Array.from({ length: 300 }, (_, i) => ({ number: String(i), title: "T".repeat(200), url: "u", written: { Summary: "s".repeat(10_000) }, sensitive: ["f".repeat(500)] }));
  assert.ok(prBody(template, { issue, stack: { members: many, acceptance: "a".repeat(10_000) } }).length < 65_536);

  assert.match(prBody("{{issue}}", { issue, stack: { members, acceptance: "" } }), /^Closes #7\n\n## PRs\n\n### 1\. #8 Database \(by hand\)\n\n### 2\. #9 Read/, "a template without coder sections still lists the PRs");
});
