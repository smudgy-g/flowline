import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const ADR = (title: string, status = "accepted") =>
  `# ${title}\n\n- **Status:** ${status}\n\n## Decision\n\n${title} body.\n`;

// Real git: the base branch's ADRs are read at a pinned commit, and approved drafts land on the pushed task branch in
// a commit of their own, numbered after whatever the base branch has by then.
test("ADRs are read from the base branch and committed alone, numbered on from the base branch", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "factory-adrs-")));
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
    "# Building blocks\nversion: 1\ngroups:\n  - id: jobs\n    name: Background work\nprimitives:\n  # --- jobs\n  - id: cron\n    group: jobs\n    name: cron\n    summary: timed work\n    code: [src/cron/]\n    adrs: [.factory/docs/adrs/0001-use-cron.md]\n  - id: job-queue\n    group: jobs\n    name: job queue\n    summary: slow work\n    code: [src/jobs/]\n    adrs: [.factory/docs/adrs/0003-a-queue.md]\n",
  );
  await writeFile(
    join(base, ".factory/docs/context.yaml"),
    "# Terms\nversion: 1\nterms:\n  - id: basket\n    term: Basket\n    meaning: an order\n    adrs: []\n  # carts are baskets\n  - id: cart\n    term: Cart\n    meaning: a basket\n    adrs: []\n",
  );
  await adr(base, "0001-use-cron.md", ADR("0001: Use cron"));
  await adr(base, "0002-no-queue.md", ADR("0002: No queue", "superseded by 0003"));
  await adr(base, "0003-a-queue.md", ADR("0003: A queue"));
  await mkdir(join(base, ".factory/templates"));
  await writeFile(join(base, ".factory/templates/pr.md"), "## What\n\n{{acceptance}}\n");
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
  assert.equal(known.prTemplate, "## What\n\n{{acceptance}}", "the project's PR template replaces the package's");
  assert.match(known.primitives ?? "", /name: job queue/);
  assert.match(known.context ?? "", /id: basket/);
  const none = await realOps.knowledge(bare);
  assert.match(none.prTemplate, /^## Intent/, "no project template: the package's");
  assert.deepEqual([none.adrs, none.primitives, none.retired, none.context, none.retiredTerms], [[], "", "", "", ""], "missing files: nothing");

  const slack = { id: "slack-client", group: "msg", groupName: "Messaging", name: "slack client", summary: "every Slack call", code: ["src/slack/"], docs: [], adrs: [".factory/docs/adrs/0005-retry-slack-by-hand.md"] };

  const { head, skipped } = await realOps.commitAdrs(
    worktree,
    ["# NNNN: Retry Slack by hand\n\n- **Status:** accepted\n- **Date:** YYYY-MM-DD\n\n## Decision\n\nNo automatic retry."],
    [slack, { id: "cron", retire: { reason: "the queue runs timed work" } }],
    [
      { id: "order", term: "Order", meaning: "a paid basket", adrs: [] },
      { id: "basket", term: "Basket", meaning: "an order before checkout", not: "an order", adrs: [], update: true },
      { id: "cart", retire: { reason: "it is a basket" } },
    ],
    "42-item",
  );

  assert.deepEqual(skipped, []);
  assert.equal(git(worktree, "rev-parse", "HEAD^"), coder, "after the coder's change");
  assert.equal(
    git(worktree, "diff", "--name-only", "HEAD^", "HEAD"),
    ".factory/docs/adrs/0005-retry-slack-by-hand.md\n.factory/docs/context.yaml\n.factory/docs/primitives.yaml\n.factory/docs/retired/context.yaml\n.factory/docs/retired/primitives.yaml",
    "the ADR, the catalog, the glossary and the retired entries and terms, nothing else",
  );
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(
    await readFile(join(worktree, ".factory/docs/primitives.yaml"), "utf8"),
    "# Building blocks\nversion: 1\ngroups:\n  - id: jobs\n    name: Background work\n  - id: msg\n    name: Messaging\nprimitives:\n  # --- jobs\n  - id: job-queue\n    group: jobs\n    name: job queue\n    summary: slow work\n    code: [ src/jobs/ ]\n    adrs: [ .factory/docs/adrs/0003-a-queue.md ]\n  - id: slack-client\n    group: msg\n    name: slack client\n    summary: every Slack call\n    code:\n      - src/slack/\n    docs: []\n    adrs:\n      - .factory/docs/adrs/0005-retry-slack-by-hand.md\n",
    "the new group added with its entry, the retired one moved out with the comment kept, the rest as written",
  );
  assert.equal(
    await readFile(join(worktree, ".factory/docs/retired/primitives.yaml"), "utf8"),
    `# Primitives retired by Flowline work items, moved here from ../primitives.yaml with when, by which item and\n# why. Kept for their history and never path-checked; their ids stay taken.\n\nversion: 1\nprimitives:\n  - id: cron\n    group: jobs\n    name: cron\n    summary: timed work\n    code:\n      - src/cron/\n    adrs:\n      - .factory/docs/adrs/0001-use-cron.md\n    retired: ${today}\n    item: 42-item\n    reason: the queue runs timed work\n`,
  );
  assert.equal(
    await readFile(join(worktree, ".factory/docs/context.yaml"), "utf8"),
    "# Terms\nversion: 1\nterms:\n  - id: basket\n    term: Basket\n    meaning: an order before checkout\n    not: an order\n    adrs: []\n  # carts are baskets\n  - id: order\n    term: Order\n    meaning: a paid basket\n    adrs: []\n",
    "updated in place, the retired term moved out with its comment kept, the new one added at the end",
  );
  assert.equal(
    await readFile(join(worktree, ".factory/docs/retired/context.yaml"), "utf8"),
    `# Terms retired by Flowline work items, moved here from ../context.yaml with when, by which item and why. Kept\n# for their history; their ids stay taken.\n\nversion: 1\nterms:\n  - id: cart\n    term: Cart\n    meaning: a basket\n    adrs: []\n    retired: ${today}\n    item: 42-item\n    reason: it is a basket\n`,
  );
  assert.equal(git(root, "--git-dir", "origin.git", "rev-parse", "42-item"), head, "pushed");
  const text = await readFile(join(worktree, ".factory/docs/adrs/0005-retry-slack-by-hand.md"), "utf8");
  assert.match(text, /^# 0005: Retry Slack by hand\n/);
  assert.match(text, /\*\*Date:\*\* \d{4}-\d{2}-\d{2}\n/);

  // An id the catalog or the retired file lists is not added again; with nothing new, there is no commit.
  const same = await realOps.commitAdrs(
    worktree,
    [],
    [slack, { ...slack, id: "cron", group: "jobs" }],
    [{ id: "cart", term: "Cart", meaning: "back", adrs: [] }, { id: "gone", retire: { reason: "r" } }],
    "42-item",
  );

  assert.deepEqual(
    same,
    {
      head,
      skipped: [
        "add slack-client: the catalog already lists slack-client",
        "add cron: .factory/docs/retired/primitives.yaml lists cron, and ids stay taken",
        "add cart: .factory/docs/retired/context.yaml lists cart, and ids stay taken",
        "retire gone: the glossary no longer lists gone",
      ],
    },
    "no commit for a duplicate entry",
  );

  // An update replaces its entry in place; an add goes after its group's entries; a change whose id is gone, or an
  // add in a group the catalog lacks with no groupName, is skipped.
  const entry = { group: "jobs", docs: [], adrs: [] };

  const updated = await realOps.commitAdrs(
    worktree,
    [],
    [
      { ...entry, id: "job-queue", name: "job queue", summary: "slow work, retried", code: ["src/jobs/"], update: true },
      { ...entry, id: "gone", name: "gone", summary: "nothing", code: ["src/gone.ts"], update: true },
      { id: "gone", retire: { reason: "r" } },
      { ...entry, id: "cache", name: "cache", summary: "memoised lookups", code: ["src/cache/"] },
      { ...entry, id: "toast", group: "ui", name: "toast", summary: "errors", code: ["src/toast/"] },
    ],
    [],
    "42-item",
  );

  assert.deepEqual(updated.skipped, [
    "update gone: the catalog no longer lists gone",
    "retire gone: the catalog no longer lists gone",
    "add toast: group ui is not in the catalog",
  ]);
  assert.match(
    await readFile(join(worktree, ".factory/docs/primitives.yaml"), "utf8"),
    /  # --- jobs\n  - id: job-queue\n    group: jobs\n    name: job queue\n    summary: slow work, retried\n    code:\n      - src\/jobs\/\n    docs: \[\]\n    adrs: \[\]\n  - id: cache\n[\s\S]*\n  - id: slack-client\n/,
    "updated in place, the comment kept, added after its group",
  );
  assert.equal(git(worktree, "diff", "--name-only", "HEAD^", "HEAD"), ".factory/docs/primitives.yaml");
});
