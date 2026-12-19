import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// The documented Go profile, with its commands stood in for by short ones, all dispatched to a fake sbx.
test("gates run in a fresh sandbox from the template after cleaning ignored files: setup, autofix, check, then gates, stopping at the first failure", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "factory-checks-")));
  const previous = { path: process.env.PATH };
  t.after(async () => {
    process.env.PATH = previous.path;
    delete process.env.FACTORY_PROJECT;
    delete process.env.FACTORY_STATE;
    await rm(root, { recursive: true, force: true });
  });
  const profile = JSON.parse(await readFile(new URL("../examples/go.factory.json", import.meta.url), "utf8"));
  profile.worktrees = "../trees";
  Object.assign(profile.commands, { setup: [["setup"]], autofix: [["fix", "{changedCode}"]], check: [["vet"]], gates: [["suite"], ["never"]] });
  profile.secrets = {
    SUPABASE_KEY: { hosts: ["api.supabase.co"] },
    ITEM_KEY: { hosts: ["api.stripe.com"], sandboxes: ["item"] },
    GATES_KEY: { hosts: ["api.gates.example"], sandboxes: ["gates"] },
  };
  const base = join(root, "base");
  const worktree = join(root, "trees", "42-item");
  await mkdir(base);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: base });
  git("init", "-qb", "main");
  await writeFile(join(base, ".gitignore"), "build/\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("remote", "add", "origin", base);
  git("fetch", "-q", "origin");
  git("worktree", "add", "-qb", "42-item", worktree, "origin/main");
  await writeFile(join(worktree, "main.go"), "package main\n");
  await mkdir(join(worktree, "build"));
  await writeFile(join(worktree, "build/planted"), "x");
  await writeFile(join(worktree, "AGENTS.md"), "a");
  await mkdir(join(worktree, ".agents/skills/core"), { recursive: true });
  await writeFile(join(worktree, ".agents/skills/core/SKILL.md"), "s");
  await writeFile(join(base, ".git/info/exclude"), "/AGENTS.md\n/.agents/skills/core/\n");
  await mkdir(join(base, ".factory"), { recursive: true });
  await writeFile(join(base, ".factory/config.json"), JSON.stringify(profile));
  await writeFile(join(root, "sbx"), `#!/bin/bash
cd ${root}; shift; touch boxes
case "$1" in
list) echo "[$(sed 's/.*/{"name":"&","status":"running"}/' boxes | paste -sd, -)]";;
"template") [[ $2 == ls ]] && echo '[]'; [[ $2 == save ]] && echo "save $3" >>dispatched; true;;
policy) if [[ $2 == ls ]]; then
    rules='{"id":"default-deny-all","scope":"global","resource_type":"network","decision":"deny"}'
    [[ -e allowed ]] && rules="$rules$(awk -v name="$3" '$1 == name {printf ",{\\"id\\":\\"allowed-%d\\",\\"scope\\":\\"%s\\",\\"resource_type\\":\\"network\\",\\"decision\\":\\"allow\\",\\"resources\\":[\\"%s\\"]}", NR, "sandbox:" name, $2}' allowed)"
    echo "{\\"rules\\":[$rules]}"
  fi;
  [[ $2 == allow ]] && echo "$5 $6" >>allowed;
  [[ $2 == allow ]] && echo "allow $5 $6" >>dispatched;
  [[ $2 == log ]] && echo '{"allowed":[],"blocked":[{"host":"files.pythonhosted.org:443"},{"host":"files.pythonhosted.org:80"}]}'; true;;
secret) echo "secret $2 $4 $6 $8" >>dispatched;;
create) echo "create $3 \${@: -2}" >>dispatched; echo "$3" >>boxes;;
exec) shift; while [[ $1 == --env || $1 == --workdir ]]; do shift 2; done; box=$1; shift 6; echo "$box ran $*" >>dispatched; [[ $1 != suite ]];;
stop) echo "stop $2" >>dispatched;;
rm) echo "rm $3" >>dispatched; grep -vxF "$3" boxes >boxes.tmp; mv boxes.tmp boxes;;
esac\n`, { mode: 0o755 });
  process.env.FACTORY_PROJECT = base;
  process.env.FACTORY_STATE = join(root, "state");
  process.env.PATH = `${root}:${previous.path}`;
  await mkdir(join(root, "state"), { recursive: true });
  await writeFile(join(root, "state/secrets.json"), JSON.stringify({ SUPABASE_KEY: ["false"], ITEM_KEY: ["true"], GATES_KEY: ["true"] }));
  const { realOps, removeTask } = await import("../src/ops.ts");

  await assert.rejects(realOps.runGates(worktree), /declares the project secret SUPABASE_KEY.*`flowline secret set SUPABASE_KEY`/);
  assert.ok(!existsSync(join(root, "dispatched")), "a secret with no value on this machine stops the gates before any sandbox is made");

  await writeFile(join(root, "state/secrets.json"), JSON.stringify({ SUPABASE_KEY: ["true"], ITEM_KEY: ["true"], GATES_KEY: ["true"] }));
  const result = await realOps.runGates(worktree);
  assert.deepEqual(result, { ok: false, gate: "suite", blocked: ["files.pythonhosted.org"], output: "\n\nThe sandbox blocked: files.pythonhosted.org. If this command needs them, add those hostnames to sandbox.allowlist in .factory/config.json." }, "a failure names the hosts the proxy refused");
  const dispatched = (await readFile(join(root, "dispatched"), "utf8")).split("\n");
  const gates = dispatched.slice(dispatched.findIndex((l) => l.startsWith("secret set-custom fx-42-item-gates")));
  assert.deepEqual(gates, [
    "secret set-custom fx-42-item-gates api.supabase.co SUPABASE_KEY",
    "secret set-custom fx-42-item-gates api.gates.example GATES_KEY",
    `create fx-42-item-gates ${worktree} ${base}/.git:ro`,
    `allow fx-42-item-gates ${[...profile.sandbox.allowlist, "api.supabase.co", "api.gates.example"].join(",")}`,
    "fx-42-item-gates ran setup",
    "fx-42-item-gates ran fix main.go",
    "fx-42-item-gates ran vet",
    "fx-42-item-gates ran suite",
    "stop fx-42-item-gates",
    "rm fx-42-item-gates",
    "",
  ], "the gates sandbox gets the secrets that name it and their hosts, then setup, autofix, check and the failing gate; never past it; stopped once, then removed");
  assert.ok(dispatched.some((l) => l.startsWith("save fx-template-")), "the gates sandbox comes from the project template");
  assert.deepEqual(
    dispatched.filter((l) => /^(secret|allow) .*fx-template-/.test(l)).map((l) => l.replace(/fx-template-\w+/, "fx-template")),
    [
      "secret set-custom fx-template api.supabase.co SUPABASE_KEY",
      "secret set-custom fx-template api.stripe.com ITEM_KEY",
      `allow fx-template ${[...profile.sandbox.allowlist, "api.supabase.co", "api.stripe.com"].join(",")}`,
    ],
    "the template build runs the item's setup, so it gets the item's secrets and their hosts, and not the gates-only one",
  );
  assert.ok(!existsSync(join(worktree, "build/planted")), "ignored files are cleaned before the gates");
  assert.ok(existsSync(join(worktree, "AGENTS.md")) && existsSync(join(worktree, ".agents/skills/core/SKILL.md")), "Flowline's AGENTS.md and skills stay");

  await writeFile(join(worktree, " leading.go"), "package main\n");
  assert.ok((await realOps.inspect(worktree)).files.includes(" leading.go"), "NUL-separated git paths retain leading whitespace");
  await assert.rejects(removeTask(worktree, "42-item", false), /Uncommitted changes/);
  await symlink("main.go", join(worktree, "link"));
  await assert.rejects(realOps.inspect(worktree), /Unsafe task path/);
  await removeTask(worktree, "42-item", true);
});
