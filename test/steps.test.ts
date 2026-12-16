import "./workflow-profile.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  GENERIC_WAITS,
  readSteps,
  stepOf,
  stepsOf,
  WAITS,
  WORKFLOW_STEPS,
} from "../src/board.ts";
import { createFastLane, type Ops } from "../src/fast-lane.ts";
import { createRunner, libSqlStore, LOOP_CONDITIONS } from "../src/runner.ts";
import { createStack, type Members, type StackOps } from "../src/stack.ts";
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
    const step = stepOf("lane", id);
    assert.deepEqual({ column: step.column, label: step.label }, before, id);
  }

  for (const step of stepsOf(WORKFLOW_STEPS.stack))
    assert.deepEqual({ column: step.column, label: step.label }, { column: "Stacks", label: "Working…" }, step.step);

  assert.equal(stepOf("lane", "no-such-step").step, "intake");
  assert.equal(stepOf("lane", undefined).step, "intake");
  assert.equal(stepOf("stack", undefined).step, "intake");
  assert.deepEqual(WAITS, BEFORE_WAITS);
});

const noOps = new Proxy({} as Ops & StackOps & Members, {
  get: () => async () => {
    throw new Error("not called");
  },
});

const IN_CODE = {
  lane: createFastLane(noOps),
  stack: createStack(noOps, noOps),
};

test("every step in a workflow file is a step in code, and every step in code is in its file", () => {
  for (const workflow of ["lane", "stack"] as const) {
    const inFile = stepsOf(WORKFLOW_STEPS[workflow]).map((step) => step.step);

    assert.deepEqual(
      inFile.filter((id) => !IN_CODE[workflow].has(id)),
      [],
      `steps/${workflow}.yaml names a step the code does not have`,
    );
    assert.deepEqual(
      [...IN_CODE[workflow].keys()].filter((id) => !inFile.includes(id)),
      [],
      `a step in code is in no entry of steps/${workflow}.yaml`,
    );
  }
});

test("every loop in the workflow files has a stop condition in the runner", () => {
  const loops = (entries: unknown[]): string[] =>
    entries.flatMap((entry: any) =>
      "loop" in entry ? [entry.loop, ...loops(entry.steps)] : [],
    );

  const named = [...loops(WORKFLOW_STEPS.lane), ...loops(WORKFLOW_STEPS.stack)];

  assert.deepEqual(named, ["delivery", "build"]);
  assert.deepEqual(
    named.filter((loop) => !LOOP_CONDITIONS[loop]),
    [],
  );
  assert.equal(LOOP_CONDITIONS.build({ approved: true }), true);
  assert.equal(LOOP_CONDITIONS.delivery({ accepted: false }), false);
});

const SOURCES = { lane: "fast-lane.ts", stack: "stack.ts" } as const;

/** The wait kinds each step raises: the source between one laneStep("id", …) and the next. */
async function raised(workflow: "lane" | "stack") {
  const source = await readFile(join(installRoot, "src", SOURCES[workflow]), "utf8");
  const marks = [...source.matchAll(/laneStep\(\s*"([a-z-]+)"/g)];

  const kindsIn = (text: string) =>
    [...text.matchAll(/\bkind: "([a-z-]+)"/g)].map(([, kind]) => kind);

  const byStep = new Map<string, string[]>([
    ["(outside every step)", kindsIn(source.slice(0, marks[0].index))],
  ]);

  for (const [index, mark] of marks.entries())
    byStep.set(
      mark[1],
      kindsIn(source.slice(mark.index, marks[index + 1]?.index)),
    );

  return byStep;
}

test("every wait kind a step raises is in that step's waits, or is one the board describes for every step", async () => {
  const all = new Set<string>();

  for (const workflow of ["lane", "stack"] as const) {
    const described = new Map(
      stepsOf(WORKFLOW_STEPS[workflow]).map((step) => [
        step.step,
        Object.keys(step.waits ?? {}),
      ]),
    );

    const byStep = await raised(workflow);

    for (const [step, kinds] of byStep) {
      for (const kind of kinds) all.add(kind);

      assert.deepEqual(
        kinds.filter(
          (kind) => !GENERIC_WAITS[kind] && !described.get(step)?.includes(kind),
        ),
        [],
        `${step} raises a wait neither steps/${workflow}.yaml nor GENERIC_WAITS describes`,
      );
    }

    for (const [step, kinds] of described)
      assert.deepEqual(
        kinds.filter((kind) => !(byStep.get(step) ?? []).includes(kind)),
        [],
        `steps/${workflow}.yaml describes a wait ${step} never raises`,
      );
  }

  assert.ok(all.size > 10);
  assert.deepEqual([...Object.keys(WAITS)].filter((kind) => !all.has(kind)), []);
});

const failing = async (lane: string, problem: RegExp) => {
  const dir = await mkdtemp(join(tmpdir(), "steps-"));

  try {
    await writeFile(join(dir, "stack.yaml"), "steps:\n  - step: fine\n    column: Stacks\n    label: Fine\n");
    await writeFile(join(dir, "lane.yaml"), lane);
    assert.throws(
      () => readSteps(dir),
      (error: Error) =>
        /lane\.yaml: /.test(error.message) && problem.test(error.message),
      lane,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const entry = (lines: string) => `steps:\n  - step: one\n    column: Code\n    label: One\n${lines}`;

test("a malformed workflow file is refused, naming the file and the problem", async () => {
  await failing(
    "steps:\n  - step: broken\n    column: Coding\n    label: Coding\n",
    /"Coding" is not a board column \(Items, Stacks, Plan, Code/,
  );
  await failing(
    "steps:\n  - step: broken\n    column: Code\n    label: Coding\n    waits:\n      both:\n        ask: A\n        stuck: B\n",
    /a wait needs exactly one of ask or stuck/,
  );
  await failing(
    "steps:\n  - step: broken\n    column: Code\n    label: Coding\n    waits:\n      neither: {}\n",
    /a wait needs exactly one of ask or stuck/,
  );
  await failing("steps:\n  - step: broken\n    column: Code\n", /label/);
  await failing("steps:\n  - step: broken\n    column: [Code\n", /not YAML/);
  await failing(
    "steps:\n  - step: broken\n    column: Code\n    label: Coding\n    colour: red\n",
    /colour/,
  );
  await failing(entry("  - step: one\n    column: Code\n    label: Again\n"), /the step one is in the file twice/);
  await failing(
    entry("  - loop: build\n    steps:\n      - loop: build\n        steps:\n          - step: two\n            column: Code\n            label: Two\n"),
    /the loop build is in the file twice/,
  );
  await failing(entry("  - loop: build\n    steps: []\n"), /steps/);
  await failing("steps: []\n", /steps/);
});

test("a loop no condition in the runner knows is refused when the factory is built", () => {
  assert.throws(
    () =>
      createRunner(
        {
          lane: [{ loop: "polish", steps: [{ step: "one", column: "Code", label: "One" }] }],
          stack: [],
        },
        { lane: new Map(), stack: new Map() },
        libSqlStore(":memory:"),
      ),
    /steps\/lane\.yaml: the loop polish has no condition in the runner/,
  );
});
