import "./workflow-profile.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GENERIC_WAITS, readSteps, STEP_FILES, stepOf, WAITS } from "../src/board.ts";
import { installRoot } from "../src/config.ts";

const BEFORE_STEPS = {
  intake: { column: "Plan", label: "Reading the issue" },
  provision: { column: "Plan", label: "Setting up the worktree and sandbox" },
  plan: { column: "Plan", label: "Planning" },
  implement: { column: "Code", label: "Coding" },
  test: { column: "Tests", label: "Running checks and tests" },
  review: { column: "Review", label: "Reviewing" },
  outcome: { column: "Your OK", label: "Checking the change" },
  prepare: { column: "UAT", label: "Pushing the branch" },
  uat: { column: "UAT", label: "Running UAT" },
  "draft-pr": { column: "Draft PR", label: "Opening the draft PR" },
  stack: { column: "Stacks", label: "Working…" },
};

const BEFORE_WAITS = {
  plan: { ask: "Agree a plan" },
  "plan-approval": { ask: "Approve the plan" },
  "outcome-approval": { ask: "Approve the change" },
  design: { ask: "Agree the design" },
  "design-approval": { ask: "Approve the design" },
  "by-hand": { ask: "Do a step by hand" },
  "size-limit": { ask: "Decide on the PR's size" },
  "check-failed": { ask: "Fix the code or the check" },
  "check-approval": { ask: "Approve the revised check" },
  "final-failed": { ask: "The final check failed" },
  paused: { stuck: "Paused" },
  error: { stuck: "A step failed" },
  changed: { stuck: "Files changed after testing" },
  "no-change": { stuck: "The coder changed nothing" },
  "cycle-limit": { stuck: "Too many build rounds" },
  findings: { stuck: "Couldn't read the review" },
  "member-running": {},
  stacked: {},
};

test("every step's column and label and every wait's text are what the board and MCP showed before", () => {
  for (const [id, before] of Object.entries(BEFORE_STEPS)) {
    const step = stepOf(id);
    assert.deepEqual({ column: step.column, label: step.label }, before, id);
  }

  assert.equal(stepOf("no-such-step").id, "intake");
  assert.equal(stepOf(undefined).id, "intake");
  assert.deepEqual(WAITS, BEFORE_WAITS);
});

const SOURCES = ["fast-lane.ts", "stack.ts"].map((name) => join(installRoot, "src", name));

test("every wait kind the workflows raise is described in a step file or in the board's generic waits", async () => {
  const raised = new Set<string>();

  for (const source of SOURCES)
    for (const [, kind] of (await readFile(source, "utf8")).matchAll(/\bkind: "([a-z-]+)"/g)) raised.add(kind);

  const described = new Set([
    ...STEP_FILES.flatMap((step) => Object.keys(step.waits ?? {})),
    ...Object.keys(GENERIC_WAITS),
  ]);

  assert.ok(raised.size > 10);
  assert.deepEqual([...raised].filter((kind) => !described.has(kind)), []);
  assert.deepEqual([...described].filter((kind) => !raised.has(kind)), []);
});

test("every fast-lane step has a step file, and the stack workflow has one", async () => {
  const source = await readFile(SOURCES[0], "utf8");
  const run = [...source.matchAll(/laneStep\(\s*"([a-z-]+)"/g)].map(([, id]) => id);
  const files = STEP_FILES.map((step) => step.id);

  assert.ok(run.length > 5);
  assert.deepEqual(run.filter((id) => !files.includes(id)), []);
  assert.match(await readFile(SOURCES[1], "utf8"), /createWorkflow\(\{\s*id: "stack"/);
  assert.ok(files.includes("stack"));
});

const failing = async (text: string, problem: RegExp) => {
  const dir = await mkdtemp(join(tmpdir(), "steps-"));

  try {
    await writeFile(join(dir, "fine.yaml"), "id: fine\ncolumn: Code\nlabel: Fine\n");
    await writeFile(join(dir, "broken.yaml"), text);
    assert.throws(() => readSteps(dir), (error: Error) => /broken\.yaml: /.test(error.message) && problem.test(error.message));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test("a step file with an unknown column, a wait with both or neither of ask and stuck, or no label fails naming the file", async () => {
  await failing("id: broken\ncolumn: Coding\nlabel: Coding\n", /column: "Coding" is not a board column \(Items, Stacks, Plan, Code/);
  await failing(
    "id: broken\ncolumn: Code\nlabel: Coding\nwaits:\n  both:\n    ask: A\n    stuck: B\n",
    /waits\.both: a wait needs exactly one of ask or stuck/,
  );
  await failing(
    "id: broken\ncolumn: Code\nlabel: Coding\nwaits:\n  neither: {}\n",
    /waits\.neither: a wait needs exactly one of ask or stuck/,
  );
  await failing("id: broken\ncolumn: Code\n", /label: /);
  await failing("id: broken\ncolumn: [Code\n", /not YAML/);
});
