import "./workflow-profile.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

// The project's base branch holds one ADR and a catalog; no context.md.
const root = process.env.FACTORY_PROJECT!;

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root });

await mkdir(join(root, ".factory/docs/adrs"), { recursive: true });
await writeFile(join(root, ".factory/docs/adrs/0001-no-orm.md"), "# 0001: No ORM\n\n- **Status:** accepted\n\nPlain SQL.\n");
await writeFile(join(root, ".factory/docs/primitives.yaml"), "- id: db\n  name: Database\n  path: src/db.ts\n  use: every query\n");
git("init", "-qb", "main");
git("add", ".factory");
git("commit", "-qm", "docs");

const { handle, using } = await import("../src/mcp.ts");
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

test("tools/list shows the four tools with their input schemas", async () => {
  const r = (await handle({ id: 2, method: "tools/list" })) as {
    result: { tools: { name: string; inputSchema: { type: string; properties: object } }[] };
  };

  assert.deepEqual(r.result.tools.map((t) => t.name), ["read_docs", "read_template", "check_item", "create_item"]);
  assert.ok(r.result.tools.every((t) => t.inputSchema.type === "object"));
  assert.deepEqual(Object.keys(r.result.tools[2].inputSchema.properties), ["title", "body"]);
});

test("check_item reports a ready item, and each missing section of one that is not", async () => {
  assert.equal((await call("check_item", { title: "Speed", body: READY })).result.content[0].text, "The item is ready");

  const notReady = await call("check_item", { title: "Speed", body: "### Why\n\nSlow.\n" });

  assert.match(notReady.result.content[0].text, /not ready:\n {2}- ### Outcome: missing/);
  assert.equal(notReady.result.isError, undefined);

  assert.equal((await call("check_item", { title: "x" })).result.isError, true);
});

test("read_docs lists the base branch's ADRs and catalog, says what is missing, and reads one ADR", async () => {
  const docs = (await call("read_docs", {})).result.content[0].text;

  assert.match(docs, /- 0001: No ORM \(accepted\)/);
  assert.match(docs, /id: db/);
  assert.match(docs, /No \.factory\/docs\/context\.md yet: run `flowline setup docs`/);

  assert.match((await call("read_docs", { adr: 1 })).result.content[0].text, /Plain SQL/);
  assert.equal((await call("read_docs", { adr: 9 })).result.isError, true);
});

test("read_template gives the stack shape and the shipped ADR template", async () => {
  assert.match((await call("read_template", { kind: "stack" })).result.content[0].text, /### PRs in order\n\n#### First PR/);
  assert.match((await call("read_template", { kind: "adr" })).result.content[0].text, /## Decision/);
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
});
