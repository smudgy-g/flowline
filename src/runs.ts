// Starting, reading and resuming runs: fast-lane tasks and stacks. The `fx` CLI, the board and the tests go through here.
import {
  createFastLane,
  initialState,
  type LaneState,
  type Ops,
} from "./fast-lane.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { config, stateRoot } from "./config.ts";
import { WORKFLOW_STEPS } from "./board.ts";
import { alive, createRunner, libSqlStore, type Workflow } from "./runner.ts";
import {
  createStack,
  initialStackState,
  type Members,
  type StackOps,
  type StackState,
} from "./stack.ts";

const noStackOps = new Proxy({} as StackOps, {
  get: () => async () => {
    throw new Error("This factory has no stack ops");
  },
});

export function createFactory(
  ops: Ops,
  databaseUrl: string,
  stackOps: StackOps = noStackOps,
) {
  // A stack's members are fast-lane runs in this same factory, which exists once the constructor returns.
  const self: { factory?: any } = {};

  const members: Members = {
    start: (issue: string, base: string): Promise<unknown> =>
      start(self.factory, issue, base),
    has: async (issue: string): Promise<boolean> =>
      !!(await self.factory.runner.store.load(runIdFor(issue))),
  };

  const runner = createRunner(
    WORKFLOW_STEPS,
    { lane: createFastLane(ops), stack: createStack(stackOps, members) },
    libSqlStore(databaseUrl),
  );

  self.factory = { runner };
  return self.factory as { runner: typeof runner };
}

export type Factory = ReturnType<typeof createFactory>;

/** One run per work item (task or stack), so a second start for the same item is refused. */
export const runIdFor = (issue: string) => `item-${issue}`;

/**
 * `step` is the step running, waiting or failed (or the last one to finish), and `since` when it started or
 * began waiting.
 */
export type RunView = {
  runId: string;
  workflow: Workflow;
  status: string;
  step?: string;
  since?: number;
  waiting?: {
    step: string;
    kind: string;
    message: string;
    [key: string]: unknown;
  };
  error?: string;
  prUrl?: string;
};

export async function view(
  factory: Factory,
  runId: string,
): Promise<RunView | null> {
  const run = await factory.runner.store.load(runId);

  if (!run) return null;

  const log = await factory.runner.store.log(runId);

  const last = log
    .filter((row) => ["started", "waiting", "resumed"].includes(row.status))
    .at(-1);

  const crashed = run.status === "running" && !alive(run.owner);

  const error = crashed
    ? `The process running ${last?.step ?? "it"} stopped (process ${run.owner?.pid}). Restart takes it over.`
    : run.error;

  return {
    runId,
    workflow: run.workflow,
    status: crashed ? "crashed" : run.status,
    ...(last ? { step: last.step, since: last.at } : {}),
    ...(run.waiting
      ? { waiting: { step: run.waiting.step, ...run.waiting.payload } }
      : {}),
    ...(error ? { error } : {}),
    ...((run.result as { prUrl?: string } | undefined)?.prUrl
      ? { prUrl: (run.result as { prUrl: string }).prUrl }
      : {}),
  };
}

async function stateOf(factory: Factory, runId: string, workflow: Workflow) {
  const run = await factory.runner.store.load(runId);
  return run && run.workflow === workflow ? run.state : null;
}

/** The lane's own state (issue, plan, worktree, cycles, review notes, UAT report) as last saved. */
export async function laneState(
  factory: Factory,
  runId: string,
): Promise<LaneState | null> {
  return stateOf(factory, runId, "lane") as Promise<LaneState | null>;
}

/** A stack's own state (issue, branch, members, design, current member). */
export async function stackState(
  factory: Factory,
  runId: string,
): Promise<StackState | null> {
  return stateOf(factory, runId, "stack") as Promise<StackState | null>;
}

/** Forgets a run and its step log: the board stops showing it. The tracker's item and delivered change are the record. */
export async function forget(factory: Factory, runId: string): Promise<void> {
  await factory.runner.store.remove(runId);
}

export async function list(factory: Factory): Promise<RunView[]> {
  const runs = await factory.runner.store.list();
  const views = await Promise.all(runs.map((run) => view(factory, run.runId)));
  return views.filter((v): v is RunView => v !== null);
}

/** Runs until the lane waits for someone or finishes. */
/**
 * Run state belongs to one repo and one tracker: ids from another would collide with these worktrees, sandboxes
 * and run ids. Recorded on first use, checked on every start.
 */
export async function checkOwner(): Promise<void> {
  const file = `${stateRoot}/owner.json`;

  const owner = {
    repo: config.repo,
    tracker: config.tracker.command.join(" "),
  };

  const recorded = await readFile(file, "utf8").then(JSON.parse, () => null);

  if (!recorded) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(owner));
    return;
  }

  if (recorded.repo !== owner.repo || recorded.tracker !== owner.tracker)
    throw new Error(
      `This state belongs to ${recorded.repo} via ${recorded.tracker}. Clear ${stateRoot}/ to start over; this deletes its runs.`,
    );
}

export async function start(
  factory: Factory,
  issue: string,
  base = config.base,
): Promise<RunView> {
  await checkOwner();
  const runId = runIdFor(issue);

  if (await view(factory, runId))
    throw new Error(`Work item ${issue} already has a run (${runId})`);

  await factory.runner.start(
    runId,
    "lane",
    { issue, base },
    initialState(),
  );
  return (await view(factory, runId))!;
}

/**
 * Starts a stack for a Factory stack issue; runs until it waits for the design. `splitPlan`: the item was split at
 * its plan approval, and that plan is the design; `check`, the item's check approved with it, is the stack's own.
 */
export async function startStack(
  factory: Factory,
  issue: string,
  splitPlan?: string,
  check?: StackState["check"],
): Promise<RunView> {
  await checkOwner();
  const runId = runIdFor(issue);

  if (await view(factory, runId))
    throw new Error(`Work item ${issue} already has a run (${runId})`);

  await factory.runner.start(runId, "stack", { issue }, {
    ...initialStackState(),
    ...(splitPlan && { splitPlan }),
    ...(check ? { check } : {}),
  });
  return (await view(factory, runId))!;
}

export type ResumeData = {
  retry?: boolean;
  note?: string;
  proceed?: boolean;
  baseline?: string;
  plan?: { summary: string; tests: string };
  /** With plan: the developer's own agent wrote it. */
  agent?: boolean;
  /** With the agent's plan: ADR drafts, catalog and glossary changes replacing the earlier plan's ([] drops them). */
  adrs?: string[];
  primitives?: unknown[];
  terms?: unknown[];
  approve?: boolean;
  reject?: string;
  findings?: unknown[];
  design?: string;
  split?: string[];
  useProposed?: boolean;
  to?: "planner" | "tester" | "both";
  fix?: "code" | "check";
  checkFiles?: Record<string, string>;
  /** After a failed final check of a stack: append a member scoped to the failure. */
  fixPr?: boolean;
};

export async function resume(
  factory: Factory,
  runId: string,
  data: ResumeData,
): Promise<RunView> {
  const current = await view(factory, runId);

  if (!current?.waiting)
    throw new Error(
      `${runId} is not waiting (status: ${current?.status ?? "unknown"})`,
    );

  await factory.runner.resume(runId, data);
  const after = (await view(factory, runId))!;

  // A task split into a stack at its plan approval: the stack's run takes over the item.
  if (after.waiting?.kind === "stacked") {
    await forget(factory, runId);
    return startStack(
      factory,
      String(after.waiting.issue),
      String(after.waiting.design),
      after.waiting.check as StackState["check"],
    );
  }

  return after;
}

/** Runs a pause stopped that may go on now: `target` (a run id, or every run for 'all') and no longer paused. */
export async function resumable(
  factory: Factory,
  target: string,
  paused: (runId: string) => Promise<boolean>,
): Promise<string[]> {
  const ids: string[] = [];
  for (const v of await list(factory))
    if (
      v.waiting?.kind === "paused" &&
      (target === "all" || v.runId === target) &&
      !(await paused(v.runId))
    )
      ids.push(v.runId);
  return ids;
}

/** Continues a run whose process died mid-step (view status 'crashed'). */
export async function restart(
  factory: Factory,
  runId: string,
): Promise<RunView> {
  await factory.runner.restart(runId);
  return (await view(factory, runId))!;
}
