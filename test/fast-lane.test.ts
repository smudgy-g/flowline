// Drives the whole fast lane with fake side effects, through the same run helpers the CLI uses.
// A new factory per command, sharing one database file, mirrors one `fx` process per command.
import "./workflow-profile.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Ops } from "../src/fast-lane.ts";
import { addFriction, checkHash, parseUnfinished, type Friction, type UatReport } from "../src/rules.ts";
import { boardRoutes, card, crashedToken } from "../src/board.ts";
import { libSqlStore } from "../src/runner.ts";
import { createFactory, laneState, restart, resume, runIdFor, stackState, start, view } from "../src/runs.ts";
import type { StackOps } from "../src/stack.ts";
import { config } from "../src/config.ts";
import { submittedIn } from "./fake-agent.ts";

const PR_TEMPLATE = readFileSync(new URL("../templates/pr.md", import.meta.url), "utf8");

/** Where the board shows a run. */
const pick = (c: { column: string; kind: string; status: string } | null) =>
  c && { column: c.column, kind: c.kind, status: c.status };

const READY =
  "### Why\n\nCustomers wait forever.\n\n### Outcome\n\nInquiries answer within a second.\n\n### Acceptance\n\n- An inquiry gets a reply while Slack is down.\n\n### Lane\n\nfast lane";

function fakeWorld() {
  const calls: string[] = [];

  const world = {
    files: ["server/a.ts"],
    /** Changed files the change deletes. */
    deleted: [] as string[],
    digest: "d1",
    gateFailures: 1,
    uatResults: ["client", "passed"] as Array<
      "client" | "passed" | "infrastructure"
    >,
    reviewReplies: [] as string[],
    pushed: "",
    history: [] as string[],
    prompts: [] as string[],
    plannerReply: "no json",
    /** Planner replies used first, in order; then plannerReply. */
    plannerReplies: [] as string[],
    /** The planner's checks of a plan, in order; then ready. */
    checkReplies: [] as string[],
    /** Answers review calls by prompt when set (parallel reviewers), else reviewReplies in order. */
    reviewer: undefined as undefined | ((prompt: string) => string | undefined),
    issueBody: READY,
    /** Sections written into the item (a split's PRs in order). */
    sections: [] as string[],
    splits: [] as string[],
    memberPrs: [] as string[],
    claims: [] as number[],
    /** How many more coder calls edit the worktree (change its fingerprint). */
    coderEdits: Infinity,
    /** The coder's replies, in order; "done" once they run out. */
    coderReplies: [] as string[],
    /** Pause requests: "all" or run ids. */
    pauses: new Set<string>(),
    /** Called after each coder call (a test pauses from here). */
    afterCoder: () => {},
    baselines: [] as string[],
    /** The base branch's ADRs, and the drafts Flowline committed. */
    adrs: [] as Array<{ name: string; text: string }>,
    committedAdrs: [] as string[][],
    /** The base branch's catalog and glossary ("" when missing), and the entries and terms Flowline committed. */
    primitives: "",
    retired: "",
    context: "",
    retiredTerms: "",
    committedPrimitives: [] as unknown[][],
    committedTerms: [] as unknown[][],
    committedFor: [] as string[],
    skipped: undefined as string[] | undefined,
    comments: [] as string[],
    friction: null as Friction | null,
    /** The change's size each round, as the PR limit counts it. */
    size: 10,
    /** The tester's reply, the check it wrote last, and the trial's result for it on the base branch. */
    testerReply:
      '```json\n{"assertions":["An inquiry gets a reply while Slack is down"],"assumptions":["A Contact page at /contact"]}\n```',
    check: {} as Record<string, string>,
    trial: "fail" as "pass" | "fail" | "error" | "unreported",
    /** The check hash each UAT run was given. */
    uatChecks: [] as Array<string | undefined>,
    /** The base branch's merged checks, the regression checks each UAT run was given, and those that fail. */
    merged: {} as Record<string, Record<string, string>>,
    uatRegression: [] as string[][],
    adapterSkipsChecks: false,
    failing: [] as string[],
    /** The item's checks Flowline committed to the regression suite. */
    checkCommits: [] as Array<{ item: string; hash: string; covers: string[] }>,
  };

  const clean =
    '```json\n{"findings":[{"severity":"low","file":"a.ts","line":3,"description":"nit"}]}\n```';

  const ops: Ops = {
    paused: async (runId) => world.pauses.has("all") || world.pauses.has(runId),
    readIssue: async (number) => ({
      number,
      title: "Inquiries hang when Slack is down",
      body: world.issueBody,
      url: "u",
      author: "adam",
      comments: [...world.comments],
    }),
    claim: async (n) => {
      world.claims.push(Number(n));
    },
    branchExists: async () => false,
    uatBaseline: async (at, after) => {
      if (at && after && /^0+$/.test(at)) throw new Error("only forward");

      return at ?? "f".repeat(40);
    },
    provision: async (branch, base, tester) => {
      calls.push(`provision ${branch} on ${base}${tester ? " with the tester's logins" : ""}`);
      return `/wt/${branch}`;
    },
    checkWorktree: async () => {},
    runPi: async (_wt, role, prompt, section) => {
      world.prompts.push(`${role}: ${prompt}`);

      if (role === "coder" && world.coderEdits-- > 0)
        world.digest = `d${world.prompts.length}`;

      if (role === "coder") world.afterCoder();

      calls.push(
        `pi ${role}${prompt.match(/## This call: (step \d+ of \d+)/)?.[1].replace(/^/, " ") ?? ""}${role === "coder" && prompt.includes("Fix this") ? " (with feedback)" : ""}`,
      );

      const reply =
        role === "review"
          ? (world.reviewer?.(prompt) ?? world.reviewReplies.shift() ?? clean)
          : section === "check"
            ? (world.checkReplies.shift() ?? '```json\n{"blocking":[],"minor":[]}\n```')
            : role === "planner"
            ? (world.plannerReplies.shift() ?? world.plannerReply)
            : (world.coderReplies.shift() ?? "done");

      return { reply, submitted: submittedIn(section, reply) };
    },
    inspect: async () => ({ files: world.files, sensitive: [], deleted: world.deleted }),
    fingerprint: async () => world.digest,
    diff: async () => 'diff --git a/x b/x',
    changeSize: async () => ({ lines: world.size, files: [{ file: "server/a.ts", lines: world.size }] }),
    runGates: async () =>
      world.gateFailures-- > 0
        ? { ok: false, gate: "typecheck", output: "TS2322" }
        : { ok: true },
    commitAndPush: async () => {
      calls.push("push");
      world.pushed = `sha${calls.length}`;
      return world.pushed;
    },
    pushedHead: async () => world.pushed,
    writeCheck: async (_item, _base, prompt, revise) => {
      world.prompts.push(`tester: ${prompt}`);
      calls.push(`tester${revise ? " revise" : ""} on ${_base}`);
      world.check = { run: `#!/bin/sh\nplaywright test # ${world.prompts.length}` };
      return { reply: world.testerReply, files: world.check };
    },
    saveCheck: async (_item, files) => {
      world.check = files;
    },
    trialCheck: async (item) => {
      calls.push("trial");
      return {
        ref: "origin/main",
        commit: "b".repeat(40),
        pass: world.trial === "pass",
        detail: world.trial === "fail" ? "No reply while Slack is down" : "Ran",
        ...(world.trial !== "unreported" && { checks: { [item]: world.trial } }),
      };
    },
    runUat: async (branch, baseline, check, regression = {}) => {
      world.baselines.push(baseline);
      world.uatChecks.push(check);
      world.uatRegression.push(Object.keys(regression));
      const failing = world.failing.filter((name) => name in regression);
      const kind = world.uatResults.shift()!;
      calls.push(`uat ${kind}`);

      if (kind === "infrastructure") throw new Error("Acceptance worker unavailable");

      const report: UatReport = {
        ref: branch,
        commit: world.pushed,
        pass: kind === "passed" && !failing.length,
        detail: kind === "client" ? "customer inquiry timed out" : failing.length ? `${failing.join(", ")} failed` : "Passed",
        checks: world.adapterSkipsChecks ? undefined : {
          ...Object.fromEntries(Object.keys(regression).map((name) => [name, failing.includes(name) ? "fail" : "pass"])),
          ...(check && { [branch]: kind === "passed" ? "pass" : "fail" }),
        },
      };

      return { run: "run-x", report };
    },
    mergedChecks: async () => structuredClone(world.merged),
    commitCheck: async (_wt, item, hash, covers) => {
      calls.push("check commit");
      world.checkCommits.push({ item, hash, covers });
      world.pushed = `check${calls.length}`;
      return world.pushed;
    },
    openDraftPr: async () => {
      calls.push("pr");
      return "https://github.com/x/pull/1";
    },
    commentOnIssue: async (n, text) => {
      calls.push(`comment #${n} ${text}`);
      world.comments.push(text);
    },
    record: async (_worktree, title) => {
      world.history.push(title);
    },
    friction: async (_worktree, delta) => {
      world.friction = addFriction(world.friction, delta);
    },
    frictionOf: async () => world.friction,
    checkSkills: async (_wt, skills) => {
      calls.push(`skills ${skills.length}`);
    },
    updateIssueSection: async (n, name, text) => {
      calls.push(`#${n} ${name}`);
      world.sections.push(text);
    },
    removeWorktree: async (worktree) => {
      calls.push(`remove ${worktree}`);
    },
    knowledge: async () => ({ adrs: world.adrs, adrTemplate: "# NNNN: Short title", prTemplate: PR_TEMPLATE, primitives: world.primitives, retired: world.retired, context: world.context, retiredTerms: world.retiredTerms }),
    commitAdrs: async (_wt, drafts, primitives, terms, item) => {
      calls.push("adrs");
      world.committedFor.push(item);
      world.committedAdrs.push(drafts);
      world.committedPrimitives.push(primitives);
      world.committedTerms.push(terms);
      world.pushed = `adr${calls.length}`;
      return { head: world.pushed, skipped: world.skipped ?? [] };
    },
    recordMemberPr: async (base, member, pr) => {
      world.memberPrs.push(`${base} #${member}: ${pr.url}`);
    },
    recordSplit: async (base, member, parts) => {
      world.splits.push(`${base} #${member}: ${parts.map((p) => `${p.title} [${p.acceptance?.join("; ")}]`).join(" | ")}`);
    },
  };

  return { ops, calls, world };
}

/** A catalog entry in group `g`, and a catalog of entries in Kody's shape. */
const prim = (id: string, code: string, summary = "s", name = id) => ({ id, group: "g", name, summary, code: [code], docs: [], adrs: [] });

const catalogOf = (...entries: ReturnType<typeof prim>[]) =>
  `version: 1\ngroups:\n  - id: g\n    name: General\nprimitives:\n${entries.map((e) => `  - id: ${e.id}\n    group: g\n    name: ${e.name}\n    summary: ${e.summary}\n    code: [${e.code[0]}]\n    adrs: []\n`).join("")}`;

const plan = {
  summary: "Fail fast when Slack is down",
  tests: "inquiry returns 200 with Slack unreachable",
};

test("fast lane: plan, retry on test failure, approve, UAT replan, draft PR", async () => {
  const { ops, calls, world } = fakeWorld();
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db); // a fresh process per command
  const id = runIdFor("1412");

  let v = await start(fx(), "1412");
  assert.equal(v.waiting?.kind, "plan");
  assert.deepEqual(world.claims, [1412]);
  assert.deepEqual(pick(await card(fx(), id)), {
    column: "Plan",
    kind: "needs",
    status: "Agree a plan",
  });
  await assert.rejects(start(fx(), "1412"), /already has a run/);

  v = await resume(fx(), id, { plan });
  assert.equal(v.waiting?.kind, "plan-approval");
  v = await resume(fx(), id, { approve: true });
  // Implement, typecheck fails, implement again with the failure, tests pass, review clear: outcome gate.
  assert.equal(v.waiting?.kind, "outcome-approval");
  assert.equal(v.waiting?.digest, world.digest);

  // The written history: the plan, each round's coder, size, checks and review, in order.
  assert.deepEqual(world.history, [
    "You approved the plan for 1412: Inquiries hang when Slack is down",
    "Round 1 · coder",
    "Round 1 · 10 changed lines (limit 400)",
    'Round 1 · checks failed at "typecheck"',
    "Round 2 · coder",
    "Round 2 · 10 changed lines (limit 400)",
    "Round 2 · checks passed",
    "Round 2 · review: nothing blocking",
  ]);
  assert.deepEqual(pick(await card(fx(), id)), {
    column: "Your OK",
    kind: "needs",
    status: "Approve the change",
  });
  assert.deepEqual(calls.slice(0, 6), [
    "provision 1412-inquiries-hang-slack-down on main",
    "pi planner",
    "pi planner",
    "pi coder",
    "pi coder (with feedback)",
    "pi review",
  ]);

  // An edit while the gate waits invalidates the approval (FEEDBACK 24).
  world.digest = "d2";
  v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "changed");
  v = await resume(fx(), id, { reject: "someone edited it" });
  // Back through implement → test → review; the approval is asked for what was tested.
  assert.equal(v.waiting?.kind, "outcome-approval");
  assert.equal(v.waiting?.digest, world.digest);
  v = await resume(fx(), id, { approve: true });
  // Pushed, UAT failed on a journey: back to plan with the failure.
  assert.equal(v.waiting?.kind, "plan");
  assert.match(v.waiting!.message, /customer inquiry/);

  v = await resume(fx(), id, { plan });
  v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "outcome-approval");
  v = await resume(fx(), id, { approve: true });
  assert.equal(v.status, "success");
  assert.equal(v.prUrl, "https://github.com/x/pull/1");
  assert.deepEqual(pick(await card(fx(), id)), {
    column: "Draft PR",
    kind: "done",
    status: "Draft PR open",
  });
  assert.deepEqual(calls.slice(-4), [
    "push",
    "uat passed",
    "pr",
    "comment #1412 Draft PR: https://github.com/x/pull/1",
  ]);
});

test("acceptance off: no UAT; the change is delivered after its approval and the PR says it is not acceptance-tested", async () => {
  const { ops, calls, world } = fakeWorld();
  world.issueBody = `${READY}\n\n### Acceptance mode\n\noff`;
  world.merged = { "10-slack": { run: "#!/bin/sh", covers: "server/a.ts\n" } }; // off runs no regression checks either
  let prBody = "";

  ops.openDraftPr = async (_wt, _title, body) => {
    prBody = body;
    return "https://github.com/x/pull/1";
  };

  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("31");

  let v = await start(fx(), "31");
  v = await resume(fx(), id, { plan });
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.match((await card(fx(), id))!.lane!.acceptance!.note, /Acceptance off: not acceptance-tested/);
  await resume(fx(), id, { approve: true });
  v = await resume(fx(), id, { approve: true });

  assert.equal(v.status, "success");
  assert.ok(!calls.some((c) => c.startsWith("uat")));
  assert.deepEqual(world.uatRegression, []);
  assert.ok(calls.includes("push"));
  assert.ok(world.history.includes("UAT skipped"));
  assert.match(prBody, /## Verification\n\n- Not acceptance-tested: acceptance is off for this item\./);
  assert.deepEqual(world.memberPrs, [], "not a stack member");
  assert.equal((await card(fx(), id))!.lane!.acceptance!.level, "off");
});

test("a stack member's delivered PR is recorded for the stack's own PR", async () => {
  const { ops, world } = fakeWorld();
  world.issueBody = `${READY}\n\n### Acceptance mode\n\noff`;
  ops.openDraftPr = async () => "https://github.com/x/pull/2";
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);

  await start(fx(), "32", "stack/portal-dashboard");
  await resume(fx(), runIdFor("32"), { plan });
  await resume(fx(), runIdFor("32"), { approve: true });
  assert.equal((await resume(fx(), runIdFor("32"), { approve: true })).status, "success");
  assert.deepEqual(world.memberPrs, ["stack/portal-dashboard #32: https://github.com/x/pull/2"]);
});

const FULL = `${READY}\n\n### Implementation plan\n\n1. Add the Slack timeout in server/a.ts\n\n### Acceptance mode\n\nfull`;

test("acceptance full: the tester writes the check from the item alone while the plan is checked; one approval; the coder gets its assumptions, UAT its pinned hash", async () => {
  const { ops, calls, world } = fakeWorld();
  world.issueBody = FULL;
  world.uatResults = ["passed"];
  world.testerReply = world.testerReply.replace("}\n```", ',"covers":["web/styles/**"]}\n```');
  let prBody = "";

  ops.openDraftPr = async (_wt, _title, body) => {
    prBody = body;
    return "https://github.com/x/pull/1";
  };

  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("32");

  let v = await start(fx(), "32");
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.deepEqual(calls.slice(1, 4).sort(), ["pi planner", "tester on main", "trial"]);

  // The tester sees the item's Why, Outcome and criteria, never the plan.
  const tester = world.prompts.find((p) => p.startsWith("tester: "))!;
  assert.match(tester, /An inquiry gets a reply while Slack is down/);
  assert.doesNotMatch(tester, /Slack timeout|Implementation plan/);

  // One card: the plan, the level and the check, its trial on the base branch, assertions, assumptions and script.
  const c = (await card(fx(), id))!;
  assert.equal(c.waiting?.kind, "plan-approval");
  assert.ok(c.waiting?.plan);
  assert.match(c.lane!.acceptance!.note, /the item's own check, written by the tester/);
  assert.equal(c.lane!.check!.trial, "fails");
  assert.deepEqual(c.lane!.check!.assertions, ["An inquiry gets a reply while Slack is down"]);
  assert.deepEqual(c.lane!.check!.assumptions, ["A Contact page at /contact"]);
  assert.ok(world.history.includes("The tester wrote the check: it fails on the base branch, as it should before the change"));

  v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "outcome-approval");
  assert.equal((await laneState(fx(), id))!.check!.approved, true);

  const coder = world.prompts.filter((p) => p.startsWith("coder: "));
  assert.ok(coder.length && coder.every((p) => p.includes("- A Contact page at /contact")));
  assert.ok(!coder.some((p) => p.includes("playwright")), "the coder never sees the script");

  v = await resume(fx(), id, { approve: true });
  assert.equal(v.status, "success");
  assert.deepEqual(world.uatChecks, [checkHash(world.check)]);
  assert.match(prBody, /Acceptance level full/);

  // Delivered, the approved check joins the regression suite in a commit of its own, with the tester's extra covers.
  assert.deepEqual(world.checkCommits, [
    { item: "32-inquiries-hang-slack-down", hash: checkHash(world.check), covers: ["web/styles/**"] },
  ]);
  assert.ok(world.history.indexOf("Added the item's check to the regression suite") < world.history.indexOf("Draft PR opened"));
  assert.ok(world.history.includes("Draft PR opened"));
  assert.deepEqual(c.lane!.check!.covers, ["web/styles/**"]);
});

const merged = {
  "10-slack": { run: "#!/bin/sh", covers: "server/a.ts\n" },
  "11-styles": { run: "#!/bin/sh", covers: "web/**\n" },
};

test("regression: merged checks run when their covers match a changed file, all of them on acceptance.runAllWhen; build commits no check", async (t) => {
  const { ops, calls, world } = fakeWorld();
  world.merged = merged;
  world.uatResults = ["passed"];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("36");

  await start(fx(), "36");
  await resume(fx(), id, { plan });
  await resume(fx(), id, { approve: true });
  const v = await resume(fx(), id, { approve: true });
  assert.equal(v.status, "success");
  assert.deepEqual(world.uatChecks, [undefined], "build: no own check");
  assert.deepEqual(world.uatRegression, [["10-slack"]]);
  assert.deepEqual((await laneState(fx(), id))!.regression, { "10-slack": "covers server/a.ts" });
  assert.deepEqual((await card(fx(), id))!.lane!.regression, { "10-slack": "covers server/a.ts" });
  assert.ok(!calls.includes("check commit"));

  const before = config.acceptance.runAllWhen;
  config.acceptance.runAllWhen = ["**/pnpm-lock.yaml"];
  t.after(() => (config.acceptance.runAllWhen = before));
  const all = fakeWorld();
  all.world.merged = merged;
  all.world.files = ["pnpm-lock.yaml"];
  all.world.uatResults = ["passed"];
  const db2 = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx2 = () => createFactory(all.ops, db2);
  await start(fx2(), "37");
  await resume(fx2(), runIdFor("37"), { plan });
  await resume(fx2(), runIdFor("37"), { approve: true });
  await resume(fx2(), runIdFor("37"), { approve: true });
  assert.deepEqual(all.world.uatRegression, [["10-slack", "11-styles"]]);
  assert.equal((await laneState(fx2(), runIdFor("37")))!.regression!["11-styles"], "pnpm-lock.yaml matches acceptance.runAllWhen");
});

test("a failing regression check goes back to the coder; failing twice it stops with Fix the code only", async () => {
  const { ops, world } = fakeWorld();
  world.merged = merged;
  world.failing = ["10-slack"];
  world.gateFailures = 0;
  world.uatResults = ["passed", "passed", "passed"];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("38");

  const build = async () => {
    let v = await view(fx(), id);

    if (v!.waiting?.kind === "plan") v = await resume(fx(), id, { plan });

    await resume(fx(), id, { approve: true });
    return resume(fx(), id, { approve: true });
  };

  await start(fx(), "38");
  let v = await build();
  assert.equal(v.waiting?.kind, "plan", "back through the lane, like any UAT failure");
  assert.equal((await laneState(fx(), id))!.feedback, "10-slack failed");
  v = await build();
  assert.equal(v.waiting?.kind, "check-failed");
  assert.equal(v.waiting!.own, false);
  assert.match(v.waiting!.message, /regression check 10-slack failed twice[\s\S]*on the base branch by hand/);

  v = await resume(fx(), id, { fix: "check" });
  assert.equal(v.waiting?.kind, "check-failed", "a merged check is not revised here");

  v = await resume(fx(), id, { fix: "code", note: "Keep the Slack client's retry" });
  assert.equal(v.waiting?.kind, "plan");
  world.failing = [];
  v = await build();
  assert.equal(v.status, "success");
});

test("the check's trial: one that passes on the base branch is flagged, one that errors is reported", async () => {
  for (const [trial, said] of [
    ["pass", "it already passes on the base branch — it does not test this change"],
    ["error", "it could not run on the base branch"],
  ] as const) {
    const { ops, world } = fakeWorld();
    world.issueBody = FULL;
    world.trial = trial;
    const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
    const fx = () => createFactory(ops, db);

    await start(fx(), "33");
    assert.ok(world.history.includes(`The tester wrote the check: ${said}`));
    assert.equal((await card(fx(), runIdFor("33")))!.lane!.check!.trial, trial === "pass" ? "passes" : "cannot-run");
  }
});

test("a trial the adapter did not report stops the run before the plan approval; retry with --baseline picks up the fixed adapter", async () => {
  const { ops, world } = fakeWorld();
  world.issueBody = FULL;
  world.trial = "unreported";
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("35");

  let v = await start(fx(), "35");
  assert.equal(v.waiting?.kind, "error");
  assert.match(v.waiting!.message, /did not report running 35-[\w-]+: its checks section must run each \$CHECKS\/\*\/run \(flowline setup acceptance\)/);

  world.trial = "fail";
  v = await resume(fx(), id, { retry: true, baseline: "a".repeat(40) });
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.equal((await laneState(fx(), id))!.baseline, "a".repeat(40));
  assert.equal((await laneState(fx(), id))!.check!.trial, "fails");
});

test("a UAT the adapter passed without reporting the item's check stops for the human instead of going back to the coder", async () => {
  const { ops, calls, world } = fakeWorld();
  world.issueBody = FULL;
  world.uatResults = ["passed", "passed"];
  world.adapterSkipsChecks = true;
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("36");

  await start(fx(), "36");
  await resume(fx(), id, { approve: true });
  let v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "error");
  assert.match(v.waiting!.message, /did not report running 36-[\w-]+: its checks section must run each \$CHECKS\/\*\/run \(flowline setup acceptance\)/);
  assert.ok(!calls.includes("pr"));
  assert.ok(!world.history.some((h) => h.startsWith("UAT passed")));

  world.adapterSkipsChecks = false;
  const coders = calls.filter((c) => c === "pi coder").length;
  v = await resume(fx(), id, { retry: true });
  assert.equal(v.status, "success");
  assert.equal(calls.filter((c) => c === "pi coder").length, coders, "the coder is not sent round");
});

test("at the plan approval the check goes back to the tester alone, or the developer edits it; the plan waits as it was", async () => {
  const { ops, calls, world } = fakeWorld();
  world.issueBody = FULL;
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("34");

  let v = await start(fx(), "34");
  const plan = v.waiting!.plan;
  const planners = calls.filter((c) => c === "pi planner").length;

  v = await resume(fx(), id, { reject: "Check the reply text, not just a 200", to: "tester" });
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.deepEqual(v.waiting?.plan, plan);
  assert.equal(calls.filter((c) => c === "pi planner").length, planners);
  assert.ok(calls.includes("tester revise on main"));
  assert.match(world.prompts.at(-1)!, /Your earlier check is in `.flowline-check\/`[\s\S]*Check the reply text/);

  v = await resume(fx(), id, { checkFiles: { run: "#!/bin/sh\nexit 1" } });
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.equal((await laneState(fx(), id))!.check!.hash, checkHash({ run: "#!/bin/sh\nexit 1" }));
  assert.ok(world.history.includes("You edited the check: it fails on the base branch, as it should before the change"));
});

test("the same check failing twice stops the run: fix the code goes back with a note; fix the check is re-approved, then UAT runs again", async () => {
  const { ops, calls, world } = fakeWorld();
  world.issueBody = FULL;
  world.gateFailures = 0;
  world.uatResults = ["client", "client", "client", "client", "passed"];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("35");

  /** From a plan wait (a UAT failure replans) through the build to UAT. */
  const build = async () => {
    let v = await view(fx(), id);

    if (v!.waiting?.kind === "plan") v = await resume(fx(), id, { plan });

    await resume(fx(), id, { approve: true });
    return resume(fx(), id, { approve: true });
  };

  await start(fx(), "35");
  let v = await build();
  assert.equal(v.waiting?.kind, "plan"); // first failure: back through the lane, as before
  v = await build();
  assert.equal(v.waiting?.kind, "check-failed");
  assert.match(v.waiting!.message, /35-inquiries-hang-slack-down failed twice in a row/);
  assert.deepEqual(pick(await card(fx(), id)), { column: "UAT", kind: "needs", status: "Fix the code or the check" });

  v = await resume(fx(), id, { fix: "code", note: "Time out Slack after 1s" });
  assert.equal(v.waiting?.kind, "plan");
  assert.match(v.waiting!.message, /Time out Slack after 1s/);

  v = await build();
  assert.equal(v.waiting?.kind, "check-failed");
  const testers = calls.filter((c) => c.startsWith("tester")).length;

  v = await resume(fx(), id, { fix: "check", note: "The reply is an email, not a page" });
  assert.equal(v.waiting?.kind, "check-approval");
  assert.equal(calls.filter((c) => c.startsWith("tester")).length, testers + 1);
  assert.equal((await laneState(fx(), id))!.check!.approved, undefined);

  // Approved, the revised check runs on the same change at once, with a fresh count: a failure goes back as before.
  v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "plan");
  assert.equal(calls.filter((c) => c === "push").length, 3);
  v = await build();
  assert.equal(v.status, "success");
  assert.equal(world.uatChecks.at(-1), checkHash(world.check));
});

test("a stack member at acceptance full: its plan and its check are approved together on one card", async () => {
  const { ops, calls, world } = fakeWorld();
  world.issueBody = FULL;
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);

  const v = await start(fx(), "1500", "stack/portal-dashboard");
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.ok(calls.includes("tester on stack/portal-dashboard"));
  const c = (await card(fx(), runIdFor("1500")))!;
  assert.ok(c.waiting?.plan && c.lane?.check);
});

test("a run with no acceptance adapter on the base branch waits at intake, and Retry picks it up once pushed", async () => {
  const { ops, calls } = fakeWorld();
  const missing = "No acceptance adapter on main: run `flowline setup acceptance`, commit and push .factory/acceptance/, then Retry.";
  let pushed = false;

  ops.uatBaseline = async () => {
    if (!pushed) throw new Error(missing);

    return "f".repeat(40);
  };

  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const v = await start(createFactory(ops, db), "9");
  assert.equal(v.waiting?.kind, "error");
  assert.equal(v.waiting?.step, "intake");
  assert.match(v.waiting!.message, /No acceptance adapter on main: run `flowline setup acceptance`/);
  assert.ok(!calls.some((c) => c.startsWith("provision")));

  pushed = true;
  const next = await resume(createFactory(ops, db), v.runId, { retry: true });
  assert.notEqual(next.waiting?.kind, "error");
});

test("the worktree and sandbox are set up before any agent: a failing setup waits there as an error, and Retry carries on", async () => {
  const { ops, calls, world } = fakeWorld();
  world.issueBody = FULL;
  const provision = ops.provision;
  let broken = true;

  ops.provision = async (branch, base, tester) => {
    if (broken) throw new Error("pnpm install --frozen-lockfile: lockfile out of date");

    return provision(branch, base, tester);
  };

  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const v = await start(createFactory(ops, db), "9");
  assert.equal(v.waiting?.kind, "error");
  assert.equal(v.waiting?.step, "provision");
  assert.match(v.waiting!.message, /lockfile out of date/);
  assert.deepEqual(calls, []);
  assert.equal((await card(createFactory(ops, db), v.runId))?.column, "Plan");

  broken = false;
  const next = await resume(createFactory(ops, db), v.runId, { retry: true });
  assert.equal(next.waiting?.kind, "plan-approval");
  assert.equal(calls[0], "provision 9-inquiries-hang-slack-down on main with the tester's logins");
  assert.deepEqual(calls.slice(1, 4).sort(), ["pi planner", "tester on main", "trial"]);
});

test("acceptance off needs no adapter: intake pins the base commit without checking the acceptance inputs", async () => {
  const { ops, world } = fakeWorld();
  world.issueBody = `${READY}\n\n### Acceptance mode\n\noff`;

  ops.uatBaseline = async (_at, _after, inputs = true) => {
    if (inputs) throw new Error("No acceptance adapter on main");

    return "f".repeat(40);
  };

  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const v = await start(createFactory(ops, db), "9");
  assert.notEqual(v.waiting?.kind, "error");
  assert.equal((await laneState(createFactory(ops, db), v.runId))?.baseline, "f".repeat(40));
});

test("past 1.2 × the PR size limit the build stops with the count; Carry on goes to the checks and stops no more", async () => {
  const { ops, calls, world } = fakeWorld();
  world.gateFailures = 0;
  world.size = 480; // at 1.2 × 400: not past it
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("40");

  await start(fx(), "40");
  await resume(fx(), id, { plan });
  let v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "outcome-approval");
  world.size = 481;
  v = await resume(fx(), id, { reject: "rename it" });
  const round = calls.filter((c) => c.startsWith("pi coder")).length;
  assert.equal(v.waiting?.kind, "size-limit");
  assert.match(v.waiting!.message, /481 changed lines, past 480 \(1.2 × the limit of 400\)\. Biggest files: server\/a\.ts \(481\)/);
  assert.equal(v.waiting?.lines, 481);
  assert.deepEqual(pick(await card(fx(), id)), { column: "Code", kind: "needs", status: "Decide on the PR's size" });
  assert.ok(world.history.some((h) => /^Round \d · 481 changed lines \(limit 400\)$/.test(h)));

  // Carry on: no new coder round; the change goes to the checks as it is.
  v = await resume(fx(), id, { approve: true });
  assert.equal(calls.filter((c) => c.startsWith("pi coder")).length, round);
  assert.equal(v.waiting?.kind, "outcome-approval");
  assert.ok(world.history.includes("You carried on past the size limit"));

  // Bigger still after another send-back: no more size stops this run.
  world.size = 900;
  v = await resume(fx(), id, { reject: "and the other one" });
  assert.equal(v.waiting?.kind, "outcome-approval");
  assert.ok(world.history.some((h) => /^Round \d · 900 changed lines/.test(h)));
});

test("with pullRequests.split off the build never stops for size; the count is still recorded", async () => {
  const { ops, world } = fakeWorld();
  world.gateFailures = 0;
  world.size = 900;
  const was = config.pullRequests.split;
  config.pullRequests.split = "off";

  try {
    const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
    const fx = () => createFactory(ops, db);
    const id = runIdFor("41");
    await start(fx(), "41");
    await resume(fx(), id, { plan });
    const v = await resume(fx(), id, { approve: true });
    assert.equal(v.waiting?.kind, "outcome-approval");
    assert.ok(world.history.some((h) => /^Round \d · 900 changed lines \(limit 400\)$/.test(h)));
  } finally {
    config.pullRequests.split = was;
  }
});

test("an item without acceptance criteria stops at intake with a comment naming what is missing", async () => {
  const { ops, calls, world } = fakeWorld();
  world.issueBody = "### Outcome\n\nInquiries answer within a second.\n\n### Acceptance\n\n- \n\n### Lane\n\nfast lane";
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const v = await start(createFactory(ops, db), "8");
  assert.equal(v.waiting?.kind, "error");
  assert.match(v.waiting!.message, /### Why: missing/);
  assert.equal(calls.filter((c) => c.startsWith("comment #8 Not ready")).length, 1);

  // Retry with nothing changed does not repeat the comment; a different gap gets a new one.
  await resume(createFactory(ops, db), v.runId, { retry: true });
  assert.equal(calls.filter((c) => c.startsWith("comment #8 Not ready")).length, 1);
  world.issueBody = `### Why\n\nSlack outages.\n\n${world.issueBody}`;
  await resume(createFactory(ops, db), v.runId, { retry: true });
  assert.equal(calls.filter((c) => c.startsWith("comment #8 Not ready")).length, 2);
  assert.match(calls.find((c) => c.startsWith("comment #8"))!, /- ### Acceptance: no criteria/);
  assert.ok(!calls.some((c) => c.startsWith("provision")));
});

test("fast lane: infrastructure failure waits in UAT and retries; a review that submits nothing asks the driver", async () => {
  const { ops, calls, world } = fakeWorld();
  world.gateFailures = 0;
  world.uatResults = ["infrastructure", "passed"];
  world.reviewReplies = ["looks fine to me", "still no block"]; // the review, then the retry asking it to submit
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("7");

  await start(fx(), "7");
  await resume(fx(), id, { plan });
  let v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "findings");
  v = await resume(fx(), id, {
    findings: [
      { severity: "high", file: "a.ts", line: 1, description: "null deref" },
    ],
  });
  // Blocking finding: implement again with it, then the default (clean) review.
  assert.equal(v.waiting?.kind, "outcome-approval");
  assert.ok(calls.includes("pi coder (with feedback)"));
  v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "error");
  assert.equal(v.waiting?.step, "uat");
  assert.deepEqual(pick(await card(fx(), id)), {
    column: "UAT",
    kind: "stuck",
    status: "A step failed",
  });
  v = await resume(fx(), id, { retry: true });
  assert.equal(v.status, "success");
  assert.equal((await view(fx(), id))?.prUrl, "https://github.com/x/pull/1");
});

test("a stack member builds on its stack branch; anything else is refused", async () => {
  const { ops, calls } = fakeWorld();
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  await start(fx(), "1500", "stack/portal-dashboard");
  await resume(fx(), runIdFor("1500"), { plan });
  await resume(fx(), runIdFor("1500"), { approve: true });
  assert.equal(
    calls[0],
    "provision 1500-inquiries-hang-slack-down on stack/portal-dashboard",
  );
  const bad = await start(fx(), "1501", "--upload-pack=x").catch((e) => e);
  assert.ok(
    bad instanceof Error || bad.status === "failed",
    "a base that is not the configured base or stack/<name> must not run",
  );
  assert.ok(!calls.some((c) => c.includes("1501")));
});

test("a coder round that changes nothing stops with its reply instead of testing", async () => {
  const { ops, calls, world } = fakeWorld();
  world.gateFailures = 0;
  world.files = [];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("8");
  await start(fx(), "8");
  await resume(fx(), id, { plan });
  let v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "no-change");
  assert.equal(v.waiting?.reply, "done");
  assert.equal((await card(fx(), id))?.lane?.coderReply, "done");
  assert.deepEqual(pick(await card(fx(), id)), {
    column: "Code",
    kind: "stuck",
    status: "The coder changed nothing",
  });
  world.files = ["server/a.ts"];
  v = await resume(fx(), id, { retry: true });
  assert.equal(v.waiting?.kind, "outcome-approval");
  assert.equal(calls.filter((c) => c === "pi coder").length, 2);
});

test("a coder that is blocked after earlier rounds stops; --proceed and --baseline take the change to UAT as it is", async () => {
  const { ops, calls, world } = fakeWorld();
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("10");
  await start(fx(), "10");
  await resume(fx(), id, { plan });
  // Round 1 fails a gate; in round 2 the coder edits nothing, though the branch still has round 1's files.
  world.coderEdits = 1;
  let v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "no-change");
  assert.equal(calls.filter((c) => c === "pi coder (with feedback)").length, 1);
  const coderCalls = calls.filter((c) => c.startsWith("pi coder")).length;
  const bad = await resume(fx(), id, { retry: true, proceed: true, baseline: "0".repeat(40) });
  assert.equal(bad.waiting?.kind, "error", "UAT inputs never move backwards");
  v = await resume(fx(), id, { retry: true, proceed: true, baseline: "a".repeat(40), note: "the journey was stale" });
  assert.equal(v.waiting?.kind, "outcome-approval");
  assert.equal(calls.filter((c) => c.startsWith("pi coder")).length, coderCalls, "no coder round");
  assert.ok(world.history.includes("You moved the UAT inputs forward"));
  world.uatResults = ["passed"];
  v = await resume(fx(), id, { approve: true });
  assert.equal(v.status, "success");
  assert.deepEqual(world.baselines, ["a".repeat(40)]);
});

test("after a UAT failure on a stale journey, approving with --baseline moves UAT onto the fixed one", async () => {
  const { ops, world } = fakeWorld();
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("11");
  await start(fx(), "11");
  await resume(fx(), id, { plan });
  await resume(fx(), id, { approve: true });
  let v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "plan", "UAT failed on the journey the run started with");

  await resume(fx(), id, { plan });
  v = await resume(fx(), id, { approve: true, baseline: "a".repeat(40) });
  assert.equal(v.waiting?.kind, "outcome-approval");
  assert.ok(world.history.includes("You moved the UAT inputs forward"));
  // The outcome approval can move it again, still forward only.
  v = await resume(fx(), id, { approve: true, baseline: "b".repeat(40) });
  assert.equal(v.status, "success");
  assert.deepEqual(world.baselines, ["f".repeat(40), "b".repeat(40)]);
});

test("a numbered plan goes to the coder one step per call, then once whole; later rounds only once", async () => {
  const { ops, calls } = fakeWorld();
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("9");
  await start(fx(), "9");
  await resume(fx(), id, {
    plan: {
      summary:
        "Intro.\n\n1. Move the schema.\n- detail\n2. Add the route.\n\nNotes after.",
      tests: "t",
    },
  });
  const v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "outcome-approval");
  // Round 1 (typecheck fails), then round 2 with the failure only.
  assert.deepEqual(
    calls.filter((c) => c.startsWith("pi coder")),
    [
      "pi coder step 1 of 2",
      "pi coder step 2 of 2",
      "pi coder",
      "pi coder (with feedback)",
    ],
  );
});

test("steps the whole-plan call leaves unfinished each get their own call in the same round", async () => {
  const { ops, calls, world } = fakeWorld();
  world.coderReplies = ["step 1 done", "step 2 too big", "step 3 done", "Steps 2 and 3 are missing.\nUnfinished steps: 3, 2, 9"];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("12");
  await start(fx(), "12");
  await resume(fx(), id, {
    plan: { summary: "1. Schema.\n2. Route.\n3. Page.", tests: "t" },
  });
  const v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "outcome-approval");
  // Round 1: each step, the whole plan, then the unfinished steps in order; round 2 (typecheck failed): whole only.
  assert.deepEqual(
    calls.filter((c) => c.startsWith("pi coder")),
    [
      "pi coder step 1 of 3",
      "pi coder step 2 of 3",
      "pi coder step 3 of 3",
      "pi coder",
      "pi coder step 2 of 3",
      "pi coder step 3 of 3",
      "pi coder (with feedback)",
    ],
  );
  assert.ok(world.history.includes("Round 1 · coder, step 2 of 3 again"));
  assert.deepEqual(parseUnfinished("Unfinished steps: none", 3), []);
  assert.deepEqual(parseUnfinished("**Unfinished steps:** 1, 1", 3), [1]);
  assert.deepEqual(parseUnfinished("no line", 3), []);
});

test("a pause stops a run between coder calls and before its next step; resuming carries on", async () => {
  const { ops, calls, world } = fakeWorld();
  world.gateFailures = 0;
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("13");
  await start(fx(), "13");
  await resume(fx(), id, {
    plan: { summary: "1. Schema.\n2. Route.\n3. Page.", tests: "t" },
  });
  // Pausing all while it waits for a person: their answer still goes through, then it stops.
  world.pauses.add("all");
  let v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "paused");
  assert.equal(calls.filter((c) => c.startsWith("pi coder")).length, 0);

  // Resumed, it starts coding; paused after step 1, it stops before step 2.
  world.pauses.clear();

  world.afterCoder = () => {
    world.pauses.add(id);

    world.afterCoder = () => {};
  };

  v = await resume(fx(), id, {});
  assert.equal(v.waiting?.kind, "paused");
  assert.deepEqual(calls.filter((c) => c.startsWith("pi coder")), ["pi coder step 1 of 3"]);

  // Resumed again, it goes on from step 2, not from the start, and not as a retry.
  world.pauses.clear();
  v = await resume(fx(), id, {});
  assert.equal(v.waiting?.kind, "outcome-approval");
  assert.deepEqual(calls.filter((c) => c.startsWith("pi coder")), [
    "pi coder step 1 of 3",
    "pi coder step 2 of 3",
    "pi coder step 3 of 3",
    "pi coder",
  ]);
});

test("a plan without numbered steps is split by the planner; an unusable split leaves it one call", async () => {
  const { ops, calls, world } = fakeWorld();
  world.gateFailures = 0;
  world.plannerReply =
    'Read the code.\n```json\n{"steps":["Move the schema in a.ts","2. Add the route b.ts"]}\n```';
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  await start(fx(), "10");
  await resume(fx(), runIdFor("10"), {
    plan: { summary: "A spec, pasted as is.", tests: "t" },
  });
  await resume(fx(), runIdFor("10"), { approve: true });
  assert.deepEqual(
    calls.filter((c) => c.startsWith("pi coder") || c === "pi planner"),
    [
      "pi planner",
      "pi planner",
      "pi coder step 1 of 2",
      "pi coder step 2 of 2",
      "pi coder",
    ],
  );
  assert.deepEqual((await card(fx(), runIdFor("10")))?.lane?.steps, [
    "1. Move the schema in a.ts",
    "2. Add the route b.ts",
  ]);

  calls.length = 0;
  world.plannerReply = "no json";
  await start(fx(), "11");
  await resume(fx(), runIdFor("11"), {
    plan: { summary: "Another spec.", tests: "t" },
  });
  await resume(fx(), runIdFor("11"), { approve: true });
  assert.deepEqual(
    calls.filter((c) => c.startsWith("pi coder") || c === "pi planner"),
    ["pi planner", "pi planner", "pi coder"],
  );
});

test("a send-back is a decision: later coders and reviewers get it, and its rounds start fresh", async () => {
  const { ops, world } = fakeWorld();
  world.gateFailures = 0;
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("12");

  await start(fx(), "12");
  await resume(fx(), id, { plan });
  let v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "outcome-approval");

  world.prompts.length = 0;
  v = await resume(fx(), id, { reject: "Drop the page limit" });
  assert.equal(v.waiting?.kind, "outcome-approval");

  const review = world.prompts.find((p) => p.startsWith("review: "))!;
  assert.match(review, /human's decisions[\s\S]*1\. Drop the page limit/);
  assert.match(
    world.prompts.find((p) => p.startsWith("coder: "))!,
    /1\. Drop the page limit/,
  );
  assert.equal((await card(fx(), id))?.lane?.cycles, 1);
});

test("reviewers see the last round; a plan conflict waits for the human, whose decision reaches the next round", async () => {
  const { ops, world } = fakeWorld();
  world.gateFailures = 0;
  world.coderReplies = ["round 1 done", "Used one persistent alert wrapper"];
  world.reviewReplies = [
    '```json\n{"findings":[{"severity":"high","file":"a.ts","line":2,"description":"Keep one role=alert wrapper"}]}\n```',
    '```json\n{"findings":[{"severity":"conflict","file":"a.ts","line":2,"description":"Step 2 asks for display:none and a persistent alert"}]}\n```',
  ];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("13");

  await start(fx(), "13");
  await resume(fx(), id, { plan });
  let v = await resume(fx(), id, { approve: true });

  const reviews = world.prompts.filter((p) => p.startsWith("review: "));
  assert.equal(reviews.length, 2);
  assert.doesNotMatch(reviews[0], /## The last round/);
  assert.match(
    reviews[1],
    /## The last round[\s\S]*high a\.ts:2: Keep one role=alert wrapper[\s\S]*The coder replied:\n[\s\S]*Used one persistent alert wrapper/,
  );

  // Round 2's conflict stops the run there, not after six rounds.
  assert.equal(v.waiting?.kind, "cycle-limit");
  assert.match(v.waiting!.message, /reviewers disagree[\s\S]*display:none and a persistent alert[\s\S]*Retry/);
  assert.equal((await card(fx(), id))?.status, "The reviewers disagree");
  assert.equal((await card(fx(), id))?.lane?.cycles, 2);

  world.prompts.length = 0;
  v = await resume(fx(), id, { retry: true, note: "Use display:none with a separate sr-only alert" });
  assert.equal(v.waiting?.kind, "outcome-approval");
  for (const role of ["coder", "review"])
    assert.match(
      world.prompts.find((p) => p.startsWith(`${role}: `))!,
      /1\. Use display:none with a separate sr-only alert/,
    );
});

test("the planner drafts the plan from the issue; the card asks to approve it, with its questions", async () => {
  const { ops, world } = fakeWorld();
  world.plannerReply =
    'Read it.\n```json\n{"summary":"1. Fail fast.\\n2. Log it.","tests":"inquiry returns 200","questions":["Retry Slack later? Default: no."]}\n```';
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);

  const v = await start(fx(), "13");

  assert.equal(v.waiting?.kind, "plan-approval");
  assert.deepEqual(v.waiting?.plan, {
    summary: "1. Fail fast.\n2. Log it.",
    tests: "inquiry returns 200",
  });
  assert.deepEqual(v.waiting?.questions, ["Retry Slack later? Default: no."]);
  assert.equal(world.history[0], "The planner drafted a plan");
});

const PROTECTED =
  '```json\n{"summary":"1. src/a.ts: fail fast.\\n2. .factory/docs/primitives.yaml: change the use line.","tests":"t"}\n```';

test("a drafted plan that edits a protected path goes back to the planner once; refused again, it waits for a plan saying why", async () => {
  const { ops, world } = fakeWorld();
  world.plannerReply = PROTECTED;
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;

  const v = await start(createFactory(ops, db), "14");

  const planner = world.prompts.filter((p) => p.startsWith("planner: "));
  assert.equal(planner.length, 2);
  assert.match(planner[1], /## Your previous draft\n1\. src\/a\.ts[\s\S]*## What the human said[^\n]*\nThe plan edits \.factory\/docs\/primitives\.yaml/);
  assert.deepEqual(world.history, ["The planner's draft was refused"]);
  assert.equal(world.friction!.measured.planRevisions, 1);
  assert.equal(v.waiting?.kind, "plan");
  assert.match(
    v.waiting!.message,
    /\nThe plan edits \.factory\/docs\/primitives\.yaml, which a work item can't change \(paths\.protected\)/,
  );
});

test("a refused draft the planner fixes on its retry waits for approval; a written plan gets the same check", async () => {
  const { ops, world } = fakeWorld();
  world.plannerReplies = [PROTECTED];
  world.plannerReply = '```json\n{"summary":"Scope 1\\n1. src/a.ts: fail fast.","tests":"t"}\n```';
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("15");

  let v = await start(fx(), "15");
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.match((v.waiting!.plan as { summary: string }).summary, /Scope 1/);
  assert.deepEqual(world.history, ["The planner's draft was refused", "The planner drafted a plan"]);

  const bad = { summary: "1. Edit .factory/docs/context.yaml", tests: "t" };
  v = await resume(fx(), id, { plan: bad });
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.match((v.waiting!.plan as { summary: string }).summary, /Scope 1/, "the refused plan is not taken");
  assert.match(v.waiting!.message, /refused[\s\S]*\.factory\/docs\/context\.yaml/);

  const good = { summary: "1. src/a.ts: fail fast.", tests: "t" };
  v = await resume(fx(), id, { plan: good, agent: true });
  assert.deepEqual(v.waiting?.plan, good);
  assert.deepEqual(world.history.slice(2), ["The plan was refused", "Your agent revised the plan"]);
});

const json = (findings: object[], proposedPrs?: string[]) =>
  "```json\n" + JSON.stringify({ findings, ...(proposedPrs && { proposedPrs }) }) + "\n```";

const high = (description: string) => ({
  severity: "high",
  file: "issue",
  line: 0,
  description,
});

const planReply = (n: number) =>
  "```json\n" +
  JSON.stringify({
    summary: `Scope ${n}\n1. step a\n2. step b`,
    tests: "inquiry test",
    questions: [],
  }) +
  "\n```";

test("standard: every plan reviewed, at most two automatic revisions, then it waits with what's open; wider code review", async () => {
  const { ops, calls, world } = fakeWorld();
  world.issueBody = READY.replace("fast lane", "standard");
  world.gateFailures = 0;
  world.plannerReplies = [planReply(1), planReply(2), planReply(3)];
  let architectRounds = 0;

  world.reviewer = (prompt) => {
    if (prompt.startsWith("Review the plan for"))
      return prompt.includes("/skill:plan-fitness")
        ? json([high("no step handles Slack timing out")], ["Fail fast: inquiry route", "Retry later: queue"])
        : json([]);

    if (prompt.includes("/skill:interrogate")) return "no block here";

    if (prompt.startsWith("This call ended without a submission") && prompt.includes("no block here"))
      return "still none";

    if (prompt.includes("/skill:architect"))
      return architectRounds++ ? json([]) : json([high("logic belongs in the service")]);

    return undefined;
  };

  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("1500");

  let v = await start(fx(), "1500");
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.ok(calls.includes("skills 6"));
  // Three drafts, then the planner's check of the last one.
  assert.equal(calls.filter((c) => c === "pi planner").length, 4);
  assert.equal(calls.filter((c) => c === "pi review").length, 12);
  // Later rounds only check the last round's findings were fixed.
  assert.equal(world.prompts.filter((p) => p.startsWith("review:") && p.includes("A follow-up review")).length, 8);
  assert.match((v.waiting!.plan as { summary: string }).summary, /Scope 3/);
  assert.deepEqual(
    (v.waiting!.findings as Array<{ description: string }>).map((f) => f.description),
    ["[plan-fitness] no step handles Slack timing out"],
  );
  assert.deepEqual(v.waiting!.proposedPrs, ["Fail fast: inquiry route", "Retry later: queue"]);
  assert.ok(world.prompts.some((p) => p.startsWith("planner:") && p.includes("What the plan reviewers found")));
  assert.deepEqual(
    world.history.filter((h) => h.startsWith("Plan review") || h.startsWith("The planner revised")),
    [
      "Plan review: 1 to address",
      "The planner revised the plan (revision 1)",
      "Plan review of revision 1: 1 to address",
      "The planner revised the plan (revision 2)",
      "Plan review of revision 2: 1 to address",
    ],
  );

  // Approved with the finding open: coding goes on. The architect's blocking finding goes to the coder; the
  // reviewer that submits nothing is skipped.
  v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "outcome-approval");
  assert.ok(world.history.includes("Round 1 · review: 1 blocking"));
  assert.ok(world.history.includes("Round 1 · skipped reviewers"));
  assert.ok(world.history.includes("Round 2 · review: nothing blocking"));
  assert.ok(
    world.prompts.some((p) => p.startsWith("coder:") && p.includes("[architect] logic belongs in the service")),
  );
  // Two review rounds of four reviewers, plus the one that submits nothing asked again each round.
  assert.equal(
    world.prompts.filter((p) => p.startsWith("review:") && !p.includes("Review the plan for")).length,
    10,
  );
});

test("a fast-lane issue gets no plan review and one code reviewer", async () => {
  const { ops, calls, world } = fakeWorld();
  world.plannerReply = planReply(1);
  world.gateFailures = 0;
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  let v = await start(fx(), "1501");
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.equal(v.waiting?.findings, undefined);
  v = await resume(fx(), runIdFor("1501"), { approve: true });
  assert.equal(v.waiting?.kind, "outcome-approval");
  assert.equal(calls.filter((c) => c === "pi review").length, 1);
  assert.ok(!calls.some((c) => c.startsWith("skills")));
});

/** A planner reply over the PR limit, with two slices each holding its share of the criteria. */
const bigPlan =
  "```json\n" +
  JSON.stringify({
    summary: "Fail fast and alert\n1. route\n2. alert",
    tests: "inquiry test",
    estimate: 900,
    slices: [
      { title: "Fail fast", acceptance: ["An inquiry gets a reply while Slack is down."] },
      { title: "Alert", acceptance: ["Ops hear that Slack is down."] },
    ],
  }) +
  "\n```";

/** Just enough of a stack for a split item: the item's body gains the PRs the lane wrote into it. */
function stackFakes(world: ReturnType<typeof fakeWorld>["world"]) {
  const subs: string[] = [];
  const designs: string[] = [];
  let next = 3000;

  const stackOps = {
    paused: async () => false,
    readIssue: async (number: string) => ({ number, title: "Inquiries hang when Slack is down", body: `${world.issueBody}\n\n### PRs in order\n\n${world.sections.at(-1)}`, url: "u", author: "adam", comments: [] }),
    claim: async () => {},
    commentOnIssue: async () => {},
    createStackBranch: async () => {},
    createSubIssue: async (_parent: string, title: string, body: string) => {
      subs.push(`${title}\n${body}`);
      return String(next++);
    },
    retitleIssue: async () => {},
    updateIssueSection: async () => {},
    withReviewCheckout: async () => { throw new Error("no review"); },
    splitOf: async () => [],
    issueOpen: async () => true,
    closeIssue: async () => {},
    memberPr: async () => null,
    prTemplate: async () => PR_TEMPLATE,
    openStackPr: async () => "",
    record: async () => {},
    saveDesign: async (_branch: string, design: string) => { designs.push(design); },
  } as unknown as StackOps;

  return { stackOps, subs, designs };
}

test("split auto: over the limit, approving the plan makes the item a stack, each PR with its share of the criteria", async () => {
  const { ops, calls, world } = fakeWorld();
  world.plannerReply = bigPlan;
  const { stackOps, subs, designs } = stackFakes(world);
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db, stackOps);
  const id = runIdFor("1502");

  let v = await start(fx(), "1502");
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.deepEqual([v.waiting?.estimate, v.waiting?.limit, v.waiting?.splitMode], [900, 400, "auto"]);
  assert.deepEqual((v.waiting?.slices as Array<{ title: string }>).map((s) => s.title), ["Fail fast", "Alert"]);
  assert.match(world.prompts.at(-1)!, /- estimate: the PR's changed lines[\s\S]*When it is over 400, also give slices/);

  v = await resume(fx(), id, { approve: true });
  assert.equal(v.workflow, "stack");
  assert.ok(calls.includes("#1502 PRs in order"));
  assert.ok(calls.includes("remove /wt/1502-inquiries-hang-slack-down"));
  assert.ok(world.history.includes("You split this into a stack of 2 PRs"));
  assert.deepEqual(designs, ["Fail fast and alert\n1. route\n2. alert\n\nTests:\ninquiry test"]);
  assert.equal((await stackState(fx(), id))?.design, designs[0]);
  assert.match(subs[0], /^1\/2 Fail fast\n[\s\S]*### Acceptance\n\n- An inquiry gets a reply while Slack is down\.\n/);
  assert.match(subs[1], /^2\/2 Alert\n[\s\S]*### Acceptance\n\n- Ops hear that Slack is down\.\n/);

  // Each member then plans on the stack branch, with its own plan approval.
  assert.equal(v.waiting?.kind, "member-running");
  assert.equal((await view(fx(), runIdFor("3000")))?.waiting?.kind, "plan-approval");
  assert.match((await laneState(fx(), runIdFor("3000")))!.base, /^stack\/1502-/);
});

test("split at full: the item's check, approved with the split, is the stack's own for its final check", async () => {
  const { ops, world } = fakeWorld();
  world.issueBody = `${READY}\n\n### Acceptance mode\n\nfull`;
  world.plannerReply = bigPlan;
  const { stackOps } = stackFakes(world);
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db, stackOps);
  const id = runIdFor("1503");

  let v = await start(fx(), "1503");
  assert.equal(v.waiting?.kind, "plan-approval");
  const check = (await laneState(fx(), id))!.check!;
  assert.ok(check && !check.approved);

  v = await resume(fx(), id, { approve: true });
  assert.equal(v.workflow, "stack");
  assert.deepEqual((await stackState(fx(), id))?.check, { ...check, approved: true });
});

test("split ask offers the planner's slices: approving builds it whole, Split makes the stack; off only shows the estimate", async () => {
  const { ops, calls, world } = fakeWorld();
  world.plannerReply = bigPlan;
  world.gateFailures = 0;
  const { stackOps, subs } = stackFakes(world);
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db, stackOps);
  const was = config.pullRequests.split;

  try {
    config.pullRequests.split = "ask";
    let v = await start(fx(), "1504");
    assert.equal(v.waiting?.splitMode, "ask");
    v = await resume(fx(), runIdFor("1504"), { approve: true });
    assert.equal(v.workflow, "lane");
    assert.equal(v.waiting?.kind, "outcome-approval");

    await start(fx(), "1505");
    v = await resume(fx(), runIdFor("1505"), { split: ["Fail fast", "Alert"] });
    assert.equal(v.workflow, "stack");
    assert.match(subs[1], /- Ops hear that Slack is down\./);

    config.pullRequests.split = "off";
    v = await start(fx(), "1506");
    assert.equal(v.waiting?.estimate, 900);
    assert.equal(v.waiting?.slices, undefined);
    v = await resume(fx(), runIdFor("1506"), { approve: true });
    assert.equal(v.waiting?.kind, "outcome-approval");
    assert.equal(calls.filter((c) => c.endsWith("PRs in order")).length, 1);
  } finally {
    config.pullRequests.split = was;
  }
});

test("a stack member over the limit keeps the first slice and hands the rest, with their criteria, to its stack", async () => {
  const { ops, world } = fakeWorld();
  world.plannerReplies = [bigPlan, planReply(1)];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);

  await start(fx(), "1503", "stack/1400-offers");
  const v = await resume(fx(), runIdFor("1503"), { approve: true });
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.equal(v.waiting?.scope, "Fail fast");
  assert.deepEqual(world.splits, ["stack/1400-offers #1503: Alert [Ops hear that Slack is down.]"]);
  assert.ok(world.prompts.at(-1)!.includes("This PR is only part of the issue\nThe issue was split"));
  assert.doesNotMatch(world.prompts.at(-1)!, /also give slices/);
});

test("an ADR is drafted only from the human's answer, approved with the plan, and committed alone after acceptance", async () => {
  const { ops, calls, world } = fakeWorld();
  world.gateFailures = 0;
  world.uatResults = ["passed"];
  const draft = "# NNNN: Retry Slack by hand\n\n## Decision\n\nNo automatic retry.";
  world.plannerReply =
    "```json\n" + JSON.stringify({ summary: "1. Fail fast.\n2. Log it.", tests: "t", reliedOn: ["0002"], adrs: [draft] }) + "\n```";
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("14");

  // No answer from the human yet: whatever the planner drafts is not a decision.
  let v = await start(fx(), "14");
  assert.deepEqual(v.waiting?.adrs, []);
  assert.deepEqual(v.waiting?.reliedOn, ["0002"]);
  assert.doesNotMatch(world.prompts.at(-1)!, /Record the human's decisions/);

  v = await resume(fx(), id, { reject: "Never retry Slack automatically" });
  assert.match(world.prompts.at(-1)!, /Record the human's decisions as ADRs[\s\S]*- Never retry Slack automatically[\s\S]*Template:\n# NNNN: Short title/);
  assert.deepEqual(v.waiting?.adrs, [draft], "shown with the plan");

  v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "outcome-approval");
  v = await resume(fx(), id, { approve: true });
  assert.equal(v.status, "success");
  assert.deepEqual(world.committedAdrs, [[draft]]);
  assert.deepEqual(calls.slice(-4, -1), ["uat passed", "adrs", "pr"], "after the tested change, before the PR");
});

test("a plain approval records no ADR", async () => {
  const { ops, calls, world } = fakeWorld();
  world.gateFailures = 0;
  world.uatResults = ["passed"];
  world.plannerReply = "```json\n" + JSON.stringify({ summary: "s", tests: "t", adrs: ["# NNNN: Invented"] }) + "\n```";
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("15");

  await start(fx(), "15");
  await resume(fx(), id, { approve: true });
  const v = await resume(fx(), id, { approve: true });
  assert.equal(v.status, "success");
  assert.ok(!calls.includes("adrs"));
});

test("the base branch's ADRs reach the planner, coder and reviewer, a superseded one as a pointer", async () => {
  const { ops, world } = fakeWorld();
  world.gateFailures = 0;
  world.adrs = [
    { name: "0001-no-queue.md", text: "# 0001: No queue\n\n- **Status:** superseded by 0002\n\nUse cron." },
    { name: "0002-a-queue.md", text: "# 0002: A queue\n\n- **Status:** accepted\n\nUse the job queue." },
  ];
  world.plannerReply = "```json\n" + JSON.stringify({ summary: "s", tests: "t" }) + "\n```";
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);

  await start(fx(), "16");
  await resume(fx(), runIdFor("16"), { approve: true });

  for (const role of ["planner", "coder", "review"]) {
    const prompt = world.prompts.find((p) => p.startsWith(`${role}: `))!;
    assert.match(prompt, /Use the job queue\./, role);
    assert.match(prompt, /- 0001: No queue: superseded by 0002\./, role);
    assert.doesNotMatch(prompt, /Use cron/, role);
  }
});

test("the catalog and glossary reach the planner, coder and reviewer; a missing one leaves the prompts as before", async () => {
  const { ops, world } = fakeWorld();
  world.gateFailures = 0;
  world.primitives = catalogOf(prim("job-queue", "src/jobs/", "any work slower than a request", "job queue"));
  world.retired = "version: 1\nprimitives:\n  - id: cron\n    group: g\n    name: Cron\n    summary: s\n    code: [src/cron/]\n    adrs: []\n    retired: 2026-12-01\n    item: '9'\n    reason: the queue runs timed work\n";
  world.context = "version: 1\nterms:\n  - id: basket\n    term: basket\n    meaning: what the docs call an order\n    adrs: []\n";
  world.retiredTerms = "version: 1\nterms:\n  - id: cart\n    term: Cart\n    meaning: m\n    adrs: []\n    retired: 2026-12-01\n    item: '9'\n    reason: it is a basket\n";
  world.plannerReply = "```json\n" + JSON.stringify({ summary: "s", tests: "t" }) + "\n```";
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);

  await start(fx(), "17");
  await resume(fx(), runIdFor("17"), { approve: true });

  for (const role of ["planner", "coder", "review"]) {
    const prompt = world.prompts.find((p) => p.startsWith(`${role}: `))!;
    assert.match(prompt, /building blocks[\s\S]*### General \(group `g`\)\n- `job-queue` job queue: any work slower/, role);
    assert.match(prompt, /- `basket` basket: what the docs call an order/, role);
  }

  assert.match(world.prompts.find((p) => p.startsWith("planner: "))!, /usesPrimitives[\s\S]*newPrimitives/);
  assert.match(world.prompts.find((p) => p.startsWith("planner: "))!, /Propose glossary changes in newTerms/);
  assert.match(world.prompts.find((p) => p.startsWith("planner: "))!, /## Retired terms[^\n]*\n[^\n]*\n- `cart` Cart: it is a basket \(2026-12-01, 9\)/);
  for (const role of ["coder", "review"]) assert.doesNotMatch(world.prompts.find((p) => p.startsWith(`${role}: `))!, /newTerms|Retired terms/, role);
  assert.match(world.prompts.find((p) => p.startsWith("planner: "))!, /## Retired building blocks[^\n]*\n[^\n]*\n- `cron` Cron: the queue runs timed work \(2026-12-01, 9\)/, "the planner sees what was retired");
  for (const role of ["coder", "review"]) assert.doesNotMatch(world.prompts.find((p) => p.startsWith(`${role}: `))!, /Retired building blocks/, role);
  assert.match(world.prompts.find((p) => p.startsWith("review: "))!, /duplicates a listed primitive is a finding/);

  const bare = fakeWorld();
  bare.world.plannerReply = world.plannerReply;
  await start(createFactory(bare.ops, `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`), "18");
  assert.doesNotMatch(bare.world.prompts.join("\n"), /building blocks|project's terms|usesPrimitives/);
});

test("a catalog entry proposed with the plan is shown, confirmed with the outcome, and committed with the ADRs after acceptance", async () => {
  const { ops, calls, world } = fakeWorld();
  world.gateFailures = 0;
  world.files = ["src/slack.ts"];
  world.uatResults = ["passed"];
  world.primitives = catalogOf(prim("job-queue", "src/jobs/", "slow work", "Job queue"));
  const entry = prim("slack-client", "src/slack.ts", "every Slack call; fails fast");
  world.plannerReply =
    "```json\n" + JSON.stringify({ summary: "s", tests: "t", usesPrimitives: ["job-queue", "gone"], newPrimitives: [entry, { id: "no-code", name: "no code" }] }) + "\n```";
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("19");

  let v = await start(fx(), "19");
  assert.deepEqual(v.waiting?.usesPrimitives, ["Job queue (job-queue)", "gone"], "shown as name (id)");
  assert.deepEqual(v.waiting?.newPrimitives, [entry], "an entry missing a required field is dropped");
  v = await resume(fx(), id, { approve: true });
  assert.deepEqual(v.waiting?.catalog, [{ entry }]);
  v = await resume(fx(), id, { approve: true });
  assert.equal(v.status, "success");
  assert.deepEqual(world.committedAdrs, [[]]);
  assert.deepEqual(world.committedPrimitives, [[entry]]);
  assert.deepEqual(world.committedFor, ["19"], "stamped with the work item");
  assert.deepEqual(calls.slice(-4, -1), ["uat passed", "adrs", "pr"]);
  assert.ok(world.history.includes("Committed 1 catalog or glossary change"));
});

test("a proposed catalog entry whose path is not in the change is dropped at the outcome; a send-back checks again", async () => {
  const { ops, world } = fakeWorld();
  world.gateFailures = 0;
  world.uatResults = ["passed"];
  const slack = prim("slack-client", "src/slack.ts");
  const cache = prim("cache", "src/lib/cache.ts");
  const queue = prim("job-queue", "src/jobs/");
  world.plannerReply =
    "```json\n" + JSON.stringify({ summary: "s", tests: "t", newPrimitives: [slack, cache, queue] }) + "\n```";
  world.files = ["server/a.ts", "src/lib/cache.ts"];
  world.deleted = ["src/lib/cache.ts"];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("20");

  await start(fx(), "20");
  let v = await resume(fx(), id, { approve: true });
  assert.deepEqual(v.waiting?.catalog, [
    { entry: slack, dropped: "src/slack.ts is not in the change" },
    { entry: cache, dropped: "src/lib/cache.ts is deleted by the change" },
    { entry: queue, dropped: "src/jobs/ is not in the change" },
  ]);

  // Sent back: the proposals stay and are checked again against the next round's change.
  world.files = ["server/a.ts", "src/jobs/queue.ts", "src/slack.ts"];
  world.deleted = [];
  v = await resume(fx(), id, { reject: "add the Slack client" });
  assert.equal(v.waiting?.kind, "outcome-approval");
  assert.deepEqual(v.waiting?.catalog, [
    { entry: slack },
    { entry: cache, dropped: "src/lib/cache.ts is not in the change" },
    { entry: queue },
  ]);

  v = await resume(fx(), id, { approve: true });
  assert.equal(v.status, "success");
  assert.deepEqual(world.committedPrimitives, [[slack, queue]]);
  assert.ok(world.history.includes("Dropped proposed catalog changes"));
});

test("a plan's catalog entry with a listed id is an update: kept at the outcome unless the change deletes its code; a retire is kept and delivered", async () => {
  const { ops, world } = fakeWorld();
  world.gateFailures = 0;
  world.uatResults = ["passed"];
  world.files = ["src/toast.ts", "src/cron.ts", "src/old.ts"];
  world.deleted = ["src/cron.ts", "src/old.ts"];
  world.primitives = catalogOf(prim("auth", "src/auth.ts", "via the proxy"), prim("cron", "src/cron.ts"), prim("old", "src/old.ts"));
  const auth = prim("auth", "src/auth.ts", "call the API directly");
  const toast = prim("toast", "src/toast.ts", "user-facing errors");
  const old = prim("old", "src/old.ts", "still here?");
  const cron = { id: "cron", retire: { reason: "the queue runs timed work" } };
  world.plannerReply = "```json\n" + JSON.stringify({ summary: "s", tests: "t", newPrimitives: [{ ...auth, update: false }, toast, cron, old] }) + "\n```";
  world.skipped = ["update auth: the catalog no longer lists auth"];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("21");

  let v = await start(fx(), "21");
  assert.deepEqual(v.waiting?.newPrimitives, [{ ...auth, update: true }, toast, cron, { ...old, update: true }], "Flowline decides update vs add");
  v = await resume(fx(), id, { approve: true });
  assert.deepEqual(v.waiting?.catalog, [
    { entry: { ...auth, update: true } },
    { entry: toast },
    { entry: cron },
    { entry: { ...old, update: true }, dropped: "the change deletes src/old.ts: retire the entry instead" },
  ]);
  v = await resume(fx(), id, { approve: true });
  assert.equal(v.status, "success");
  assert.deepEqual(world.committedPrimitives, [[{ ...auth, update: true }, toast, cron]]);
  assert.ok(world.history.includes("Skipped 1 catalog or glossary change"));
  assert.ok(world.history.includes("Committed 2 catalog or glossary changes"));
});

test("a plan's glossary changes are marked add or update, approved with the plan and committed with the ADRs on delivery", async () => {
  const { ops, world } = fakeWorld();
  world.gateFailures = 0;
  world.uatResults = ["passed"];
  world.context = "version: 1\nterms:\n  - id: basket\n    term: Basket\n    meaning: an order\n    adrs: []\n";
  const basket = { id: "basket", term: "Basket", meaning: "an order before checkout", adrs: [] };
  const order = { id: "order", term: "Order", meaning: "a paid basket", adrs: [] };
  const cart = { id: "cart", retire: { reason: "it is a basket" } };
  world.plannerReply = "```json\n" + JSON.stringify({ summary: "s", tests: "t", newTerms: [basket, order, cart, { id: "bad" }] }) + "\n```";
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("23");

  let v = await start(fx(), "23");
  assert.deepEqual(v.waiting?.newTerms, [{ ...basket, update: true }, order, cart], "Flowline decides update vs add; an invalid one is dropped");
  v = await resume(fx(), id, { approve: true });
  v = await resume(fx(), id, { approve: true });
  assert.equal(v.status, "success");
  assert.deepEqual(world.committedTerms, [[{ ...basket, update: true }, order, cart]]);
  assert.deepEqual(world.committedPrimitives, [[]]);
  assert.ok(world.history.includes("Committed 3 catalog or glossary changes"));

  // An agent's revised plan carries the terms unless it brings its own.
  const again = fakeWorld();
  again.world.plannerReply = world.plannerReply;
  const db2 = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const id2 = runIdFor("24");
  await start(createFactory(again.ops, db2), "24");
  const good = { summary: "1. src/a.ts: x.", tests: "t" };
  v = await resume(createFactory(again.ops, db2), id2, { plan: good, agent: true });
  assert.deepEqual([v.waiting?.newTerms, v.waiting?.carried], [[basket, order, cart], true], "carried");
  v = await resume(createFactory(again.ops, db2), id2, { plan: good, agent: true, terms: [] });
  assert.deepEqual([v.waiting?.newTerms, v.waiting?.carried], [[], undefined], "dropped");
});

test("a plan revised by the agent carries the earlier ADRs and catalog entries unless it brings its own", async () => {
  const { ops, world } = fakeWorld();
  world.primitives = catalogOf(prim("auth", "src/auth.ts", "via the proxy"));
  const draft = "# NNNN: No same-domain auth proxy\n\n## Decision\n\nNo proxy.";
  const toast = prim("toast", "src/toast.ts", "user-facing errors");
  world.plannerReply = "```json\n" + JSON.stringify({ summary: "s", tests: "t", adrs: [draft], newPrimitives: [toast] }) + "\n```";
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("22");
  const good = { summary: "1. src/a.ts: keep the proxy.", tests: "t" };

  await start(fx(), "22");
  let v = await resume(fx(), id, { reject: "No proxy" });
  assert.deepEqual(v.waiting?.adrs, [draft]);

  v = await resume(fx(), id, { plan: good, agent: true });
  assert.deepEqual([v.waiting?.adrs, v.waiting?.newPrimitives, v.waiting?.carried], [[draft], [toast], true], "carried and marked");

  v = await resume(fx(), id, { plan: good, agent: true, adrs: [] });
  assert.deepEqual([v.waiting?.adrs, v.waiting?.newPrimitives, v.waiting?.carried], [[], [toast], true], "ADRs dropped");

  const auth = prim("auth", "src/auth.ts", "via the proxy, kept");
  const keep = "# NNNN: Keep the proxy\n\n## Decision\n\nKeep it.";
  v = await resume(fx(), id, { plan: good, agent: true, adrs: [keep], primitives: [auth] });
  assert.deepEqual([v.waiting?.adrs, v.waiting?.newPrimitives, v.waiting?.carried], [[keep], [{ ...auth, update: true }], undefined], "replaced");
  assert.match(world.history.at(-1)!, /Your agent revised the plan/);
});

test("friction: the lane counts checks, blocked hosts, send-backs, reviews and gate waits; agents' reports are kept", async () => {
  const { ops, world } = fakeWorld();
  ops.runGates = async () =>
    world.gateFailures-- > 0
      ? { ok: false, gate: "typecheck", output: "TS2322", blocked: ["registry.npmjs.org"] }
      : { ok: true };
  world.plannerReply =
    '```json\n{"summary":"Fail fast.","tests":"inquiry returns 200","questions":["Retry later? Default: no."]}\n```\nFriction:\n- unclear-item: the item never says how long a reply may take';
  world.coderReplies = ["done\nUnfinished steps: none\n\nFriction:\n- missing-doc: no doc says which tests need the database\n- vibes: dropped\n- setup: go mod download is slow"];
  world.reviewReplies = [
    '```json\n{"findings":[]}\n```\nFriction: none',
    '```json\n{"findings":[]}\n```\nFriction:\n- missing-doc: no doc says which tests need the database',
  ];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("31");

  let v = await start(fx(), "31");
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.equal(typeof v.waiting?.waitingSince, "number");
  v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "outcome-approval");
  await resume(fx(), id, { reject: "Keep the old timeout" });

  const m = world.friction!.measured;
  assert.equal(m.checkRounds, 3);
  assert.equal(m.checkFailures, 1);
  assert.deepEqual(m.blockedHosts, ["registry.npmjs.org"]);
  assert.equal(m.questions, 1);
  assert.equal(m.sendBacks, 1);
  assert.equal(m.reviewRounds, 2);
  assert.equal(m.planRevisions, 0);
  assert.deepEqual(Object.keys(m.waits).sort(), ["outcome-approval", "plan-approval"]);
  assert.deepEqual(
    world.friction!.reported.map((e) => `${e.role} ${e.kind}`),
    ["planner unclear-item", "coder missing-doc", "coder setup"],
    "unknown kinds dropped, a repeat kept once",
  );
});

test("before approval a send-back re-reads a corrected item; after approval the run keeps its copy", async () => {
  const { ops, world } = fakeWorld();
  world.gateFailures = 0;
  world.plannerReply = planReply(1);
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("16");
  const copy = async () => (await laneState(fx(), id))?.issue?.body;
  const reread = () => world.history.filter((h) => h.startsWith("Re-read"));

  let v = await start(fx(), "16");
  v = await resume(fx(), id, { reject: "shorter" });
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.deepEqual(reread(), []);

  // A correction that leaves the item not ready, or in another lane, is not used: the plan waits with why.
  world.issueBody = READY.replace("- An inquiry gets a reply while Slack is down.", "");
  v = await resume(fx(), id, { reject: "use the new criteria" });
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.match(String(v.waiting?.itemProblems), /### Acceptance/);
  assert.equal(await copy(), READY);

  world.issueBody = READY.replace("fast lane", "standard");
  v = await resume(fx(), id, { reject: "use the new criteria" });
  assert.match(String(v.waiting?.itemProblems), /this run's lane is fast; the item now says standard/);
  assert.equal(await copy(), READY);

  const corrected = READY.replace("Customers wait forever.", "Customers leave.").replace(
    "- An inquiry gets a reply while Slack is down.",
    "- A reply within a second.",
  );

  world.issueBody = corrected;
  world.prompts.length = 0;
  v = await resume(fx(), id, { reject: "use the new criteria" });
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.equal(v.waiting?.itemProblems, undefined);
  assert.equal(await copy(), corrected);
  assert.equal(reread().at(-1), "Re-read the item: changed Why, Acceptance");
  const prompt = world.prompts.find((p) => p.startsWith("planner: "))!;
  assert.match(prompt, /A reply within a second\./);
  assert.match(prompt, /corrected since the last draft \(Why, Acceptance\)/);

  // Approved: the run keeps its copy, even when a UAT failure replans and the plan is sent back.
  v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "outcome-approval");
  world.issueBody = READY;
  v = await resume(fx(), id, { approve: true });
  assert.equal(v.waiting?.kind, "plan-approval");
  v = await resume(fx(), id, { reject: "again" });
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.equal(await copy(), corrected);
  assert.equal(reread().length, 3);
});

/** READY with the developer's own plan. */
const GIVEN = READY.replace(
  "### Lane",
  "### Implementation plan\n\n1. server/inquiry.ts: answer before posting to Slack.\n2. Test it in inquiry.test.ts.\n\n### Lane",
);

const checkReply = (blocking: string[], minor: string[] = [], more = {}) =>
  "```json\n" + JSON.stringify({ blocking, minor, ...more }) + "\n```";

test("a given plan is checked, never drafted: approval shows it verbatim, ready, with the planner's size estimate", async () => {
  const { ops, calls, world } = fakeWorld();
  world.issueBody = GIVEN;
  world.checkReplies = [checkReply([], [], { estimate: 80 })];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const v = await start(createFactory(ops, db), "1700");
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.deepEqual(v.waiting?.plan, {
    summary: "1. server/inquiry.ts: answer before posting to Slack.\n2. Test it in inquiry.test.ts.",
    tests: "As the plan says.",
  });
  assert.equal(v.waiting?.given, true);
  assert.deepEqual(v.waiting?.blocking, []);
  assert.equal(v.waiting?.estimate, 80);
  assert.equal(calls.filter((c) => c === "pi planner").length, 1);
  assert.ok(world.prompts.every((p) => !p.startsWith("planner: Write the implementation plan")));
  assert.ok(world.history.includes("The planner checked your plan: ready"));
  const prompt = world.prompts.find((p) => p.startsWith("planner: Check the implementation plan"))!;
  assert.match(prompt, /Never rewrite it[\s\S]*## The plan to check\n1\. server\/inquiry\.ts[\s\S]*goldfish-codebase-details[\s\S]*goldfish-implementation-readiness/);
  assert.doesNotMatch(prompt, /## What to write/);
});

test("a given plan with a blocking question waits; the item corrected and sent back, it is checked again and ready", async () => {
  const { ops, world } = fakeWorld();
  world.issueBody = GIVEN;
  world.checkReplies = [checkReply(["Which timeout? server/inquiry.ts:12 has none."], ["Name the test file."])];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("1701");

  let v = await start(fx(), "1701");
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.deepEqual(v.waiting?.blocking, ["Which timeout? server/inquiry.ts:12 has none."]);
  assert.deepEqual(v.waiting?.minor, ["Name the test file."]);
  assert.match(String(v.waiting?.message), /questions about your plan/);

  world.issueBody = GIVEN.replace("answer before posting to Slack.", "answer before posting to Slack, with a 1s timeout.");
  world.prompts.length = 0;
  v = await resume(fx(), id, { reject: "timeout added" });
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.deepEqual(v.waiting?.blocking, []);
  assert.match((v.waiting?.plan as { summary: string }).summary, /with a 1s timeout/);
  assert.match(world.prompts.find((p) => p.startsWith("planner: Check"))!, /timeout added/);

  v = await resume(fx(), id, { approve: true });
  assert.notEqual(v.waiting?.kind, "plan-approval");
  assert.match((await laneState(fx(), id))!.plan!.summary, /with a 1s timeout/);
});

test("minor notes alone don't stop a given plan: they show on the approval", async () => {
  const { ops, world } = fakeWorld();
  world.issueBody = GIVEN;
  world.checkReplies = [checkReply([], ["Slack's client already retries."])];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const v = await start(createFactory(ops, db), "1702");
  assert.deepEqual(v.waiting?.blocking, []);
  assert.deepEqual(v.waiting?.minor, ["Slack's client already retries."]);
  assert.match(String(v.waiting?.message), /^Human: read the plan/);
});

test("without a plan the planner drafts it as before, then checks it", async () => {
  const { ops, calls, world } = fakeWorld();
  world.plannerReply = planReply(1);
  world.checkReplies = [checkReply([], ["minor thing"])];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const v = await start(createFactory(ops, db), "1703");
  assert.match((v.waiting?.plan as { summary: string }).summary, /Scope 1/);
  assert.equal(v.waiting?.given, undefined);
  assert.deepEqual(v.waiting?.minor, ["minor thing"]);
  assert.deepEqual(calls.filter((c) => c === "pi planner"), ["pi planner", "pi planner"]);
});

test("a check that submits nothing, even when asked again, becomes one blocking question at plan approval", async () => {
  const { ops, calls, world } = fakeWorld();
  world.issueBody = GIVEN;
  world.checkReplies = ["The plan is ready.", "Still ready."];
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const v = await start(createFactory(ops, db), "1706");
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.deepEqual(v.waiting?.blocking, [
    "The planner's check gave no readable result: send the plan back to check it again.",
  ]);
  assert.equal(calls.filter((c) => c === "pi planner").length, 2, "the check, then the one retry");
  assert.match(world.prompts.at(-1)!, /^planner: This call ended without a submission[\s\S]*The plan is ready\./);
});

test("standard: a given plan's review findings wait for the developer; the send-back's review only checks them", async () => {
  const { ops, world } = fakeWorld();
  world.issueBody = GIVEN.replace("fast lane", "standard");
  world.reviewer = (prompt) =>
    prompt.includes("/skill:plan-fitness") && !prompt.includes("A follow-up review")
      ? json([high("no step handles Slack timing out")])
      : json([]);
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("1704");

  let v = await start(fx(), "1704");
  assert.equal(v.waiting?.kind, "plan-approval");
  assert.deepEqual(
    (v.waiting!.findings as Array<{ description: string }>).map((f) => f.description),
    ["[plan-fitness] no step handles Slack timing out"],
  );
  assert.ok(!world.prompts.some((p) => p.includes("What the plan reviewers found")));
  assert.match((v.waiting?.plan as { summary: string }).summary, /^1\. server\/inquiry\.ts/);

  world.prompts.length = 0;
  v = await resume(fx(), id, { reject: "Slack timing out is handled by step 1" });
  assert.deepEqual(v.waiting?.findings, []);
  const reviews = world.prompts.filter((p) => p.startsWith("review:"));
  assert.ok(reviews.length && reviews.every((p) => /A follow-up review[\s\S]*no step handles Slack timing out/.test(p)));
});

test("a run whose process died mid-step shows as stopped mid-step, and Restart on the board takes it over", async () => {
  const { ops, world } = fakeWorld();
  const db = `file:${join(mkdtempSync(join(tmpdir(), "fx-")), "factory.db")}`;
  const fx = () => createFactory(ops, db);
  const id = runIdFor("1705");

  assert.equal((await start(fx(), "1705")).waiting?.kind, "plan");

  // The process driving it died in the plan step: the run stays `running` with nobody beating.
  const store = libSqlStore(db);
  const stopped = (await store.load(id))!;
  const dead = Date.now() - 60_000;

  await store.save({
    ...stopped,
    status: "running",
    waiting: undefined,
    owner: { pid: 4182, host: "laptop", since: dead, beat: dead },
  });

  const v = (await view(fx(), id))!;
  assert.equal(v.status, "crashed");
  assert.match(v.error!, /The process running plan stopped \(process 4182\)\. Restart takes it over\./);

  const stuck = (await card(fx(), id))!;
  assert.deepEqual(pick(stuck), { column: "Plan", kind: "stuck", status: "Stopped mid-step" });
  assert.equal(stuck.token, crashedToken(v));

  const app = boardRoutes(fx);

  const act = (body: object) =>
    app.request(`/api/act/1705`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  assert.equal((await act({ action: "restart", token: "not the one" })).status, 409);
  assert.equal((await act({ action: "approve", token: stuck.token })).status, 409);

  world.plannerReply = "no json";
  assert.equal((await act({ action: "restart", token: stuck.token })).status, 202);

  // The board restarts it in the background: the plan step runs again from the top and waits as it did.
  for (let tries = 0; tries < 100 && (await view(fx(), id))!.status !== "suspended"; tries++)
    await new Promise((done) => setTimeout(done, 20));

  assert.equal((await view(fx(), id))?.waiting?.kind, "plan");
  await assert.rejects(restart(fx(), id), /did not stop mid-step \(status: suspended\)/);
});
