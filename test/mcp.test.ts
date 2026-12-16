import "./workflow-profile.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

// The project's base branch holds one ADR, a catalog, a glossary and what each retired.
const root = process.env.FACTORY_PROJECT!;

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root });

await mkdir(join(root, ".factory/docs/adrs"), { recursive: true });
await writeFile(join(root, ".factory/docs/adrs/0001-no-orm.md"), "# 0001: No ORM\n\n- **Status:** accepted\n\nPlain SQL.\n");
await writeFile(
  join(root, ".factory/docs/primitives.yaml"),
  "version: 1\ngroups:\n  - id: data\n    name: Data\nprimitives:\n  - id: db\n    group: data\n    name: Database\n    summary: every query\n    code: [src/db/]\n    adrs: []\n",
);
await mkdir(join(root, ".factory/docs/retired"), { recursive: true });
await writeFile(
  join(root, ".factory/docs/retired/primitives.yaml"),
  "version: 1\nprimitives:\n  - id: orm\n    group: data\n    name: ORM\n    summary: s\n    code: [src/orm/]\n    adrs: []\n    retired: 2026-12-01\n    item: '3'\n    reason: plain SQL\n",
);
await writeFile(join(root, ".factory/docs/context.yaml"), "version: 1\nterms:\n  - id: basket\n    term: Basket\n    meaning: an order before checkout\n    adrs: []\n");
await writeFile(
  join(root, ".factory/docs/retired/context.yaml"),
  "version: 1\nterms:\n  - id: cart\n    term: Cart\n    meaning: m\n    adrs: []\n    retired: 2026-12-01\n    item: '3'\n    reason: it is a basket\n",
);
git("init", "-qb", "main");
git("add", ".factory");
git("commit", "-qm", "docs");

const { handle, serve, using } = await import("../src/mcp.ts");
const { trackerClient } = await import("../src/tracker.ts");

const call = async (name: string, args: object) =>
  (await handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as {
    result: { content: { text: string }[]; isError?: boolean };
  };

const READY = "### Why\n\nSlow.\n\n### Outcome\n\nFast.\n\n### Acceptance\n\n- loads in 1s\n\n### Lane\n\nfast lane\n";

test("initialize echoes a supported protocol version and names the server", async () => {
  const r = (await handle({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-03-26" } })) as {
    result: { protocolVersion: string; serverInfo: { name: string }; capabilities: object; instructions: string };
  };

  assert.equal(r.result.protocolVersion, "2025-03-26");
  assert.equal(r.result.serverInfo.name, "flowline");
  assert.deepEqual(r.result.capabilities, { tools: {} });
  assert.match(r.result.instructions, /defines the work, Flowline proves it/);

  const other = (await handle({ id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } })) as {
    result: { protocolVersion: string };
  };

  assert.equal(other.result.protocolVersion, "2025-06-18");
});

test("tools/list shows the nine tools with their input schemas", async () => {
  const r = (await handle({ id: 2, method: "tools/list" })) as {
    result: { tools: { name: string; inputSchema: { type: string; properties: Record<string, { enum?: string[] }> } }[] };
  };

  assert.deepEqual(r.result.tools.map((t) => t.name), ["read_docs", "read_template", "check_item", "create_item", "read_item", "update_item", "revise_plan", "setup_status", "try_setup"]);
  assert.ok(r.result.tools.every((t) => t.inputSchema.type === "object"));
  assert.deepEqual(Object.keys(r.result.tools[2].inputSchema.properties), ["title", "body"]);
  assert.deepEqual(r.result.tools[8].inputSchema.properties.kind.enum, ["sandbox", "acceptance"]);
});

test("check_item reports a ready item, and each missing section of one that is not", async () => {
  assert.equal((await call("check_item", { title: "Speed", body: READY })).result.content[0].text, "The item is ready");

  const notReady = await call("check_item", { title: "Speed", body: "### Why\n\nSlow.\n" });

  assert.match(notReady.result.content[0].text, /not ready:\n {2}- ### Outcome: missing/);
  assert.equal(notReady.result.isError, undefined);

  assert.equal((await call("check_item", { title: "x" })).result.isError, true);
});

test("read_docs lists the base branch's ADRs, catalog and glossary, points at what was retired, and reads one ADR", async () => {
  const docs = (await call("read_docs", {})).result.content[0].text;

  assert.match(docs, /- 0001: No ORM \(accepted\)/);
  assert.match(docs, /### Data \(group `data`\)\n- `db` Database: every query Code: src\/db\/\./);
  assert.match(docs, /context\.yaml on the base branch\)\n- `basket` Basket: an order before checkout/);
  assert.match(docs, /Retired primitives and terms: read_docs \{ retired: true \}/);
  assert.doesNotMatch(docs, /No .* yet/);
  assert.match(
    (await call("read_docs", { retired: true })).result.content[0].text,
    /## \.factory\/docs\/retired\/primitives\.yaml\n[\s\S]*id: orm[\s\S]*reason: plain SQL\n\n## \.factory\/docs\/retired\/context\.yaml\n[\s\S]*reason: it is a basket/,
  );

  assert.match((await call("read_docs", { adr: 1 })).result.content[0].text, /Plain SQL/);
  assert.equal((await call("read_docs", { adr: 9 })).result.isError, true);
});

test("read_template gives the stack shape and the shipped ADR and PR templates", async () => {
  assert.match((await call("read_template", { kind: "stack" })).result.content[0].text, /### PRs in order\n\n#### First PR/);
  assert.match((await call("read_template", { kind: "adr" })).result.content[0].text, /## Decision/);
  assert.match((await call("read_template", { kind: "pr" })).result.content[0].text, /## Intent/);
});

test("an unknown method is an error; a notification gets no reply", async () => {
  assert.equal(((await handle({ id: 3, method: "nope" })) as { error: { code: number } }).error.code, -32601);
  assert.equal(await handle({ method: "notifications/initialized" }), undefined);
});

test("create_item refuses an unready item without calling the tracker, and files a ready one", async () => {
  const calls: [string[], string][] = [];

  using.tracker = trackerClient(async (argv, stdin) => {
    calls.push([argv, stdin]);
    return JSON.stringify({ id: "speed" });
  });

  const refused = await call("create_item", { title: "Speed", body: "### Why\n\nSlow.\n" });

  assert.equal(refused.result.isError, true);
  assert.match(refused.result.content[0].text, /not ready:\n {2}- ### Outcome: missing/);
  assert.equal((await call("create_item", { title: " ", body: READY })).result.isError, true);
  assert.equal(calls.length, 0);

  const created = await call("create_item", { title: " Speed ", body: `\n${READY}` });

  assert.match(created.result.content[0].text, /Created item speed\. .*`flowline start speed`/);
  assert.deepEqual(calls, [[["create", "task"], JSON.stringify({ title: "Speed", body: READY.trim() })]]);

  await call("create_item", { title: "Speed", body: READY, type: "bug" });

  assert.deepEqual(calls[1], [["create", "task"], JSON.stringify({ title: "Speed", body: READY.trim(), type: "bug" })]);
  assert.equal((await call("create_item", { title: "Speed", body: READY, type: "epic" })).result.isError, true);
  assert.equal(calls.length, 2);
});

const ITEM = { id: "speed", title: "Speed", body: `# Speed\n\n${READY}\n---\n\nA comment`, url: "file:///speed.md", author: "local", comments: ["A comment"] };

test("read_item shows the item and says when no run started", async () => {
  using.tracker = trackerClient(async () => JSON.stringify(ITEM));
  using.runOf = async () => null;

  const text = (await call("read_item", { id: "speed" })).result.content[0].text;

  assert.match(text, /^# Speed \(speed\)/);
  assert.match(text, /### Acceptance\n\n- loads in 1s/);
  assert.equal(text.match(/A comment/g)?.length, 1);
  assert.match(text, /## Run\n\nNot started\./);

  using.tracker = trackerClient(async () => JSON.stringify({ ...ITEM, type: "feature" }));

  assert.match((await call("read_item", { id: "speed" })).result.content[0].text, /^# Speed \(speed\)\n\nType: feature\n/);
});

test("update_item refuses an unknown section or an unready result without writing, and corrects a ready one", async () => {
  const calls: [string[], string][] = [];

  using.tracker = trackerClient(async (argv, stdin) => {
    calls.push([argv, stdin]);
    return JSON.stringify(argv[0] === "read" ? ITEM : { ok: true });
  });
  using.runOf = async () => null;

  const unknown = await call("update_item", { id: "speed", sections: { Notes: "x" } });
  assert.equal(unknown.result.isError, true);
  assert.match(unknown.result.content[0].text, /Unknown section "Notes"/);

  const unready = await call("update_item", { id: "speed", sections: { Acceptance: "" } });
  assert.equal(unready.result.isError, true);
  assert.match(unready.result.content[0].text, /not ready:\n {2}- ### Acceptance/);

  assert.equal((await call("update_item", { id: "speed", sections: { "Out of scope": "x" } })).result.isError, true);
  assert.deepEqual(calls.map(([argv]) => argv[0]), ["read", "read", "read"]);

  calls.length = 0;
  using.runOf = (async () => ({})) as unknown as typeof using.runOf;

  const done = await call("update_item", { id: "speed", title: "Faster", sections: { Outcome: " Very fast. " } });

  assert.match(done.result.content[0].text, /Updated speed: title, Outcome\. .*holds the copy of the item it read when it started/);
  assert.deepEqual(calls.slice(1), [
    [["retitle", "speed"], "Faster"],
    [["section", "speed", "Outcome"], "Very fast."],
  ]);
});

test("revise_plan refuses a run not waiting at plan approval or a protected-path step, and sends a valid plan to the board", async () => {
  const posts: [string, object][] = [];
  using.tracker = trackerClient(async () => JSON.stringify(ITEM));

  using.boardAct = async (item, body) => {
    posts.push([item, body]);
  };

  const waiting = (kind: string) => (async () => ({ v: { status: "suspended", waiting: { step: "plan", kind, message: "m" } } })) as unknown as typeof using.runOf;
  const plan = { summary: "Scope\n1. src/a.ts: fail fast.", tests: "a_test.go" };

  using.runOf = waiting("outcome-approval");
  const notThere = await call("revise_plan", { id: "speed", plan });
  assert.equal(notThere.result.isError, true);
  assert.match(notThere.result.content[0].text, /not waiting at plan approval: it waits on .*\(outcome-approval\)/);

  using.runOf = waiting("plan-approval");
  const guarded = await call("revise_plan", { id: "speed", plan: { summary: "1. Edit .factory/docs/context.yaml", tests: "t" } });
  assert.equal(guarded.result.isError, true);
  assert.match(guarded.result.content[0].text, /edits \.factory\/docs\/context\.yaml/);
  assert.equal((await call("revise_plan", { id: "speed", plan: { summary: " ", tests: "t" } })).result.isError, true);
  assert.equal(posts.length, 0);

  const sent = await call("revise_plan", { id: "speed", plan });
  assert.equal(sent.result.content[0].text, "Sent to the board: the card shows the revised plan for your approval. Attached: no ADRs, catalog or glossary changes.");
  const { tokenOf } = await import("../src/board.ts");
  assert.deepEqual(posts, [["speed", { token: tokenOf({ step: "plan", kind: "plan-approval", message: "m" }), action: "plan", ...plan, agent: true }]]);
});

test("revise_plan lists the ADRs, catalog and glossary changes it carries, and replaces or drops them when passed", async () => {
  const posts: object[] = [];
  using.tracker = trackerClient(async () => JSON.stringify(ITEM));

  using.boardAct = async (_item, body) => {
    posts.push(body);
  };

  const earlier = {
    step: "plan",
    kind: "plan-approval",
    message: "m",
    adrs: ["# NNNN: No same-domain auth proxy\n\n## Decision\n\nNo proxy."],
    newPrimitives: [{ id: "toast", group: "ui", groupName: "Interface", name: "Toast", summary: "errors", code: ["src/toast/"], docs: [], adrs: [] }],
    newTerms: [{ id: "order", term: "Order", meaning: "a paid basket", adrs: [] }],
  };

  using.runOf = (async () => ({ v: { status: "suspended", waiting: earlier } })) as unknown as typeof using.runOf;
  const plan = { summary: "Scope\n1. src/a.ts: keep the proxy.", tests: "a_test.go" };

  const carried = (await call("revise_plan", { id: "speed", plan })).result.content[0].text;
  assert.match(carried, /Attached: ADR 'No same-domain auth proxy'; catalog: add `toast`; glossary: add `order`\. .*pass adrs: \[\], primitives: \[\] or terms: \[\] to drop it/);

  const dropped = (await call("revise_plan", { id: "speed", plan, adrs: [], terms: [] })).result.content[0].text;
  assert.match(dropped, /Attached: catalog: add `toast`\. What was not passed is carried/);

  const db = { id: "db", group: "data", name: "Database", summary: "every query, through the pool", code: ["src/db/"], docs: [], adrs: [] };
  const orm = { id: "orm-v2", retire: { reason: "plain SQL" } };
  const basket = { id: "basket", term: "Basket", meaning: "an order before payment", adrs: [] };
  const cart = { id: "cart", retire: { reason: "it is a basket" } };
  const replaced = (await call("revise_plan", { id: "speed", plan, adrs: ["# NNNN: Keep the proxy\n\nKept."], primitives: [db, orm], terms: [basket, cart] })).result.content[0].text;
  assert.equal(replaced, "Sent to the board: the card shows the revised plan for your approval. Attached: ADR 'Keep the proxy'; catalog: update `db`, retire `orm-v2`: plain SQL; glossary: update `basket`, retire `cart`: it is a basket.");
  assert.deepEqual(posts.map((p) => [(p as { adrs?: unknown }).adrs, (p as { primitives?: unknown }).primitives, (p as { terms?: unknown }).terms]), [
    [undefined, undefined, undefined],
    [[], undefined, []],
    [["# NNNN: Keep the proxy\n\nKept."], [db, orm], [basket, cart]],
  ]);

  const bad = await call("revise_plan", { id: "speed", plan, adrs: ["No heading"] });
  assert.equal(bad.result.isError, true, "an ADR draft without the template heading is refused");
  assert.equal(posts.length, 3);

  using.runOf = (async () => ({
    v: { workflow: "lane", status: "suspended", waiting: { ...earlier, carried: true, plan, newPrimitives: [...earlier.newPrimitives, { ...db, update: true }, orm, { id: "old", path: "p", use: "u" }], newTerms: [...earlier.newTerms, cart] } },
  })) as unknown as typeof using.runOf;
  const read = (await call("read_item", { id: "speed" })).result.content[0].text;
  assert.match(read, /drafted with the plan this one replaced[\s\S]*No same-domain auth proxy/);
  assert.match(read, /- add `toast`: Toast \(new group Interface\) · src\/toast\/: errors\n- update `db`: Database \(data\) · src\/db\/: every query, through the pool\n- retire `orm-v2`: plain SQL\n/, "an entry in an older shape is left out");
  assert.match(read, /### Glossary changes proposed \(approving the plan approves them\)\n- add `order`: Order: a paid basket\n- retire `cart`: it is a basket$/);
});

test("revise_plan refuses when no board is owned", async () => {
  using.tracker = trackerClient(async () => JSON.stringify(ITEM));
  using.runOf = (async () => ({ v: { status: "suspended", waiting: { step: "plan", kind: "plan-approval", message: "m" } } })) as unknown as typeof using.runOf;

  using.boardAct = async () => {
    throw new Error("No server is running for this project. Start the server: flowline server start");
  };

  const refused = await call("revise_plan", { id: "speed", plan: { summary: "Scope\n1. src/a.ts: fail fast.", tests: "a_test.go" } });

  assert.equal(refused.result.isError, true);
  assert.match(refused.result.content[0].text, /No server is running for this project\. Start the server: flowline server start/);
});

test("read_item shows the planner's check of a given plan: its questions, or ready, and minor notes", async () => {
  using.tracker = trackerClient(async () => JSON.stringify(ITEM));
  const plan = { summary: "1. src/a.ts: fail fast.", tests: "As the plan says." };

  const waitingWith = (more: object) =>
    (async () => ({ v: { workflow: "lane", status: "suspended", waiting: { step: "plan", kind: "plan-approval", message: "m", plan, given: true, ...more } } })) as unknown as typeof using.runOf;

  using.runOf = waitingWith({ blocking: ["Which timeout?"], minor: ["Slack retries."] });
  const asked = (await call("read_item", { id: "speed" })).result.content[0].text;
  assert.match(asked, /developer's own, as written/);
  assert.match(asked, /### The planner's questions \(correct the item or answer them, then send the plan back\)\n- Which timeout\?/);
  assert.match(asked, /### Minor notes \(not blocking\)\n- Slack retries\./);

  using.runOf = waitingWith({ blocking: [], minor: [] });
  assert.match((await call("read_item", { id: "speed" })).result.content[0].text, /The planner's check: ready\./);
});

test("serve answers overlapping requests as each finishes, every reply carrying its own id", { timeout: 10_000 }, async () => {
  let unblock!: () => void;
  const blocked = new Promise<void>((resolve) => (unblock = resolve));

  using.tracker = trackerClient(async (argv) => {
    if (argv[1] === "slow") await blocked;

    return JSON.stringify(ITEM);
  });
  using.runOf = async () => null;

  const stdin = new Readable({ read() {} });

  for (const id of ["slow", "quick"])
    stdin.push(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "read_item", arguments: { id } } })}\n`);

  stdin.push(null);

  const replies: { id: string; result: { content: { text: string }[] } }[] = [];
  let replied: (() => void) | undefined;
  const nextReply = () => new Promise<void>((resolve) => (replied = resolve));
  const stdinWas = Object.getOwnPropertyDescriptor(process, "stdin")!;
  const writeWas = process.stdout.write;
  const logWas = console.log;

  Object.defineProperty(process, "stdin", { value: stdin, configurable: true });

  process.stdout.write = ((...args: Parameters<typeof writeWas>) => {
    const [line] = args;

    if (typeof line !== "string" || !line.startsWith('{"jsonrpc"')) return writeWas.apply(process.stdout, args);

    replies.push(JSON.parse(line));
    replied?.();
    return true;
  }) as typeof writeWas;

  try {
    const quick = nextReply();
    await serve();
    await quick;

    assert.deepEqual(replies.map((r) => r.id), ["quick"], "the second request is answered while the first is still running");

    const slow = nextReply();
    unblock();
    await slow;
  } finally {
    Object.defineProperty(process, "stdin", stdinWas);
    process.stdout.write = writeWas;
    console.log = logWas;
  }

  assert.deepEqual(replies.map((r) => r.id), ["quick", "slow"]);
  assert.ok(replies.every((r) => r.result.content[0].text.startsWith("# Speed (speed)")));
});
