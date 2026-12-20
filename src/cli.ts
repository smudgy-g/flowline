#!/usr/bin/env node
// flowline: run the factory on the repository you are standing in. Each command runs a work item's lane
// until it next waits for someone.
//
//   flowline setup [--yes]                prepare this repository: .factory/, machine checks, then offers each
//                                         setup step below not yet done (--yes runs them and writes, no questions)
//   flowline setup models                 sign in to the providers the models in effect use, and choose a model for
//                                         each role that cannot run; `flowline setup agents` runs the same step
//   flowline setup secrets                store this machine's value for each secret .factory/config.json declares
//   flowline setup sandbox                an agent proposes the sandbox setup; tried in a sandbox, written if you agree
//   flowline setup acceptance             the same for offline acceptance: a staging script and a starter adapter
//   flowline setup docs                   an agent proposes .factory/docs/primitives.yaml and context.yaml; written if you agree
//   flowline setup update                 after upgrading: lists what setup wrote that this version would write differently, re-runs those steps
//   flowline assets                       restage acceptance assets with the committed stage.sh (after a lockfile change)
//   flowline acceptance --all             run every merged check (.factory/acceptance/checks/) on the base branch's tip
//   flowline server start [--attach]      serve this repo's board in the background, on its own port;
//                                         --attach (-a) keeps it in this terminal (Ctrl-C stops it)
//   flowline server status                the board's URL, or that it is not running
//   flowline server stop                  stop this repo's server
//   flowline login                        sign in to the harness this machine uses (`harness` in settings): Claude Code asks
//                                         for a subscription or an API key and stores it in sbx; Pi runs `flowline pi auth login`
//   flowline harness [pi|claude-code]     show this machine's harness, or switch to the other one and check its logins
//   flowline pi <args>                    run the Pi that Flowline pins, e.g. `flowline pi --list-models`
//   flowline mcp                          MCP server on stdio for your own agent: docs, templates, items and their runs
//   flowline skills install               add the work-item skill to .claude/skills, so your agent knows the flow
//   flowline model <role> <provider/model> [--team|--local]  switch planner/coder/review/tester, even while the
//                                         board runs; --team (the default) writes .factory/config.json, --local this machine's settings
//   flowline secret set <NAME>            store this machine's value for a secret declared in .factory/config.json:
//                                         typed, never shown, kept in the credential store found here
//   flowline secret list                  every declared secret, where its value comes from, and whether it resolves here
//   flowline secret rm <NAME>             forget this machine's value for it
//   flowline check <item|file>            is a work item ready to start? names what is missing (read-only)
//   flowline check docs                   a bad catalog or glossary, and catalog paths and ADR links in .factory/docs/ that no longer resolve
//   flowline start <item>                 start a run for a work item
//   flowline status [<item>]              this project: the board, setup still to do, local overrides, then the
//                                         runs; with an item, what that run is waiting for
//   flowline inspect <item> [--diff]      the item's worktree, sandbox and changed files; --diff prints the diff
//   flowline preview <item> [--port N]    run commands.preview in the item's sandbox, published on 127.0.0.1
//   flowline plan <item> --summary S --tests T   driver: record the agreed plan
//   flowline approve <item> [--baseline SHA]     human: approve the plan or outcome shown (needs a terminal);
//                                             --baseline moves acceptance to a later commit on the base branch
//   flowline reject <item> <why>          human: send the plan or outcome back
//   flowline findings <item> <findings.json>     driver: record review findings the reviewer could not submit
//   flowline retry <item> [--note N] [--proceed] [--baseline SHA]
//                                             continue after a fix; --proceed tests the change without a coder
//                                             round, --baseline moves acceptance to a later base-branch commit
//   flowline restart <item>               continue a run whose process died mid-step
//   flowline pause <item|all>             stop the run (or every run) before its next step
//   flowline resume <item|all>            lift the pause; paused runs carry on from where they stopped
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import type { RunView } from "./runs.ts";

function show(v: RunView) {
  console.log(
    `${v.runId}: ${v.status}${v.prUrl ? ` ${v.prUrl}` : ""}${v.error ? `\n  error: ${v.error}` : ""}`,
  );

  if (!v.waiting) return;

  const { step, kind, message, ...details } = v.waiting;
  console.log(`  waiting at ${step} (${kind}): ${message}`);

  for (const [key, value] of Object.entries(details))
    console.log(
      `  ${key}: ${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`,
    );
}

/**
 * Approval needs a person at a terminal who types the issue number. This keeps the driver Pi from approving
 * by accident; it is not a security boundary against an agent with a shell in the same VM (README.md).
 */
async function confirm(v: RunView, issue: string): Promise<true> {
  const kind = v.waiting?.kind;

  if (kind !== "plan-approval" && kind !== "outcome-approval")
    throw new Error(
      `${v.runId} is not waiting for an approval (${kind ?? v.status})`,
    );

  if (!process.stdin.isTTY)
    throw new Error(
      "approving needs an interactive terminal; only a human approves",
    );

  show(v);

  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const answer = await prompt.question(
    `Type ${issue} to approve this ${kind === "plan-approval" ? "plan" : "outcome"}: `,
  );

  prompt.close();

  if (answer.trim() !== issue) throw new Error("Not approved");

  return true;
}

/** The comment block at the top of this file, which is the only place the commands are written down. */
async function usage() {
  const source = await readFile(
    new URL(import.meta.url.replace(/\.js$/, ".ts")),
    "utf8",
  ).catch(() => readFile(new URL(import.meta.url), "utf8"));

  const afterShebang = source.split("\n").slice(1);
  const end = afterShebang.findIndex((l) => !l.startsWith("//"));

  console.log(
    afterShebang
      .slice(0, end)
      .join("\n")
      .replaceAll("// ", "")
      .replace(/^\/\//gm, ""),
  );
}

async function main() {
  if (process.argv[2] === "pi") {
    const { spawnSync } = await import("node:child_process");
    const pi = new URL("bundle/cli.js", import.meta.resolve("@earendil-works/pi-coding-agent"));
    process.exitCode = spawnSync(process.execPath, [fileURLToPath(pi), ...process.argv.slice(3)], { stdio: "inherit" }).status ?? 1;
    return;
  }

  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      summary: { type: "string" },
      tests: { type: "string" },
      json: { type: "boolean" },
      note: { type: "string" },
      proceed: { type: "boolean" },
      baseline: { type: "string" },
      base: { type: "string" },
      diff: { type: "boolean" },
      port: { type: "string" },
      yes: { type: "boolean" },
      attach: { type: "boolean", short: "a" },
      all: { type: "boolean" },
      team: { type: "boolean" },
      local: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  const [command, issueArg, ...rest] = positionals;

  if (values.help) return usage();

  // `setup` is the one command that runs before a project is configured, so nothing that reads the config may be
  // imported until after it: every import below is deferred for that reason.
  if (command === "setup" && values.yes) (await import("./ui.ts")).assumeYes();

  if (command === "setup" && (issueArg === "models" || issueArg === "agents"))
    return (await import("./sign-in.ts")).setupModels();

  if (command === "setup" && issueArg === "secrets")
    return (await import("./secrets.ts")).setupSecrets();

  if (command === "setup" && issueArg === "sandbox")
    return (await import("./sandbox-setup.ts")).setupSandbox();

  if (command === "setup" && issueArg === "acceptance")
    return (await import("./sandbox-setup.ts")).setupAcceptance();

  if (command === "setup" && issueArg === "docs")
    return (await import("./sandbox-setup.ts")).setupDocs();

  if (command === "setup" && issueArg === "update")
    return (await import("./sandbox-setup.ts")).setupUpdate();

  if (command === "login" && !issueArg)
    return (await import("./sign-in.ts")).login();

  if (command === "assets")
    return (await import("./sandbox-setup.ts")).restage();

  if (command === "setup")
    return (await import("./setup.ts")).setup(values.base);

  if (command === "status" && !issueArg) {
    const root = (await import("./project-root.ts")).findProjectRoot();

    if (!root || !existsSync(join(root, ".factory/config.json")))
      return console.log(
        "No .factory/config.json here or above: run `flowline setup` to set this repository up.",
      );
  }

  if (!command || command === "help") return usage();

  if (command === "harness")
    return (await import("./sign-in.ts")).harnessCommand(positionals.slice(1));

  if (command === "model") {
    if (
      !["planner", "coder", "review", "tester"].includes(issueArg ?? "") ||
      !rest[0] ||
      rest.length !== 1 ||
      (values.team && values.local)
    )
      throw new Error(
        "Usage: flowline model <planner|coder|review|tester> <provider/model> [--team|--local]",
      );

    const role = issueArg as "planner" | "coder" | "review" | "tester";
    const { localSettings, setModel, settingsFile } = await import("./config.ts");
    const override = values.local ? undefined : localSettings().models[role];

    await setModel(role, rest[0], values.local ? "local" : "team");

    const file = values.local ? settingsFile : ".factory/config.json";

    console.log(
      override
        ? `${role} is now ${rest[0]} in ${file}, but your local ${typeof override === "string" ? override : override.primary} for ${role} in ${settingsFile} keeps winning on this machine: change that with \`flowline model ${role} <provider/model> --local\`.`
        : `${role} will use ${rest[0]} on its next call, from ${file}. Retry a waiting run from the board; no restart needed.`,
    );

    return;
  }

  if (command === "server") {
    const server = await import("./board-process.ts");

    if (issueArg === "start" && !rest.length)
      return values.attach ? server.boardAttach() : server.boardStart();

    if (issueArg === "status" && !rest.length)
      return console.log(await (await import("./status.ts")).boardLine());

    if (issueArg === "stop" && !rest.length) return server.boardStop();

    if (issueArg === "_serve") return server.boardServe();

    throw new Error("Usage: flowline server start [--attach] | flowline server status | flowline server stop");
  }

  if (command === "acceptance") {
    if (!values.all || issueArg) throw new Error("Usage: flowline acceptance --all");

    const { checks, report } = await (await import("./ops.ts")).acceptanceAll();
    console.log(`Ran ${checks.length} merged check${checks.length === 1 ? "" : "s"} on ${report.ref} (${report.commit}): ${report.pass ? "passed" : "failed"}`);

    for (const name of checks) console.log(`  ${name}: ${report.checks?.[name] ?? "not reported"}`);

    console.log(report.detail);

    if (!report.pass) process.exitCode = 1;

    return;
  }

  if (command === "secret") {
    const { listSecrets, removeSecret, setSecret } = await import("./secrets.ts");

    if (issueArg === "list" && !rest.length) return listSecrets();

    if (issueArg === "set" && rest.length === 1) return setSecret(rest[0]);

    if (issueArg === "rm" && rest.length === 1) return removeSecret(rest[0]);

    throw new Error("Usage: flowline secret set <NAME> | flowline secret list | flowline secret rm <NAME>");
  }

  if (command === "mcp") return (await import("./mcp.ts")).serve();

  if (command === "skills") {
    if (issueArg !== "install") throw new Error("Usage: flowline skills install");

    const { projectRoot } = await import("./config.ts");
    const path = await (await import("./skills.ts")).installSkills(projectRoot);

    return console.log(
      `Wrote ${path}/ (Flowline's own: running this again replaces it).\nClaude Code reads it from there. For another agent, copy the folder to where that agent reads project skills, but not .agents/skills: Flowline's own agents load that folder in every task.\nCommit it, so every developer's agent knows the flow.`,
    );
  }

  if (command === "check" && issueArg === "docs") {
    const {
      ADR_DIR,
      CONTEXT_PATH,
      PRIMITIVES_PATH,
      RETIRED_PATH,
      RETIRED_TERMS_PATH,
      docsFindings,
    } = await import("./rules.ts");

    const { projectRoot } = await import("./config.ts");
    const at = (path: string) => join(projectRoot, path);

    const adrs = await Promise.all(
      (await readdir(at(ADR_DIR)).catch(() => []))
        .filter((name) => name.endsWith(".md"))
        .map(async (name) => ({
          name,
          text: await readFile(at(join(ADR_DIR, name)), "utf8"),
        })),
    );

    const read = (path: string) =>
      readFile(at(path), "utf8").catch(() => "");

    const found = docsFindings(
      {
        primitives: await read(PRIMITIVES_PATH),
        retired: await read(RETIRED_PATH),
        context: await read(CONTEXT_PATH),
        retiredTerms: await read(RETIRED_TERMS_PATH),
      },
      adrs,
      (path) => existsSync(at(path)),
    );

    if (found.length) process.exitCode = 1;

    return console.log(
      found.length
        ? `.factory/docs has broken links:\n${found.map((f) => `  - ${f}`).join("\n")}`
        : ".factory/docs: every catalog path and ADR link resolves, and no catalog or glossary ADR is superseded",
    );
  }

  if (command === "check") {
    if (!issueArg) throw new Error("flowline check <item id or file>");

    const { readiness } = await import("./rules.ts");

    // A file that exists is read as an item; anything else is an id the tracker reads.
    const item = existsSync(issueArg)
      ? { title: "", body: await readFile(issueArg, "utf8") }
      : await (await import("./tracker.ts")).tracker.read(issueArg);

    const missing = readiness(item);

    if (missing.length) process.exitCode = 1;

    return console.log(
      missing.length
        ? `${issueArg} is not ready:\n${missing.map((m) => `  - ${m}`).join("\n")}`
        : `${issueArg} is ready`,
    );
  }

  const { databaseUrl } = await import("./database.ts");

  const { paused, realOps, realStackOps, setPaused, stateRoot } =
    await import("./ops.ts");

  const {
    createFactory,
    laneState,
    list,
    restart,
    resumable,
    resume,
    runIdFor,
    start,
    view,
  } = await import("./runs.ts");

  await mkdir(stateRoot, { recursive: true });
  const factory = createFactory(realOps, databaseUrl, realStackOps);
  const issue = issueArg ?? "";
  const id = runIdFor(issue);

  const needIssue = () => {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(issue))
      throw new Error(`flowline ${command} <work item>`);
  };

  const print = (v: RunView | RunView[]) =>
    values.json
      ? console.log(JSON.stringify(v, null, 2))
      : [v].flat().forEach(show);

  switch (command) {
    case "start":
      needIssue();
      return print(await start(factory, issue));

    case "status": {
      if (!issueArg) {
        const runs = await list(factory);

        if (!values.json) {
          const { statusHeader } = await import("./status.ts");
          console.log((await statusHeader()) + (runs.length ? "\n" : ""));
        }

        return print(runs);
      }

      needIssue();
      const v = await view(factory, id);

      if (!v) throw new Error(`No run for ${issue}`);

      return print(v);
    }

    case "inspect":

    case "preview": {
      needIssue();
      const lane = await laneState(factory, id);

      if (!lane?.worktree || !lane.workItem)
        throw new Error(`${issue} has no worktree yet; start it first`);

      const { inspect, preview } = await import("./preview.ts");

      if (command === "inspect") return inspect(issue, lane, values.diff);

      // A preview stops the sandbox when it ends; never under a step that is using it.
      if ((await view(factory, id))?.status === "running")
        throw new Error(
          `${issue} is mid-step; preview it while it waits for you`,
        );

      return preview(lane.workItem, values.port);
    }

    case "plan":
      needIssue();

      if (!values.summary || !values.tests)
        throw new Error('flowline plan <item> --summary "..." --tests "..."');

      return print(
        await resume(factory, id, {
          plan: { summary: values.summary, tests: values.tests },
        }),
      );

    case "approve": {
      needIssue();
      const v = await view(factory, id);

      if (!v) throw new Error(`No run for ${issue}`);

      return print(
        await resume(factory, id, {
          approve: await confirm(v, issue),
          baseline: values.baseline,
        }),
      );
    }

    case "reject":
      needIssue();

      if (!rest.length) throw new Error('flowline reject <item> "<why>"');

      return print(await resume(factory, id, { reject: rest.join(" ") }));
    case "findings":
      needIssue();
      return print(
        await resume(factory, id, {
          findings: JSON.parse(await readFile(rest[0], "utf8")).findings,
        }),
      );
    case "retry":
      needIssue();
      return print(
        await resume(factory, id, {
          retry: true,
          note: values.note,
          proceed: values.proceed,
          baseline: values.baseline,
        }),
      );
    case "restart":
      needIssue();
      return print(await restart(factory, id));
    case "pause":

    case "resume": {
      if (issueArg !== "all") needIssue();

      const target = issueArg === "all" ? "all" : id;
      await setPaused(target, command === "pause");

      if (command === "pause")
        return console.log(`${target}: pausing before the next step`);

      const ids = await resumable(factory, target, paused);

      if (!ids.length)
        console.log(
          `${target}: not paused any more; no run was waiting on the pause`,
        );

      // Together, as the board does: each runs until it next waits.
      return (
        await Promise.all(ids.map((runId) => resume(factory, runId, {})))
      ).forEach((v) => print(v));
    }

    default:
      return usage();
  }
}

main().catch((error) => {
  console.error(`flowline: ${error.message}`);
  process.exitCode = 1;
});
