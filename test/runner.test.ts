import "./workflow-profile.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { z } from "zod";
import {
  alive,
  createRunner,
  libSqlStore,
  type Entry,
  type Run,
  type Step,
  type StepContext,
} from "../src/runner.ts";

const database = () =>
  `file:${join(mkdtempSync(join(tmpdir(), "runner-")), "factory.db")}`;

const schemas = {
  inputSchema: z.any(),
  outputSchema: z.any(),
  stateSchema: z.any(),
  resumeSchema: z.any(),
  suspendSchema: z.any(),
};

const fake = (id: string, run: (ctx: StepContext<any, any, any>) => Promise<unknown>): Step => ({
  id,
  ...schemas,
  run,
});

const entry = (step: string): Entry => ({ step, column: "Code", label: step });

/** first → (build: round)* → last, as steps/lane.yaml nests its loops. */
const FLOW = {
  lane: [
    entry("first"),
    { loop: "build", steps: [entry("round")] },
    entry("last"),
  ],
  stack: [],
};

const runnerOn = (url: string, steps: Step[]) =>
  createRunner(
    FLOW,
    { lane: new Map(steps.map((step) => [step.id, step])), stack: new Map() },
    libSqlStore(url),
  );

/** Suspends the first time it runs, then returns what the resume asked for. */
const askingRound = (seen: unknown[]) =>
  fake("round", async ({ inputData, resumeData, suspendData, suspend }) => {
    seen.push({ inputData, resumeData, suspendData });

    if (!resumeData)
      return suspend({ kind: "question", message: "Approve the round?" });

    return { approved: !!(resumeData as { approve?: boolean }).approve };
  });

const plain = (id: string, output: unknown) =>
  fake(id, async () => output);

test("a wait survives a new runner on the same database, and resumes with the answer and what it asked", async () => {
  const url = database();
  const seen: unknown[] = [];
  const steps = () => [plain("first", { round: 1 }), askingRound(seen), plain("last", { prUrl: "u" })];

  const waiting = await runnerOn(url, steps()).start("item-1", "lane", { issue: "1" }, { tries: 0 });

  assert.equal(waiting.status, "suspended");
  assert.deepEqual(waiting.waiting, {
    step: "round",
    payload: { kind: "question", message: "Approve the round?" },
  });
  assert.equal(alive(waiting.owner), false, "the owner is cleared while it waits");

  const after = await runnerOn(url, steps()).resume("item-1", { approve: true });

  assert.equal(after.status, "success");
  assert.deepEqual(after.result, { prUrl: "u" });
  assert.deepEqual(seen, [
    { inputData: { round: 1 }, resumeData: undefined, suspendData: undefined },
    {
      inputData: { round: 1 },
      resumeData: { approve: true },
      suspendData: { kind: "question", message: "Approve the round?" },
    },
  ]);
});

test("a loop goes round again on a false condition and leaves on a true one, each step's output the next one's input", async () => {
  const url = database();
  const carried: unknown[] = [];
  let approved = false;

  const round = fake("round", async ({ inputData }) => {
    carried.push(inputData);
    const output = { approved, round: (inputData as { round: number }).round + 1 };
    approved = true;
    return output;
  });

  const last = fake("last", async ({ inputData }) => {
    carried.push(inputData);
    return { prUrl: "u" };
  });

  const run = await runnerOn(url, [plain("first", { round: 1 }), round, last]).start(
    "item-2",
    "lane",
    {},
    {},
  );

  assert.equal(run.status, "success");
  assert.deepEqual(carried, [
    { round: 1 },
    { approved: false, round: 2 },
    { approved: true, round: 3 },
  ]);
});

test("the step log of one run is every boundary it crossed, in order", async () => {
  const url = database();
  const runner = runnerOn(url, [plain("first", { round: 1 }), askingRound([]), plain("last", { prUrl: "u" })]);

  await runner.start("item-3", "lane", {}, {});
  await runner.resume("item-3", { approve: false });
  await runner.resume("item-3", { approve: true });

  const log = await runner.store.log("item-3");

  assert.deepEqual(
    log.map((row) => [row.step, row.status]),
    [
      ["first", "started"],
      ["first", "done"],
      ["round", "started"],
      ["round", "waiting"],
      ["round", "resumed"],
      ["round", "done"],
      ["build", "loop-again"],
      ["round", "started"],
      ["round", "waiting"],
      ["round", "resumed"],
      ["round", "done"],
      ["build", "loop-done"],
      ["last", "started"],
      ["last", "done"],
    ],
  );
  assert.deepEqual(log[3].payload, { kind: "question", message: "Approve the round?" });
  assert.deepEqual(log[4].payload, { approve: false });
  assert.deepEqual(log[5].payload, { approved: false });
  assert.deepEqual(log.at(-1)!.payload, { prUrl: "u" });
  assert.ok(log.every((row) => row.at > 0 && row.runId === "item-3"));
});

/** A process that died mid-step leaves the run `running` with nothing driving it. */
const crashedRun = async (url: string, run: Run) => {
  const store = libSqlStore(url);
  await store.save({
    ...run,
    status: "running",
    owner: { pid: 4182, host: "laptop", since: 1, beat: 1 },
  });
};

test("a run left running by an owner that is not alive is taken over by restart, which finishes it", async () => {
  const url = database();
  const ran: string[] = [];

  const steps = [
    plain("first", { round: 1 }),
    fake("round", async ({ inputData, resumeData, suspendData }) => {
      ran.push(`round ${JSON.stringify({ resumeData, suspendData })}`);
      return { approved: true, round: (inputData as { round: number }).round };
    }),
    plain("last", { prUrl: "u" }),
  ];

  const runner = runnerOn(url, steps);
  const waiting = await runnerOn(url, [steps[0], askingRound([]), steps[2]]).start("item-4", "lane", {}, {});

  assert.equal(waiting.status, "suspended");
  await crashedRun(url, { ...waiting, waiting: undefined });

  const stopped = (await runner.store.load("item-4"))!;
  assert.equal(stopped.status, "running");
  assert.equal(alive(stopped.owner), false);

  const after = await runner.restart("item-4");

  assert.equal(after.status, "success");
  assert.deepEqual(ran, ['round {}'], "the step starts over, with no answer and no earlier wait");
  assert.deepEqual(
    (await runner.store.log("item-4")).slice(-5).map((row) => [row.step, row.status]),
    [
      ["round", "started"],
      ["round", "done"],
      ["build", "loop-done"],
      ["last", "started"],
      ["last", "done"],
    ],
  );
});

test("start, resume and restart are refused while the owner is alive", async () => {
  const url = database();
  const runner = runnerOn(url, [plain("first", {}), plain("round", { approved: true }), plain("last", {})]);
  const owner = { pid: 4182, host: "laptop", since: Date.now(), beat: Date.now() };

  const live: Run = {
    runId: "item-12",
    workflow: "lane",
    status: "running",
    input: {},
    state: {},
    at: [1, 0],
    carry: {},
    owner,
  };

  await libSqlStore(url).save(live);
  const refused = /Work item 12 is running in process 4182 on laptop since /;

  await assert.rejects(runner.start("item-12", "lane", {}, {}), refused);
  await assert.rejects(runner.restart("item-12"), refused);

  await libSqlStore(url).save({
    ...live,
    status: "suspended",
    waiting: { step: "round", payload: { kind: "question", message: "m" } },
  });
  await assert.rejects(runner.resume("item-12", { approve: true }), refused);

  const still = (await runner.store.load("item-12"))!;
  assert.equal(still.status, "suspended", "nothing touched the run");
});

test("forget removes the run and its step log", async () => {
  const url = database();
  const runner = runnerOn(url, [plain("first", { round: 1 }), askingRound([]), plain("last", { prUrl: "u" })]);

  await runner.start("item-5", "lane", {}, {});
  assert.ok((await runner.store.log("item-5")).length > 0);

  await runner.store.remove("item-5");

  assert.equal(await runner.store.load("item-5"), null);
  assert.deepEqual(await runner.store.log("item-5"), []);
});
