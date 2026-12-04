// The board's friction routes against a throwaway project whose tracker is a fake that records what it was asked.
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "factory-friction-"));
const asked = join(root, "asked.json");
mkdirSync(join(root, ".factory"), { recursive: true });
writeFileSync(
  join(root, "tracker.mjs"),
  `import { writeFileSync, readFileSync } from "node:fs";
writeFileSync(${JSON.stringify(asked)}, JSON.stringify({ argv: process.argv.slice(2), stdin: readFileSync(0, "utf8") }));
console.log(JSON.stringify({ id: "77" }));`,
);
writeFileSync(
  join(root, ".factory/config.json"),
  JSON.stringify({
    repo: "example/service",
    base: "main",
    paths: { tests: ["**/*.test.ts"] },
    sandbox: { kit: "docker.io/sbx/shell:1.0.3", cpus: 1, memory: "2g", maxConcurrent: 1 },
    commands: { changedCode: ["**/*.ts"], gates: [["node", "--test"]] },
    tracker: { command: ["node", join(root, "tracker.mjs")] },
  }),
);
process.env.FACTORY_PROJECT = root;
process.env.FACTORY_STATE = join(root, "state");
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

test("friction on the board: scopes default from the kind, the human re-marks one, an item goes through the tracker, an issue is previewed stripped", async () => {
  const { Hono } = await import("hono");
  const { boardRoutes } = await import("../src/board.ts");
  const { addFriction } = await import("../src/rules.ts");

  const app = new Hono();

  for (const route of boardRoutes(() => {
    throw new Error("no runs needed");
  }) as Array<{ method: string; path: string; handler?: any }>)
    if (route.handler) app.on(route.method, route.path, route.handler);

  const dir = join(root, "state/items/12-orders");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "friction.json"),
    JSON.stringify(
      addFriction(null, {
        checkRounds: 2,
        reported: [
          {
            role: "coder",
            kind: "missing-doc",
            text: "no doc says which tests need the database",
          },
          {
            role: "reviewer",
            kind: "tooling",
            text: "the check tool timed out on src/big.ts",
          },
        ],
      }),
    ),
  );

  const post = (path: string, body: unknown = {}) =>
    app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const all = await (await app.request("/board/friction")).json();
  assert.deepEqual(
    all.items.map((i: any) => i.item),
    ["12-orders"],
  );
  assert.deepEqual(
    all.items[0].reported.map((e: any) => e.scope),
    ["project", "factory"],
  );

  // Only Flowline's friction is offered to Flowline, and its text carries no project paths.
  assert.equal(
    (await app.request("/board/friction/12-orders/0/issue")).status,
    409,
  );

  const preview = await (
    await app.request("/board/friction/12-orders/1/issue")
  ).json();

  assert.equal(preview.title, "Friction: tooling reported by the reviewer");
  assert.match(preview.body, /timed out on \[path\]/);
  assert.match(preview.body, /2 check rounds/);

  assert.equal(
    (await post("/board/friction/12-orders/1/scope", { scope: "project" }))
      .status,
    200,
  );
  assert.equal(
    (await app.request("/board/friction/12-orders/1/issue")).status,
    409,
  );

  const created = await post("/board/friction/12-orders/0/item");
  assert.deepEqual(await created.json(), { id: "77" });
  const call = JSON.parse(readFileSync(asked, "utf8"));
  assert.deepEqual(call.argv, ["create", "task"]);
  assert.match(
    JSON.parse(call.stdin).body,
    /### Why\n\nno doc says which tests need the database/,
  );

  const saved = JSON.parse(readFileSync(join(dir, "friction.json"), "utf8"));
  assert.equal(saved.reported[0].workItem, "77");
  assert.equal(saved.reported[1].scope, "project");
  assert.equal(
    (await post("/board/friction/12-orders/0/item")).status,
    409,
    "an entry makes one item",
  );
  assert.equal((await post("/board/friction/12-orders/5/item")).status, 404);
  assert.equal((await post("/board/friction/..%2Fx/0/item")).status, 404);
});
