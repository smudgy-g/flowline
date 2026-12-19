import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("the tester writes its check in its own sandbox from the template, with tester-only credentials and no item records, and both sandbox and checkout go afterwards; so do the stack's reviewers and, from the bare kit, the setup agent; the board removes leftover checkouts; the run's first step checks the item name and the tester's logins", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "factory-tester-")));
  const previous = { path: process.env.PATH };
  t.after(async () => {
    process.env.PATH = previous.path;
    delete process.env.FACTORY_PROJECT;
    delete process.env.FACTORY_STATE;
    await rm(root, { recursive: true, force: true });
  });
  const profile = JSON.parse(await readFile(new URL("../examples/go.factory.json", import.meta.url), "utf8"));
  profile.worktrees = "../trees";
  Object.assign(profile.commands, { setup: [["setup"]] });
  profile.secrets = { SUPABASE_KEY: { hosts: ["api.supabase.co"] }, TESTER_KEY: { hosts: ["api.tester.example"], sandboxes: ["tester"] } };
  await mkdir(join(root, "state"), { recursive: true });
  await writeFile(join(root, "state/secrets.json"), JSON.stringify({ SUPABASE_KEY: ["true"], TESTER_KEY: ["true"] }));
  const base = join(root, "base");
  await mkdir(base);
  await mkdir(join(root, "trees"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: base });
  git("init", "-qb", "main");
  await writeFile(join(base, "main.go"), "package main\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("remote", "add", "origin", base);
  git("fetch", "-q", "origin");
  await mkdir(join(base, ".factory"), { recursive: true });
  await writeFile(join(base, ".factory/config.json"), JSON.stringify(profile));
  await writeFile(join(root, "node"), `#!/bin/bash
[[ $2 == access && $3 == tester && -e ${root}/notester ]] && { echo '[{"provider":"openai"}]'; exit; }
[[ $2 == access ]] && { echo "access \${*:3}" >>${root}/dispatched; echo '[{"provider":"anthropic","kind":"oauth","hosts":["api.anthropic.com"],"source":"stored credential"}]'; exit; }
exec ${process.execPath} "$@"\n`, { mode: 0o755 });
  await writeFile(join(root, "sbx"), `#!/bin/bash
cd ${root}; shift; touch boxes
case "$1" in
list) echo "[$(sed 's/.*/{"name":"&","status":"running"}/' boxes | paste -sd, -)]";;
"template") [[ $2 == ls ]] && echo '[]'; true;;
policy) if [[ $2 == ls ]]; then
    rules='{"id":"default-deny-all","scope":"global","resource_type":"network","decision":"deny"}'
    [[ -e allowed ]] && rules="$rules$(awk -v name="$3" '$1 == name {printf ",{\\"id\\":\\"allowed-%d\\",\\"scope\\":\\"%s\\",\\"resource_type\\":\\"network\\",\\"decision\\":\\"allow\\",\\"resources\\":[\\"%s\\"]}", NR, "sandbox:" name, $2}' allowed)"
    echo "{\\"rules\\":[$rules]}"
  fi;
  [[ $2 == allow ]] && echo "$5 $6" >>allowed; true;;
secret) [[ $2 == set-custom ]] && echo "secret $2 $4 $6" >>dispatched || echo "secret $2 $4" >>dispatched;;
create) [[ -e nocreate && $3 == *-tester ]] && exit 1; [[ \${12} == --pull ]] && echo "create $3 \${*:17}" >>dispatched || echo "create $3 bare \${*:13}" >>dispatched; echo "$3" >>boxes;;
exec) shift; wd=; allenv=; while [[ $1 == --env || $1 == --workdir ]]; do [[ $1 == --workdir ]] && wd=$2; [[ $1 == --env ]] && allenv="$allenv $2"; shift 2; done; box=$1; shift 6
  if [[ $2 != *factory.mjs ]]; then echo "$box ran $1" >>dispatched; exit; fi
  echo "$box ran pi" >>dispatched
  echo "$allenv" | grep -qo '"writes":"tests"' && { mkdir -p "$wd/.flowline-check"; echo check >"$wd/.flowline-check/run"; }
  echo "$allenv" | grep -qo '"writes":"setup"' && { mkdir -p "$wd/.factory"; echo setup >"$wd/.factory/sandbox-setup.sh"; }
  [[ -e evil ]] && echo changed >"$wd/main.go"; echo '{"assertions":["a"],"assumptions":[]}';;
stop) echo "stop $2" >>dispatched;;
rm) echo "rm $3" >>dispatched; grep -vxF "$3" boxes >boxes.tmp; mv boxes.tmp boxes;;
esac\n`, { mode: 0o755 });
  process.env.FACTORY_PROJECT = base;
  process.env.FACTORY_STATE = join(root, "state");
  process.env.PATH = `${root}:${previous.path}`;
  const { realOps, realStackOps, checkDir } = await import("../src/ops.ts");

  const { files } = await realOps.writeCheck("42-item", "main", "write the check", false);
  assert.deepEqual(files, { run: "check\n" });
  assert.equal(await readFile(join(checkDir("42-item"), "run"), "utf8"), "check\n", "the check is stored on the host");
  const dispatched = (await readFile(join(root, "dispatched"), "utf8")).split("\n");
  const tester = dispatched.filter((l) => !l.includes("template-"));
  const create = tester.find((l) => l.startsWith("create fx-42-item-tester"))!;
  assert.match(create, new RegExp(`^create fx-42-item-tester ${root}/trees/tester-\\d+ .+:ro ${base}/.git:ro$`), "its own checkout, with the install and the project's .git read-only");
  assert.ok(!create.includes("/items/"), "no item records");
  assert.deepEqual(tester.filter((l) => !l.startsWith("create")), [
    "access tester",
    "secret set-custom fx-42-item-tester api.anthropic.com",
    "secret set-custom fx-42-item-tester api.tester.example",
    "fx-42-item-tester ran sh",
    "fx-42-item-tester ran setup",
    "fx-42-item-tester ran pi",
    "stop fx-42-item-tester",
    "rm fx-42-item-tester",
    "",
  ], "credentials for the tester's models and the secrets that name its sandbox, setup, then the runner with bash; stopped once, then removed");
  assert.deepEqual((await readdir(join(root, "trees"))).filter((d) => d.startsWith("tester-")), [], "the checkout is removed");

  await writeFile(join(root, "evil"), "");
  await assert.rejects(realOps.writeCheck("42-item", "main", "write the check", true), /tester step changed what its role may not change: main.go/);
  assert.ok((await readFile(join(root, "dispatched"), "utf8")).endsWith("rm fx-42-item-tester\n"), "removed on failure too");
  assert.deepEqual((await readdir(join(root, "trees"))).filter((d) => d.startsWith("tester-")), []);
  assert.ok(!existsSync(join(root, "boxes")) || !(await readFile(join(root, "boxes"), "utf8")).trim());

  await writeFile(join(root, "nocreate"), "");
  await assert.rejects(realOps.writeCheck("42-item", "main", "write the check", false), /sbx create/);
  assert.ok((await readFile(join(root, "dispatched"), "utf8")).endsWith(
    ["secret set-custom fx-42-item-tester api.anthropic.com", "secret set-custom fx-42-item-tester api.tester.example", "secret rm fx-42-item-tester", "secret rm fx-42-item-tester", ""].join("\n"),
  ), "a sandbox that could not be created leaves no secrets, model or project");
  assert.deepEqual((await readdir(join(root, "trees"))).filter((d) => d.startsWith("tester-")), []);

  await assert.rejects(realOps.writeCheck("a".repeat(54), "main", "write the check", false), /more than the 53/);

  const since = async (line: string) => {
    const log = (await readFile(join(root, "dispatched"), "utf8")).split("\n");
    return log.slice(log.lastIndexOf(line)).filter((l) => !l.includes("template-"));
  };

  const checkouts = async () => (await readdir(join(root, "trees"))).filter((d) => /^(tester|review|setup)-/.test(d));

  await assert.rejects(realStackOps.withReviewCheckout("42-item", (call) => call("review")), /review step changed what its role may not change: main.go/);
  assert.ok((await readFile(join(root, "dispatched"), "utf8")).endsWith("stop fx-42-item-review\nrm fx-42-item-review\n"), "the review sandbox goes on failure too");
  assert.deepEqual(await checkouts(), []);
  await rm(join(root, "evil"));
  assert.equal((await realStackOps.withReviewCheckout("42-item", async (call) => [await call("a"), ...await Promise.all([call("b"), call("c")])])).length, 3);
  const review = await since("access review");
  assert.match(review.find((l) => l.startsWith("create"))!, new RegExp(`^create fx-42-item-review ${root}/trees/review-\\d+ .+:ro ${base}/.git:ro$`));
  assert.deepEqual(review.filter((l) => !l.startsWith("create")), [
    "access review",
    "secret set-custom fx-42-item-review api.anthropic.com",
    "fx-42-item-review ran sh",
    "fx-42-item-review ran pi",
    "fx-42-item-review ran pi",
    "fx-42-item-review ran pi",
    "stop fx-42-item-review",
    "rm fx-42-item-review",
    "",
  ], "credentials for the review's models only, no project secret; the sandbox is held for the whole review, across the gap between calls and by parallel reviewers, stopped once at the end, then removed");
  assert.deepEqual(await checkouts(), []);
  await assert.rejects(realStackOps.withReviewCheckout("a".repeat(54), (call) => call("review")), /more than the 53/);

  const { withSetupCheckout } = await import("../src/ops.ts");
  assert.equal(await withSetupCheckout((dir, { ask }) => ask("write it").then(() => readFile(join(dir, ".factory/sandbox-setup.sh"), "utf8")), [".factory/sandbox-setup.sh"]), "setup\n");
  const setup = await since("access planner");
  assert.match(setup.find((l) => l.startsWith("create"))!, new RegExp(`^create fx-setup-\\d+ bare ${root}/trees/setup-\\d+ .+:ro ${base}/.git:ro$`), "the bare kit, with the install and the project's .git read-only");
  assert.deepEqual(setup.filter((l) => !l.startsWith("create")).map((l) => l.replace(/setup-\d+/, "setup-N")), [
    "access planner",
    "secret set-custom fx-setup-N api.anthropic.com",
    "fx-setup-N ran sh",
    "fx-setup-N ran pi",
    "stop fx-setup-N",
    "rm fx-setup-N",
    "",
  ], "credentials for the planner's models, the runner, then removed");
  assert.deepEqual(await checkouts(), []);

  const { removeAgentCheckouts } = await import("../src/ops.ts");
  for (const d of ["tester-1", "tester-2", "review-1", "setup-1"]) git("worktree", "add", "-q", "--detach", join(root, "trees", d), "origin/main");
  await removeAgentCheckouts(new Set([join(root, "trees", "tester-2")]));
  assert.deepEqual(await checkouts(), ["tester-2"], "leftover checkouts go, one a kept sandbox mounts stays");
  assert.ok(!git("worktree", "list").toString().includes("tester-1"), "its git registration goes too");

  git("add", "-A");
  git("commit", "-qm", "factory");
  git("fetch", "-q", "origin");
  await assert.rejects(realOps.provision("a".repeat(54), "main", false), /more than the 53/);
  await writeFile(join(root, "notester"), "");
  await assert.rejects(realOps.provision("43-item", "main", true), /openai, which Pi has no login for/);
  assert.ok(!(await readFile(join(root, "dispatched"), "utf8")).includes("fx-43-item"), "a missing tester login stops the run's first step before any sandbox");
  await rm(join(root, "notester"));
  await realOps.provision("43-item", "main", true);
  const log = (await readFile(join(root, "dispatched"), "utf8")).split("\n");
  assert.deepEqual(log.slice(log.lastIndexOf("access tester")).filter((l) => !l.includes("template-")).map((l) => l.split(" ").slice(0, 3).join(" ")), ["access tester", "access ", "secret set-custom fx-43-item", "secret set-custom fx-43-item", `create fx-43-item ${root}/trees/43-item`, "fx-43-item ran sh", "fx-43-item ran setup", "stop fx-43-item", ""], "the tester's logins are checked, then the item's sandbox is made with its model credentials and project secrets, and set up");

  const worktree = join(root, "trees/43-item");
  const harnessFile = join(root, "state/items/43-item/harness");
  const { builtByHarness } = await import("../src/ops.ts");
  assert.equal(await readFile(harnessFile, "utf8"), "Pi", "the harness that built the sandbox is recorded beside the item's history");
  assert.equal(await builtByHarness(worktree), true);
  await writeFile(harnessFile, "Claude Code");
  assert.equal(await builtByHarness(worktree), false, "a sandbox built by another harness is not current");
  await rm(harnessFile);
  assert.equal(await builtByHarness(worktree), true, "a sandbox made before Flowline recorded the harness is Pi's");

  const { sandbox } = await import("../src/sandbox.ts");
  const placeholders: string[] = [];
  const secret = sandbox.secret;
  sandbox.secret = (args) => (args[3] === "fx-43-item" && placeholders.push(args[args.indexOf("--placeholder") + 1]), secret(args));
  await realOps.provision("43-item", "main", true);
  sandbox.secret = secret;
  const lines = async (line: string) => (await readFile(join(root, "dispatched"), "utf8")).split("\n").filter((l) => l.startsWith(line));
  const workspaces = (await lines("create fx-43-item ")).at(-1)!.split(" ").slice(2);
  sandbox.list = async () => [{ name: "fx-43-item", status: "running", workspaces }];
  sandbox.placeholders = async () => placeholders;
  const removed = (await lines("rm fx-43-item")).length;
  await realOps.provision("43-item", "main", true);
  assert.equal((await lines("rm fx-43-item")).length, removed, "a sandbox its harness built, with the same mounts and secrets, is kept");
  await writeFile(harnessFile, "Claude Code");
  await realOps.provision("43-item", "main", true);
  assert.equal((await lines("rm fx-43-item")).length, removed + 1, "a sandbox another harness built is recreated");
  assert.equal(await readFile(harnessFile, "utf8"), "Pi");
});
