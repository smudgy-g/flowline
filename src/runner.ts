import { createClient } from "@libsql/client";
import { hostname } from "node:os";
import type { Entry } from "./board.ts";

export type { Entry };

export type Workflow = "lane" | "stack";

export type Waiting = { kind: string; message: string; [key: string]: unknown };

export type Owner = { pid: number; host: string; since: number; beat: number };

export type Run = {
  runId: string;
  workflow: Workflow;
  status: "running" | "suspended" | "success" | "failed";
  input: unknown;
  state: unknown;
  at: number[];
  carry: unknown;
  waiting?: { step: string; payload: Waiting };
  result?: unknown;
  error?: string;
  owner?: Owner;
};

export type Boundary = {
  runId: string;
  step: string;
  status:
    | "started"
    | "waiting"
    | "resumed"
    | "done"
    | "failed"
    | "loop-again"
    | "loop-done";
  at: number;
  payload?: unknown;
};

export interface RunStore {
  load(runId: string): Promise<Run | null>;
  list(): Promise<Run[]>;
  save(run: Run, boundary?: Boundary): Promise<void>;
  log(runId: string): Promise<Boundary[]>;
  remove(runId: string): Promise<void>;
}

export type StepContext<I = unknown, S = unknown, R = unknown> = {
  runId: string;
  inputData: I;
  state: S;
  setState(state: S): Promise<void>;
  resumeData?: R;
  suspendData?: Waiting;
  suspend(payload: Waiting): Promise<any>;
};

type Schema = { parse(value: unknown): unknown };

export type Step = {
  id: string;
  inputSchema: Schema;
  outputSchema: Schema;
  stateSchema: Schema;
  resumeSchema: Schema;
  suspendSchema: Schema;
  run(ctx: StepContext<any, any, any>): Promise<unknown>;
};

export const LOOP_CONDITIONS: Record<string, (output: unknown) => boolean> = {
  build: (output) => !!(output as { approved?: boolean } | null)?.approved,
  delivery: (output) => !!(output as { accepted?: boolean } | null)?.accepted,
};

export const BEAT = 10_000;
export const ALIVE = 30_000;

export const alive = (owner?: Owner) => !!owner && Date.now() - owner.beat < ALIVE;

export function libSqlStore(url: string): RunStore {
  const client = createClient({ url, timeout: 5_000 });
  let ready: Promise<unknown> | undefined;

  const tables = () =>
    (ready ??= client.batch(
      [
        "CREATE TABLE IF NOT EXISTS runs (run_id TEXT PRIMARY KEY, workflow TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL, updated_at INTEGER NOT NULL)",
        "CREATE TABLE IF NOT EXISTS step_log (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, step TEXT NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL, payload TEXT)",
        "CREATE INDEX IF NOT EXISTS step_log_run ON step_log (run_id, id)",
      ],
      "write",
    ));

  const asRun = (row: Record<string, unknown>): Run => ({
    ...JSON.parse(String(row.body)),
    runId: String(row.run_id),
    workflow: String(row.workflow) as Workflow,
    status: String(row.status) as Run["status"],
  });

  const rowOf = (run: Run) => {
    const { runId, workflow, status, ...body } = run;

    return {
      sql: "INSERT INTO runs (run_id, workflow, status, body, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(run_id) DO UPDATE SET workflow = excluded.workflow, status = excluded.status, body = excluded.body, updated_at = excluded.updated_at",
      args: [runId, workflow, status, JSON.stringify(body), Date.now()],
    };
  };

  const rowOfBoundary = (boundary: Boundary) => ({
    sql: "INSERT INTO step_log (run_id, step, status, at, payload) VALUES (?, ?, ?, ?, ?)",
    args: [
      boundary.runId,
      boundary.step,
      boundary.status,
      boundary.at,
      boundary.payload === undefined ? null : JSON.stringify(boundary.payload),
    ],
  });

  return {
    async load(runId) {
      await tables();

      const { rows } = await client.execute({
        sql: "SELECT run_id, workflow, status, body FROM runs WHERE run_id = ?",
        args: [runId],
      });

      return rows.length ? asRun(rows[0] as unknown as Record<string, unknown>) : null;
    },

    async list() {
      await tables();

      const { rows } = await client.execute(
        "SELECT run_id, workflow, status, body FROM runs ORDER BY updated_at",
      );

      return rows.map((row) => asRun(row as unknown as Record<string, unknown>));
    },

    async save(run, boundary) {
      await tables();

      if (boundary) await client.batch([rowOf(run), rowOfBoundary(boundary)], "write");
      else await client.execute(rowOf(run));
    },

    async log(runId) {
      await tables();

      const { rows } = await client.execute({
        sql: "SELECT step, status, at, payload FROM step_log WHERE run_id = ? ORDER BY id",
        args: [runId],
      });

      return rows.map((row) => {
        const payload = row.payload as string | null;

        return {
          runId,
          step: String(row.step),
          status: String(row.status) as Boundary["status"],
          at: Number(row.at),
          ...(payload === null ? {} : { payload: JSON.parse(payload) }),
        };
      });
    },

    async remove(runId) {
      await tables();
      await client.batch(
        [
          { sql: "DELETE FROM runs WHERE run_id = ?", args: [runId] },
          { sql: "DELETE FROM step_log WHERE run_id = ?", args: [runId] },
        ],
        "write",
      );
    },
  };
}

const loopNames = (entries: Entry[]): string[] =>
  entries.flatMap((entry) =>
    "loop" in entry ? [entry.loop, ...loopNames(entry.steps)] : [],
  );

const entryAt = (entries: Entry[], at: number[]): Entry | undefined => {
  let list = entries;
  let entry: Entry | undefined;

  for (const index of at) {
    entry = list[index];

    if (!entry) return undefined;

    list = "loop" in entry ? entry.steps : [];
  }

  return entry;
};

const listAt = (entries: Entry[], at: number[]): Entry[] => {
  let list = entries;

  for (const index of at.slice(0, -1)) {
    const entry = list[index];
    list = entry && "loop" in entry ? entry.steps : [];
  }

  return list;
};

function advance(entries: Entry[], at: number[], output: unknown) {
  const loops: Array<{ name: string; again: boolean }> = [];
  let position = at;

  for (;;) {
    const next = position.at(-1)! + 1;

    if (next < listAt(entries, position).length)
      return { at: [...position.slice(0, -1), next], loops, done: false };

    if (position.length === 1) return { at: position, loops, done: true };

    const parent = position.slice(0, -1);
    const loop = entryAt(entries, parent) as { loop: string };
    const again = !LOOP_CONDITIONS[loop.loop](output);
    loops.push({ name: loop.loop, again });

    if (again) return { at: [...parent, 0], loops, done: false };

    position = parent;
  }
}

export function createRunner(
  flow: Record<Workflow, Entry[]>,
  steps: Record<Workflow, Map<string, Step>>,
  store: RunStore,
) {
  for (const [workflow, entries] of Object.entries(flow))
    for (const loop of loopNames(entries))
      if (!LOOP_CONDITIONS[loop])
        throw new Error(
          `steps/${workflow}.yaml: the loop ${loop} has no condition in the runner`,
        );

  const refuseOwner = (run: Run) => {
    if (!alive(run.owner)) return;

    const owner = run.owner!;

    throw new Error(
      `Work item ${run.runId.replace(/^item-/, "")} is running in process ${owner.pid} on ${owner.host} since ${new Date(owner.since).toLocaleString()}`,
    );
  };

  const claimed = async (
    run: Run,
    step: string,
    status: "started" | "resumed",
    payload?: unknown,
  ): Promise<Run> => {
    const now = Date.now();

    const claim: Run = {
      ...run,
      status: "running",
      owner: {
        pid: process.pid,
        host: hostname(),
        since: run.owner?.since ?? now,
        beat: now,
      },
    };

    await store.save(claim, { runId: run.runId, step, status, at: now, payload });
    return claim;
  };

  const execute = async (
    run: Run,
    step: Step,
    resumeData?: unknown,
    suspendData?: Waiting,
  ): Promise<Run> => {
    let current = run;
    let waiting: Waiting | undefined;

    const heartbeat = setInterval(() => {
      current = { ...current, owner: { ...current.owner!, beat: Date.now() } };
      store.save(current).catch(() => {});
    }, BEAT);

    heartbeat.unref();

    const row = (status: Boundary["status"], payload?: unknown): Boundary => ({
      runId: run.runId,
      step: step.id,
      status,
      at: Date.now(),
      ...(payload === undefined ? {} : { payload }),
    });

    try {
      const output = await step.run({
        runId: run.runId,
        inputData: step.inputSchema.parse(run.carry),
        state: current.state,
        setState: async (state: unknown) => {
          current = { ...current, state: step.stateSchema.parse(state) };
          await store.save(current);
        },
        resumeData,
        suspendData,
        suspend: async (payload: Waiting) => {
          waiting = step.suspendSchema.parse(payload) as Waiting;
          return undefined;
        },
      });

      if (waiting) {
        const stopped: Run = {
          ...current,
          status: "suspended",
          waiting: { step: step.id, payload: waiting },
          owner: undefined,
        };

        current = stopped;
        await store.save(stopped, row("waiting", waiting));
        return stopped;
      }

      const result = step.outputSchema.parse(output);
      const moved = advance(flow[run.workflow], current.at, result);

      const next: Run = moved.done
        ? {
            ...current,
            status: "success",
            carry: result,
            result,
            waiting: undefined,
            owner: undefined,
          }
        : { ...current, at: moved.at, carry: result, waiting: undefined };

      current = next;
      await store.save(next, row("done", result));

      for (const loop of moved.loops)
        await store.save(next, {
          runId: run.runId,
          step: loop.name,
          status: loop.again ? "loop-again" : "loop-done",
          at: Date.now(),
        });

      return next;
    } catch (error) {
      const message = (error as Error).message;

      const failed: Run = {
        ...current,
        status: "failed",
        error: message,
        owner: undefined,
      };

      current = failed;
      await store.save(failed, row("failed", message));
      return failed;
    } finally {
      clearInterval(heartbeat);
    }
  };

  const stepAt = (run: Run) => {
    let at = run.at;
    let entry = entryAt(flow[run.workflow], at);

    while (entry && "loop" in entry) {
      at = [...at, 0];
      entry = entryAt(flow[run.workflow], at);
    }

    if (!entry)
      throw new Error(`${run.runId}: no entry at ${at.join(".")} of ${run.workflow}`);

    const step = steps[run.workflow].get(entry.step);

    if (!step)
      throw new Error(`steps/${run.workflow}.yaml: no step ${entry.step} in the code`);

    return { at, step };
  };

  const drive = async (run: Run): Promise<Run> => {
    let current = run;

    while (current.status === "running") {
      const { at, step } = stepAt(current);
      current = await claimed({ ...current, at }, step.id, "started");
      current = await execute(current, step);
    }

    return current;
  };

  return {
    store,

    async start(
      runId: string,
      workflow: Workflow,
      input: unknown,
      state: unknown,
    ): Promise<Run> {
      const existing = await store.load(runId);

      if (existing) refuseOwner(existing);

      return drive({
        runId,
        workflow,
        status: "running",
        input,
        state,
        at: [0],
        carry: input,
      });
    },

    async resume(runId: string, data: unknown): Promise<Run> {
      const run = await store.load(runId);

      if (!run?.waiting || run.status !== "suspended")
        throw new Error(`${runId} is not waiting (status: ${run?.status ?? "unknown"})`);

      refuseOwner(run);
      const step = stepAt(run).step;
      const resumeData = step.resumeSchema.parse(data);
      const suspendData = run.waiting.payload;

      const claim = await claimed(
        { ...run, waiting: undefined },
        step.id,
        "resumed",
        resumeData,
      );

      return drive(await execute(claim, step, resumeData, suspendData));
    },

    async restart(runId: string): Promise<Run> {
      const run = await store.load(runId);

      if (!run) throw new Error(`No run ${runId}`);

      refuseOwner(run);

      if (run.status !== "running")
        throw new Error(
          `${runId} did not stop mid-step (status: ${run.status}); Retry is what continues it`,
        );

      return drive({ ...run, owner: undefined });
    },
  };
}

export type Runner = ReturnType<typeof createRunner>;
