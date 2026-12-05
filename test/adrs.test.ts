import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const ADR = (title: string, status = "accepted") =>
  `# ${title}\n\n- **Status:** ${status}\n\n## Decision\n\n${title} body.\n`;

// Real git: the base branch's ADRs are read at a pinned commit, and approved drafts land on the pushed task branch in
// a commit of their own, numbered after whatever the base branch has by then.
test("ADRs are read from the base branch and committed alone, numbered on from the base branch", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "factory-adrs-"));
  t.after(async () => {
    delete process.env.FACTORY_PROJECT;
    delete process.env.FACTORY_STATE;
    await rm(root, { recursive: true, force: true });
  });
  const profile = JSON.parse(await readFile(new URL("../examples/go.factory.json", import.meta.url), "utf8"));
  profile.worktrees = "../trees";
  const base = join(root, "base");
  const worktree = join(root, "trees", "42-item");

  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

  const adr = async (dir: string, name: string, text: string) => {
    await mkdir(join(dir, ".factory/docs/adrs"), { recursive: true });
    await writeFile(join(dir, ".factory/docs/adrs", name), text);
  };

  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(root, "origin.git")]);
  await mkdir(base);
  git(base, "init", "-qb", "main");
  git(base, "remote", "add", "origin", join(root, "origin.git"));
  git(base, "commit", "-q", "--allow-empty", "-m", "no docs yet");
  const bare = git(base, "rev-parse", "HEAD");
  await mkdir(join(base, ".factory/docs"), { recursive: true });
  await writeFile(
    join(base, ".factory/docs/primitives.yaml"),
    "# Building blocks\n- id: job-queue\n  name: job queue\n  path: src/jobs/queue.ts\n  use: slow work\n  adrs: [0003]\n",
  );
  await writeFile(join(base, ".factory/docs/context.md"), "- basket: an order\n");
  await adr(base, "0001-use-cron.md", ADR("0001: Use cron"));
  await adr(base, "0002-no-queue.md", ADR("0002: No queue", "superseded by 0003"));
  await adr(base, "0003-a-queue.md", ADR("0003: A queue"));
  git(base, "add", ".");
  git(base, "commit", "-qm", "base");
  git(base, "push", "-q", "origin", "main");
  const pinned = git(base, "rev-parse", "HEAD");

  git(base, "worktree", "add", "-qb", "42-item", worktree, "origin/main");
  await writeFile(join(worktree, "main.go"), "package main\n");
  git(worktree, "add", "main.go");
  git(worktree, "commit", "-qm", "the coder's change");
  git(worktree, "push", "-q", "origin", "42-item");
  const coder = git(worktree, "rev-parse", "HEAD");

  // The base branch moves on after the task started: its new ADR takes 0004.
  await adr(base, "0004-later.md", ADR("0004: Later"));
  git(base, "add", ".");
  git(base, "commit", "-qm", "later");
  git(base, "push", "-q", "origin", "main");

  await mkdir(join(base, ".factory"), { recursive: true });
  await writeFile(join(base, ".factory/config.json"), JSON.stringify(profile));
  process.env.FACTORY_PROJECT = base;
  process.env.FACTORY_STATE = join(root, "state");
  const { realOps } = await import("../src/ops.ts");

  const known = await realOps.knowledge(pinned);
  assert.deepEqual(
    known.adrs.map((a) => a.name),
    ["0001-use-cron.md", "0002-no-queue.md", "0003-a-queue.md"],
    "the pinned commit's ADRs, not the base branch's later one",
  );
  assert.match(known.adrTemplate, /^# NNNN: Short title/, "no project template: the package's");
  assert.match(known.primitives ?? "", /name: job queue/);
  assert.equal(known.context, "- basket: an order");
  const none = await realOps.knowledge(bare);
  assert.deepEqual([none.adrs, none.primitives, none.context], [[], "", ""], "missing files: nothing");

  const { head, skipped } = await realOps.commitAdrs(worktree, [
    "# NNNN: Retry Slack by hand\n\n- **Status:** accepted\n- **Date:** YYYY-MM-DD\n\n## Decision\n\nNo automatic retry.",
  ], [{ id: "slack-client", name: "slack client", path: "src/slack.ts", use: "every Slack call", adrs: ["0005"] }]);

  assert.deepEqual(skipped, []);
  assert.equal(git(worktree, "rev-parse", "HEAD^"), coder, "after the coder's change");
  assert.equal(
    git(worktree, "diff", "--name-only", "HEAD^", "HEAD"),
    ".factory/docs/adrs/0005-retry-slack-by-hand.md\n.factory/docs/primitives.yaml",
    "the ADR and the catalog, nothing else",
  );
  const catalog = await readFile(join(worktree, ".factory/docs/primitives.yaml"), "utf8");
  assert.match(catalog, /^# Building blocks\n- id: job-queue\n[\s\S]*adrs: \[ 0003 \]\n- id: slack-client\n  name: slack client\n/, "appended, comment and ADR number kept");
  assert.equal(git(root, "--git-dir", "origin.git", "rev-parse", "42-item"), head, "pushed");
  const text = await readFile(join(worktree, ".factory/docs/adrs/0005-retry-slack-by-hand.md"), "utf8");
  assert.match(text, /^# 0005: Retry Slack by hand\n/);
  assert.match(text, /\*\*Date:\*\* \d{4}-\d{2}-\d{2}\n/);

  // An id the catalog already lists is not added again; with nothing new, there is no commit.
  const same = await realOps.commitAdrs(worktree, [], [{ id: "slack-client", name: "Slack messages", path: "src/slack.ts", use: "again" }]);
  assert.deepEqual(same, { head, skipped: ["add slack-client: the catalog already lists slack-client"] }, "no commit for a duplicate entry");
  assert.equal((await readFile(join(worktree, ".factory/docs/primitives.yaml"), "utf8")).match(/id: slack-client/g)?.length, 1);

  // An update replaces its entry in place, the others and their order kept; an update whose id is gone is skipped.
  const updated = await realOps.commitAdrs(worktree, [], [
    { id: "job-queue", name: "job queue", path: "src/jobs/", use: "slow work, retried", update: true },
    { id: "gone", name: "gone", path: "src/gone.ts", use: "nothing", update: true },
    { id: "cache", name: "cache", path: "src/cache.ts", use: "memoised lookups" },
  ]);

  assert.deepEqual(updated.skipped, ["update gone: the catalog no longer lists gone"]);
  assert.equal(
    await readFile(join(worktree, ".factory/docs/primitives.yaml"), "utf8"),
    "# Building blocks\n- id: job-queue\n  name: job queue\n  path: src/jobs/\n  use: slow work, retried\n- id: slack-client\n  name: slack client\n  path: src/slack.ts\n  use: every Slack call\n  adrs:\n    - 0005\n- id: cache\n  name: cache\n  path: src/cache.ts\n  use: memoised lookups\n",
    "updated in place, added at the end",
  );
  assert.equal(git(worktree, "diff", "--name-only", "HEAD^", "HEAD"), ".factory/docs/primitives.yaml");
});
