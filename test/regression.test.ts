import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Real git: on delivery the item's approved check lands on the pushed branch in a commit of its own under
// .factory/acceptance/checks/<item>/, with a covers file; the merged suite is read back from a pinned commit.
test("the delivered check is committed alone with its covers, and merged checks are read from the base branch", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "factory-regression-")));
  t.after(async () => {
    delete process.env.FACTORY_PROJECT;
    delete process.env.FACTORY_STATE;
    await rm(root, { recursive: true, force: true });
  });
  const profile = JSON.parse(await readFile(new URL("../examples/go.factory.json", import.meta.url), "utf8"));
  profile.worktrees = "../trees";
  profile.paths.protected = []; // the checks stay protected whatever the config says
  const base = join(root, "base");
  const worktree = join(root, "trees", "42-item");

  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(root, "origin.git")]);
  await mkdir(join(base, ".factory/acceptance/checks/10-old"), { recursive: true });
  git(base, "init", "-qb", "main");
  git(base, "remote", "add", "origin", join(root, "origin.git"));
  await writeFile(join(base, ".factory/acceptance/checks/10-old/run"), "#!/bin/sh\nexit 0\n");
  await writeFile(join(base, ".factory/acceptance/checks/10-old/covers"), "web/**\n");
  await writeFile(join(base, ".factory/acceptance/checks/README.md"), "not a check\n");
  git(base, "add", ".");
  git(base, "commit", "-qm", "base");
  git(base, "push", "-q", "origin", "main");
  const pinned = git(base, "rev-parse", "HEAD");

  git(base, "worktree", "add", "-qb", "42-item", worktree, "origin/main");
  await mkdir(join(worktree, "src"));
  await writeFile(join(worktree, "src/app.go"), "package main\n");
  git(worktree, "add", "src/app.go");
  git(worktree, "commit", "-qm", "the coder's change");
  git(worktree, "push", "-q", "origin", "42-item");
  const coder = git(worktree, "rev-parse", "HEAD");

  await mkdir(join(base, ".factory"), { recursive: true });
  await writeFile(join(base, ".factory/config.json"), JSON.stringify(profile));
  process.env.FACTORY_PROJECT = base;
  process.env.FACTORY_STATE = join(root, "state");
  const { realOps } = await import("../src/ops.ts");
  const { checkHash } = await import("../src/rules.ts");

  assert.deepEqual(await realOps.mergedChecks(pinned), {
    "10-old": { run: "#!/bin/sh\nexit 0\n", covers: "web/**\n" },
  });

  // A work item may not edit a merged check, even with no protected paths configured.
  await writeFile(join(worktree, ".factory/acceptance/checks/10-old/covers"), "");
  await assert.rejects(realOps.inspect(worktree), /Protected paths changed: .factory\/acceptance\/checks\/10-old\/covers/);
  git(worktree, "checkout", "--", ".factory");

  const check = { run: "#!/bin/sh\nexit 1\n", "lib/page.js": "// finds the reply\n" };
  await realOps.saveCheck("42-item", check);
  await assert.rejects(realOps.commitCheck(worktree, "42-item", checkHash({ run: "other" }), []), /changed since it was approved/);

  const head = await realOps.commitCheck(worktree, "42-item", checkHash(check), ["web/styles/**"]);
  assert.equal(git(worktree, "rev-parse", "HEAD^"), coder, "after the coder's change");
  assert.equal(
    git(worktree, "diff", "--name-only", "HEAD^", "HEAD"),
    ".factory/acceptance/checks/42-item/covers\n.factory/acceptance/checks/42-item/lib/page.js\n.factory/acceptance/checks/42-item/run",
    "the check and its covers, nothing else",
  );
  assert.equal(await readFile(join(worktree, ".factory/acceptance/checks/42-item/covers"), "utf8"), "src/app.go\nweb/styles/**\n");
  assert.match(git(worktree, "ls-tree", "HEAD", ".factory/acceptance/checks/42-item/run"), /^100755 /);
  assert.equal(git(root, "--git-dir", "origin.git", "rev-parse", "42-item"), head, "pushed");

  // Merged, it is part of the suite read from the base branch.
  git(base, "fetch", "-q", "origin");
  assert.deepEqual(Object.keys(await realOps.mergedChecks(head)).sort(), ["10-old", "42-item"]);
});
