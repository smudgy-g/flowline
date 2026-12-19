import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("under Claude Code the template builds from the pinned claude kit with Flowline's Node mixin, the kit's hosts are checked after create, and a missing login stops with flowline login", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "factory-claude-")));
  const previous = process.env.PATH;
  t.after(async () => {
    process.env.PATH = previous;
    delete process.env.FACTORY_PROJECT;
    delete process.env.FACTORY_STATE;
    await rm(root, { recursive: true, force: true });
  });
  const profile = JSON.parse(await readFile(new URL("../examples/go.factory.json", import.meta.url), "utf8"));
  profile.worktrees = "../trees";
  profile.commands.setup = [];
  profile.secrets = {};
  profile.sandbox.allowlist = ["registry.npmjs.org"];
  await mkdir(join(root, "state"), { recursive: true });
  await writeFile(join(root, "state/settings.json"), JSON.stringify({ harness: "claude-code" }));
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
  await writeFile(join(root, "sbx"), `#!/bin/bash
cd ${root}; shift; touch boxes
echo "$*" >>sbx.log
case "$1" in
--version) echo "sbx version 0.55.0";;
list) echo "[$(sed 's/.*/{"name":"&","status":"running"}/' boxes | paste -sd, -)]";;
template) [[ $2 == ls ]] && echo '[]'; true;;
secret) [[ -e nologin ]] && echo "no secrets" || echo "anthropic          (oauth configured)";;
policy) if [[ $2 == ls ]]; then
    rules='{"id":"default-deny-all","scope":"global","resource_type":"network","decision":"deny"}'
    [[ -e created ]] && rules="$rules,{\\"id\\":\\"kit-1\\",\\"scope\\":\\"sandbox:$3\\",\\"resource_type\\":\\"network\\",\\"decision\\":\\"allow\\",\\"resources\\":[\\"api.anthropic.com:443\\",\\"deb.debian.org:80\\",\\"$(cat extra 2>/dev/null)\\"]}"
    [[ -e allowed ]] && rules="$rules,{\\"id\\":\\"allowed\\",\\"scope\\":\\"sandbox:$3\\",\\"resource_type\\":\\"network\\",\\"decision\\":\\"allow\\",\\"resources\\":\\"$(cat allowed)\\"}"
    echo "{\\"rules\\":[$rules]}"
  fi
  [[ $2 == allow ]] && echo "$6" >allowed; true;;
create) touch created; rm -f allowed; echo "$3" >>boxes;;
exec) [[ -e nonode ]] && exit 1; true;;
rm) rm -f created allowed; grep -vxF "$3" boxes >boxes.tmp; mv boxes.tmp boxes;;
esac\n`, { mode: 0o755 });
  process.env.FACTORY_PROJECT = base;
  process.env.FACTORY_STATE = join(root, "state");
  process.env.PATH = `${root}:${previous}`;
  const { projectTemplate } = await import("../src/ops.ts");
  const { harness, claudeCodeHarness } = await import("../src/harness.ts");
  const { CLAUDE_KIT } = await import("../src/kit.ts");
  assert.equal(harness(), claudeCodeHarness);
  const log = async () => (await readFile(join(root, "sbx.log"), "utf8")).split("\n");

  await writeFile(join(root, "extra"), "evil.example");
  await assert.rejects(projectTemplate(), /The kit docker\.io\/sbx\/claude:2\.1\.352 opens evil\.example in fx-template-[0-9a-f]+, which Flowline was not told about\./);
  assert.ok((await log()).some((l) => /^rm --force fx-template-/.test(l)), "the sandbox goes when the kit opens a host Flowline does not know");
  assert.ok(!(await log()).some((l) => l.startsWith("template save")));

  await writeFile(join(root, "extra"), "registry.npmjs.org");
  const printed: string[] = [];
  const print = console.log;
  console.log = (...args: unknown[]) => void printed.push(args.join(" "));
  const name = await projectTemplate().finally(() => { console.log = print; });
  assert.ok(printed.some((l) => /sandbox\.kit \(.+\) is not used under Claude Code: the project's setup script runs on the claude image/.test(l)), "the template build says the project's kit is not used");
  assert.match(name, /^flowline-.+:[0-9a-f]{16}$/);
  const create = (await log()).filter((l) => l.startsWith("create")).at(-1)!;
  assert.match(create, new RegExp(` --kit ${join(import.meta.dirname, "..", "kits/flowline-node")}/ ${CLAUDE_KIT} `), "the pinned claude kit with Flowline's Node mixin");
  assert.ok(!create.includes(" -t "), "the template build starts from the kit itself");

  const { withSetupCheckout } = await import("../src/ops.ts");
  await withSetupCheckout((_, { ask }) => ask("write it"));
  const setupCreate = (await log()).find((l) => l.startsWith("create --name fx-setup-"))!;
  assert.match(setupCreate, new RegExp(` --kit ${join(import.meta.dirname, "..", "kits/flowline-node")}/ ${CLAUDE_KIT} `), "the setup agent's bare sandbox gets Node from the mixin too");
  assert.ok(!setupCreate.includes("--pull"), "and starts from no template");

  await writeFile(join(root, "nonode"), "");
  await assert.rejects(projectTemplate(), /Flowline's Node mixin .*flowline-node\/ left no Node in a sandbox built from docker\.io\/sbx\/claude:2\.1\.352/);
  await assert.rejects(withSetupCheckout((_, { ask }) => ask("write it")), /left no Node/);
  assert.ok((await log()).filter((l) => /^rm --force fx-(template|setup)-/.test(l)).length >= 4, "both sandboxes are removed when Node is missing");
  await rm(join(root, "nonode"));

  await writeFile(join(root, "nologin"), "");
  await assert.rejects(claudeCodeHarness.setup.logins([], async () => ""), /Claude Code has no Claude login in sbx\. Run `flowline login`, then retry\./);
  await rm(join(root, "nologin"));
  await claudeCodeHarness.setup.logins([], async () => "");
});
