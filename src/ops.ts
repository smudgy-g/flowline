// The fast lane's real side effects, ported from extensions/behaviors/agent_task.ts, uat.ts and uat_integrity.ts.
// Agents work in their sandboxes; commits, pushes and approvals happen here.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  appendFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { Document, isMap, parseDocument, YAMLMap, YAMLSeq } from "yaml";
import { z } from "zod";
import { basename, dirname, join, matchesGlob, normalize, relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
  config,
  currentModels,
  installRoot,
  PONYTAIL_SKILLS,
  projectRoot,
  stateRoot,
} from "./config.ts";
import { kitUnused, SHELL_KIT, templateTag } from "./kit.ts";
import { admit, checkItemName, projectSecrets, readOnlyMounts, sandbox, type SandboxSecret } from "./sandbox.ts";
import { projectCommands, usingSandbox } from "./project-commands.ts";
import { gitHint, promptlessGit, remoteCredential, taskGitEnv } from "./worktree-git.ts";
import { validateSubmission, type Section, type Submitted } from "./submit.ts";
import { tracker } from "./tracker.ts";
import { info, warn } from "./ui.ts";
import type { Ops } from "./fast-lane.ts";
import type { StackOps } from "./stack.ts";
import { ROLES, type RoleName } from "./roles.ts";
import { harness, piHarness } from "./harness.ts";
import {
  addFriction,
  ADR_DIR,
  CHECK_DIR,
  CHECKS_PATH,
  checkHash,
  changeSize,
  numstatLines,
  SIZE_IGNORED,
  CONTEXT_PATH,
  numberAdrs,
  Primitive,
  PRIMITIVES_PATH,
  RETIRED_PATH,
  RETIRED_TERMS_PATH,
  RECORDS,
  refusedChanges,
  sha256,
  submitPrompt,
  Term,
  type CatalogChange,
  type TermChange,
  type Friction,
  type Issue,
  type UatReport,
} from "./rules.ts";

export { installRoot, projectRoot, stateRoot } from "./config.ts";

const client = config.checkout;
const worktrees = config.worktrees;
export const issueRepo = config.repo;

/** A distinct worker name prevents two workers claiming the same issue. */
export const factoryName = (() => {
  try {
    const name = readFileSync(
      `${homedir()}/.config/factory/name`,
      "utf8",
    ).trim();

    if (/^[a-z0-9][a-z0-9-]{0,30}$/.test(name)) return name;
  } catch {}

  return "factory";
})();

const claimLabel = `factory:${factoryName}`;

async function claim(number: string): Promise<void> {
  await tracker.claim(number, factoryName);
}

/** An abandoned issue goes back to the Issues column of every factory. */
export async function releaseIssue(number: string): Promise<void> {
  await tracker.release(number);
}

/** Everything an acceptance run reads from the factory repo, extracted from one approved commit. */
const acceptanceInputs = config.acceptance.inputs;

/**
 * The environment for everything the factory runs. the board server once ran with NODE_ENV=production, which made a project's
 * tests render Vue in production mode and fail their snapshots, so it is never passed on.
 */
const { NODE_ENV: _serverMode, ...inherited } = process.env;
const exec = promisify(execFile);

async function run(
  cwd: string,
  bin: string,
  args: string[],
  env: Record<string, string> = {},
  raw = false,
): Promise<string> {
  try {
    const { stdout } = await exec(bin, args, {
      cwd,
      env: {
        ...inherited,
        // A board has no terminal: do not hang on an encrypted SSH key or an HTTPS credential prompt.
        ...(bin === "git" ? promptlessGit() : {}),
        ...(cwd.startsWith(worktrees) && (bin === "git" || bin === "bash")
          ? await taskGitEnv(client, cwd)
          : {}),
        ...env,
      },
      maxBuffer: 64 * 1024 * 1024,
    });

    return raw ? stdout : stdout.trim();
  } catch (error) {
    const e = error as { stderr?: string; stdout?: string; message: string };
    const hint = bin === "git" ? gitHint(e.stderr ?? "") : "";
    throw new Error(
      `${bin} ${args[0]} failed: ${(e.stderr || e.message).slice(-3000)}\n${(e.stdout ?? "").slice(-3000)}${hint ? `\n${hint}` : ""}`,
    );
  }
}

/**
 * Pause requests, one empty file each: `all`, or a run's id. They outlive server restarts, so a sync can come between
 * pausing and resuming.
 */
const pausedDir = `${stateRoot}/paused`;

const pauseTarget = (target: string) => {
  if (!/^(all|item-[A-Za-z0-9._-]{1,64})$/.test(target))
    throw new Error(`Can't pause ${target}`);

  return `${pausedDir}/${target}`;
};

export async function paused(runId: string): Promise<boolean> {
  return (
    (await exists(pauseTarget("all"))) || (await exists(pauseTarget(runId)))
  );
}

export async function setPaused(target: string, on: boolean): Promise<void> {
  if (!on) return rm(pauseTarget(target), { force: true });

  await mkdir(pausedDir, { recursive: true });
  await writeFile(pauseTarget(target), "");
}

/** What is paused: `all`, and the run ids asked for one by one. */
export const pauseRequests = (): Promise<string[]> =>
  readdir(pausedDir).catch(() => []);

/** A gate that runs longer than this is a hang: a normal full suite takes about 15 minutes. */
const GATE_MINUTES = 40;

/**
 * A work item's written history and check output live on the host, outside the sandbox mount, so code running in a
 * check cannot rewrite them. Agents get them read-only.
 */
export const historyDir = (worktree: string) => {
  const item = basename(worktree);

  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(item))
    throw Error("Invalid work item");

  return `${stateRoot}/items/${item}`;
};

export const historyFile = (worktree: string) =>
  `${historyDir(worktree)}/history.md`;

const harnessFile = (worktree: string) => `${historyDir(worktree)}/harness`;

export const builtByHarness = async (worktree: string) =>
  (await readFile(harnessFile(worktree), "utf8").catch(() => piHarness.name)) ===
  harness().name;

/** Every round's check output, each under its own heading; the board shows its end. */
export const checksLog = (worktree: string) =>
  `${historyDir(worktree)}/checks.log`;

/**
 * The item's acceptance check: beside its records, not in them, since agents may read
 * those; no agent of the item ever reads it.
 */
export const checkDir = (workItem: string) =>
  join(stateRoot, "checks", basename(historyDir(workItem)));

/** A check's regular files, path → text; none when there is no such directory. */
export async function readCheck(dir: string): Promise<Record<string, string>> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  const files: Record<string, string> = {};

  for (const entry of entries.filter((e) => e.isFile())) {
    const path = join(entry.parentPath, entry.name);
    files[relative(dir, path)] = await readFile(path, "utf8");
  }

  return files;
}

/** Replaces the check in `dir` with `files`; `run` is executable. A path outside `dir` is refused. */
async function writeCheck(dir: string, files: Record<string, string>) {
  await rm(dir, { recursive: true, force: true });

  for (const [file, text] of Object.entries(files)) {
    const path = resolve(dir, file);

    if (!path.startsWith(`${dir}/`)) throw Error(`${file} is outside the check`);

    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text, { mode: file === "run" ? 0o755 : 0o644 });
  }
}

const archiveDir = (workItem: string) => `${stateRoot}/history/${workItem}`;

/**
 * A stack has no worktree (nobody edits its branch directly), so its record lives in the factory's data: the
 * approved design and its history. Each member gets a read copy in its worktree's `.agents/artefacts/stack/`.
 */
export const stackDir = (branch: string) =>
  `${stateRoot}/stacks/${branch.replace(/^stack\//, "")}`;

/** Adds one entry to the history.md in `dir`: a heading with the time, then the detail. */
async function addEntry(dir: string, title: string, body = ""): Promise<void> {
  await mkdir(dir, { recursive: true });

  const time = new Date().toISOString().slice(0, 16).replace("T", " ");
  const detail = body.replace(/\x1b\[[0-9;]*m/g, "").trim();

  await appendFile(
    `${dir}/history.md`,
    `## ${time} UTC · ${title}\n\n${detail ? `${detail}\n\n` : ""}`,
  );
}

/** Adds one entry to the work item's history. */
const record = (worktree: string, title: string, body?: string) =>
  addEntry(historyDir(worktree), title, body);

/** What slowed a work item down (WORKFLOW.md); it outlives the worktree, like history. */
export const frictionFile = (workItem: string) =>
  `${historyDir(workItem)}/friction.json`;

export const readFriction = async (workItem: string) =>
  JSON.parse(
    await readFile(frictionFile(workItem), "utf8").catch(() => "null"),
  ) as Friction | null;

/** One write at a time: parallel reviewers and the board's clicks all read, change and write the same file. */
let frictionWrites: Promise<unknown> = Promise.resolve();

export function updateFriction(
  workItem: string,
  change: (current: Friction | null) => Friction,
): Promise<void> {
  const write = frictionWrites.then(async () => {
    await mkdir(historyDir(workItem), { recursive: true });
    await writeFile(
      frictionFile(workItem),
      JSON.stringify(change(await readFriction(workItem)), null, 2),
    );
  });

  frictionWrites = write.catch(() => {});
  return write;
}

/** Every item's friction still on disk, finished ones included: the board's view across items. */
export async function allFriction() {
  const items = await readdir(`${stateRoot}/items`).catch(() => []);

  const found = await Promise.all(
    items.map(async (item) => {
      try {
        const friction = await readFriction(item);
        return friction && { item, ...friction };
      } catch {
        return null; // a name historyDir refuses, or a file a person broke: not shown
      }
    }),
  );

  return found.filter((f) => !!f);
}

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** A task worktree must be a real directory under the configured worktrees directory with no .env (agents never see real secrets). */
async function checkWorktree(worktree: string): Promise<void> {
  if (
    !worktree.startsWith(worktrees) ||
    (await realpath(worktree)) !== worktree
  )
    throw new Error(`Unexpected task worktree ${worktree}`);

  if (await exists(`${worktree}/.env`))
    throw new Error("Worktree .env is present");
}

/**
 * The branch a task builds on and its draft PR targets: the configured base, or a stack's `stack/<name>`. provision records
 * it on the task branch, so everything that compares against it (gates, digests, the board's diff, Pi) agrees.
 */
async function baseOf(worktree: string): Promise<string> {
  const branch = await run(worktree, "git", ["branch", "--show-current"]);
  return run(worktree, "git", ["config", `branch.${branch}.factoryBase`]).catch(
    () => config.base,
  );
}

const forkPoint = async (worktree: string) =>
  run(worktree, "git", [
    "merge-base",
    "HEAD",
    `origin/${await baseOf(worktree)}`,
  ]);

/**
 * The task's change: files that differ from where the branch left its base, committed or not, so a second
 * delivery after a UAT failure still shows, tests and fingerprints the whole change. `since: 'HEAD'` gives
 * only what is not yet committed.
 */
/**
 * Copies every skill pack (factory.config.json), and upstream ponytail's two skills with the core pack, into `dir`'s
 * .agents/skills, beside any skills the project has, and keeps what the factory adds out of git (the repo's info/exclude, shared by its worktrees): a task never commits it.
 */
async function addSkills(dir: string, extra: string[] = []): Promise<void> {
  const names: string[] = [];

  for (const pack of config.skills.packs) {
    await cp(pack, `${dir}/.agents/skills`, {
      recursive: true,
      dereference: true,
    });
    names.push(...(await readdir(pack)));
  }

  if (config.skills.packs.includes(join(installRoot, "skills", "core")))
    for (const skill of PONYTAIL_SKILLS) {
      await cp(skill, `${dir}/.agents/skills/${basename(skill)}`, {
        recursive: true,
        dereference: true,
      });
      names.push(basename(skill));
    }

  const exclude = `${await run(dir, "git", ["rev-parse", "--path-format=absolute", "--git-common-dir"])}/info/exclude`;
  const current = await readFile(exclude, "utf8").catch(() => "");
  const have = new Set(current.split("\n"));

  const missing = [
    "/.agents/artefacts/",
    ...names.map((name) => `/.agents/skills/${name}/`),
    ...extra,
  ].filter((line) => !have.has(line));

  if (!missing.length) return;

  await mkdir(dirname(exclude), { recursive: true });
  await appendFile(
    exclude,
    `${current && !current.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`,
  );
}

export async function changedFiles(
  worktree: string,
  since?: string,
): Promise<string[]> {
  since ??= await forkPoint(worktree);

  const tracked = await run(
    worktree,
    "git",
    ["diff", "--name-only", "-z", since],
    {},
    true,
  );

  const untracked = await run(
    worktree,
    "git",
    ["ls-files", "--others", "--exclude-standard", "-z"],
    {},
    true,
  );

  const files = [
    ...new Set(`${tracked}\0${untracked}`.split("\0").filter(Boolean)),
  ].sort();

  for (const file of files) {
    const stat = await lstat(`${worktree}/${file}`).catch(() => null);

    if (
      stat?.isSymbolicLink() ||
      file.startsWith("/") ||
      file.split("/").includes("..")
    )
      throw new Error(`Unsafe task path: ${file}`);
  }

  return files;
}

const contents = async (worktree: string) =>
  Promise.all(
    (await changedFiles(worktree)).map(
      async (file) => [file, await run(worktree, "git", ["hash-object", "--", file]).catch(() => "deleted")] as const,
    ),
  );

/** sha256 over each changed file's path and blob hash: the exact content tests ran on and the human approved. */
async function fingerprint(worktree: string): Promise<string> {
  return sha256((await contents(worktree)).map((entry) => entry.join("\0")).join("\0"));
}

export async function snapshot(worktree: string) {
  const records = await Promise.all(
    RECORDS.map(async (dir) =>
      Promise.all(
        (await readdir(`${worktree}/${dir}`, { recursive: true, withFileTypes: true }).catch(() => [])).map(async (e) => {
          const path = join(e.parentPath, e.name);
          const hash = e.isFile() ? sha256(await readFile(path, "utf8")) : e.isSymbolicLink() ? `link ${await readlink(path)}` : "dir";
          return [relative(worktree, path), hash] as const;
        }),
      ),
    ),
  );

  return new Map([...(await contents(worktree)), ...records.flat()]);
}

async function afterStep(worktree: string, role: RoleName, before: Map<string, string>, scope: string[] = []) {
  const refused = refusedChanges(role, before, await snapshot(worktree), scope);

  if (refused.length) throw Error(`The ${role} step changed what its role may not change: ${refused.join(", ")}`);

  if (role === "coder") await inspect(worktree);
}

const stepsInFlight = new Set<string>();

export async function guarded<T>(worktree: string, role: RoleName, step: () => Promise<T>, scope: string[] = [], baselines?: string) {
  for (const name of baselines ? await readdir(baselines).catch(() => []) : []) {
    const file = join(baselines!, name);

    if (stepsInFlight.has(file)) continue;

    const earlier = JSON.parse(await readFile(file, "utf8"));
    await afterStep(worktree, earlier.role, new Map(earlier.before), earlier.scope);
    await rm(file, { force: true });
  }

  const before = await snapshot(worktree);
  const file = baselines && join(baselines, `${randomUUID()}.json`);

  if (file) {
    stepsInFlight.add(file);
    await mkdir(baselines!, { recursive: true });
    await writeFile(file, JSON.stringify({ role, scope, before: [...before] }));
  }

  let passed = false;

  const check = async () => {
    await afterStep(worktree, role, before, scope);
    passed = true;
  };

  try {
    const reply = await step().catch(async (error) => {
      await check();
      throw error;
    });

    await check();
    return reply;
  } finally {
    if (file) {
      stepsInFlight.delete(file);

      if (passed) await rm(file, { force: true });
    }
  }
}

async function inspect(worktree: string) {
  await checkWorktree(worktree);
  const files = await changedFiles(worktree);

  const matches = (file: string, patterns: string[]) =>
    patterns.some((p) => matchesGlob(file, p));

  // The acceptance adapter, its fixtures and the merged checks are never a work item's to change, whatever the config
  // protects: only the factory's own commit adds an item's check, after the change is approved.
  const blocked = files.filter((file) =>
    matches(file, [
      ...config.paths.protected,
      ...[...config.acceptance.inputs, CHECKS_PATH].flatMap((p) => [p, `${p}/**`]),
    ]),
  );

  if (blocked.length)
    throw new Error(`Protected paths changed: ${blocked.join(", ")}`);

  return {
    files,
    sensitive: files.filter((file) => matches(file, config.paths.sensitive)),
    deleted: files.filter((file) => !existsSync(join(worktree, file))),
  };
}

/** Project formatters and fixers, so a fixable rule never costs the coder a round. */
async function autofix(worktree: string, item: string): Promise<void> {
  const files = (
    await Promise.all(
      (await changedFiles(worktree)).map(async (f) =>
        (await exists(`${worktree}/${f}`)) ? f : "",
      ),
    )
  ).filter(Boolean);

  const fixed = await projectCommands(worktree, config.commands.autofix, files, undefined, item);

  if (!fixed.ok) throw Error(`${fixed.gate}: ${fixed.output}`);
}

/**
 * Everything a sandbox runs — the acceptance adapter, any setup script — comes from a fresh worktree of the base
 * branch, so files that live only in the local checkout would silently not be there. Say so before a run starts.
 */
async function onBase(base: string, path: string): Promise<void> {
  const found = await run(projectRoot, "git", [
    "ls-tree",
    "--name-only",
    `origin/${base}`,
    "--",
    path,
  ]);

  if (!found)
    throw new Error(
      `${path} is not on origin/${base}. Commit it and push: each work item is built in a fresh worktree of that branch.`,
    );
}

async function remoteHead(worktree: string, branch: string): Promise<string> {
  return (
    await run(worktree, "git", ["ls-remote", "--heads", "origin", branch])
  ).split("\t")[0];
}

/** The whole task change against its base, for a person to read; untracked files show as added. */
/** Acceptance inputs that changed between `baseline` and the base branch's tip, with that tip; null when none did. */
export async function newerUatInputs(
  baseline: string,
): Promise<{ head: string; files: string[] } | null> {
  await run(projectRoot, "git", ["fetch", "origin", config.base]).catch(
    () => "",
  );

  const head = await run(projectRoot, "git", [
    "rev-parse",
    `origin/${config.base}`,
  ]);

  if (head === baseline) return null;

  const files = (
    await run(projectRoot, "git", [
      "diff",
      "--name-only",
      baseline,
      head,
      "--",
      ...acceptanceInputs,
    ])
  )
    .split("\n")
    .filter(Boolean);

  return files.length ? { head, files } : null;
}

export async function branchDiff(worktree: string): Promise<string> {
  await checkWorktree(worktree);
  const base = await forkPoint(worktree);

  const untracked = (
    await run(
      worktree,
      "git",
      ["ls-files", "--others", "--exclude-standard", "-z"],
      {},
      true,
    )
  )
    .split("\0")
    .filter(Boolean);

  // `git diff --no-index` exits 1 when the files differ, which is always here.
  const gitEnv = { ...inherited, ...(await taskGitEnv(client, worktree)) };

  const added = await Promise.all(
    untracked.map((file) =>
      exec(
        "git",
        [
          "diff",
          "--no-index",
          "--no-ext-diff",
          "--no-textconv",
          "--",
          "/dev/null",
          file,
        ],
        {
          cwd: worktree,
          env: gitEnv,
        },
      ).then(
        (r) => r.stdout,
        (e: { stdout?: string }) => e.stdout ?? "",
      ),
    ),
  );

  return [await run(worktree, "git", ["diff", base]), ...added].join("\n");
}

/**
 * The change's size against its base (docs/get-started/config.md): added + removed lines, untracked files whole,
 * a binary file 0, without `pullRequests.ignore` (or SIZE_IGNORED) and files the base's `.gitattributes` marks generated
 * (the base's, so a change can't mark its own files generated).
 */
async function measureChange(worktree: string) {
  const base = await forkPoint(worktree);
  const git = (args: string[]) => run(worktree, "git", args, {}, true);
  const tracked = numstatLines(await git(["diff", "--numstat", "-z", "--no-renames", base]));
  const untracked = (await git(["ls-files", "--others", "--exclude-standard", "-z"])).split("\0").filter(Boolean);

  const added = await Promise.all(
    untracked.map(async (file) => {
      const bytes = await readFile(join(worktree, file)).catch(() => Buffer.alloc(0));
      const newlines = bytes.filter((b) => b === 10).length;

      return {
        file,
        lines: bytes.includes(0) ? 0 : newlines + (bytes.length && bytes.at(-1) !== 10 ? 1 : 0),
      };
    }),
  );

  const files = [...tracked, ...added];
  const attrs = files.length ? (await git(["check-attr", "-z", `--source=${base}`, "linguist-generated", "--", ...files.map((f) => f.file)])).split("\0") : [];
  const generated = files.map((f) => f.file).filter((_, i) => ["set", "true"].includes(attrs[i * 3 + 2]));

  return changeSize(files, config.pullRequests.ignore ?? SIZE_IGNORED, generated);
}

/** The board's words for a delivered change: OPEN, MERGED or CLOSED. */
export async function prState(url: string): Promise<string> {
  const { state } = await tracker.delivered(url);
  return state === "accepted"
    ? "MERGED"
    : state === "rejected"
      ? "CLOSED"
      : "OPEN";
}

/**
 * Removes a finished or abandoned task: its sandboxes, worktree and local branch. Uncommitted
 * changes stop it unless `discard` is set, since they exist nowhere else. The pushed branch and PR stay on GitHub.
 */
export async function removeTask(
  worktree: string,
  workItem: string,
  discard: boolean,
): Promise<void> {
  if (await exists(worktree)) {
    await checkWorktree(worktree);

    // The history outlives the worktree. Only history.md: it is small and keeps each failure's end, while
    // checks.log (about 500 KB of test output per round) only serves a live run.
    if (await exists(historyFile(worktree))) {
      await mkdir(archiveDir(workItem), { recursive: true });
      await cp(historyFile(worktree), `${archiveDir(workItem)}/history.md`);
    }

    if (!discard) {
      const uncommitted = await changedFiles(worktree, "HEAD");

      if (uncommitted.length)
        throw new Error(
          `Uncommitted changes in ${workItem}: ${uncommitted.join(", ")}`,
        );
    }
  }

  await sandbox.remove(workItem, true);
  await sandbox.remove(workItem);
  await sandbox.remove(`${workItem}-gates`);
  await sandbox.remove(`${workItem}-tester`);
  await sandbox.remove(`${workItem}-review`);

  if (await exists(worktree)) {
    // Remove by the trusted registration, not a .git pointer supplied by the project.
    await taskGitEnv(client, worktree);
    await rm(worktree, { recursive: true });
    await run(client, "git", ["worktree", "prune"]);
  }

  if (await run(client, "git", ["branch", "--list", workItem]))
    await run(client, "git", ["branch", "-D", workItem]);

  await rm(`${historyDir(worktree)}/worktree`, { force: true });
  await rm(`${historyDir(worktree)}/steps`, { recursive: true, force: true });
}

export async function removeAgentCheckouts(inUse: Set<string>) {
  for (const entry of await readdir(worktrees).catch(() => [])) {
    const dir = `${worktrees}${entry}`;

    if (/^(tester|review|setup)-\d+$/.test(entry) && !inUse.has(dir))
      await run(client, "git", ["worktree", "remove", "--force", dir]).catch(() => rm(dir, { recursive: true, force: true }));
  }

  await run(client, "git", ["worktree", "prune"]);
}

/**
 * How many commits the checkout's local base branch is behind origin, after a fetch. Read-only: the factory never
 * moves the human's branch. Undefined when it cannot tell (no such local branch, offline).
 */
export async function localBaseBehind(): Promise<number | undefined> {
  try {
    await run(client, "git", ["fetch", "origin", config.base]);

    return Number(
      await run(client, "git", [
        "rev-list",
        "--count",
        `refs/heads/${config.base}..refs/remotes/origin/${config.base}`,
      ]),
    );
  } catch {
    return undefined;
  }
}

/** Closes the issue with a comment, unless it is closed already, and always drops this factory's claim. */
export async function closeIssue(
  number: string,
  comment: string,
): Promise<void> {
  if ((await tracker.state(number)).open) await tracker.close(number, comment);

  // A merged PR can close the issue first ("Closes #1"); the claim label must still come off.
  await tracker.release(number);
}

export async function ownsWorktree(worktree: string): Promise<boolean> {
  return (
    (await readFile(`${historyDir(worktree)}/worktree`, "utf8").catch(
      () => "",
    )) === worktree
  );
}

const mixinSources = async () =>
  (
    await Promise.all(
      harness().setup.mixins.map(async (dir) =>
        Promise.all((await readdir(dir)).sort().map((file) => readFile(join(dir, file), "utf8"))),
      ),
    )
  ).flat();

async function requireNode(item: string) {
  if (!(await sandbox.exec(item, ["node", "--version"], { timeoutMinutes: 1 })).code) return;

  const { kit, mixins } = harness().setup;

  throw Error(
    mixins.length
      ? `Flowline's Node mixin ${mixins.join(", ")} left no Node in a sandbox built from ${kit}, which Flowline needs to run ${harness().name} in the sandbox. Flowline's pinned kit or the mixin no longer fit: update Flowline.`
      : `The sandbox kit ${kit} has no Node, which Flowline needs to run Pi in the sandbox. Use a kit with Node, for example ${SHELL_KIT}.`,
  );
}

export async function projectTemplate() {
  const ref = `origin/${config.base}`;
  await run(client, "git", ["fetch", "origin", config.base]);

  const tag = templateTag(
    harness().setup.kit,
    config.commands.setup,
    config.commands.env,
    await run(client, "git", ["ls-tree", "-r", "-z", ref], {}, true),
    await mixinSources(),
  );

  const name = `flowline-${basename(stateRoot).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-$/, "")}:${tag}`;

  return admit(
    join(stateRoot, "template.lock"),
    async () => {
      if ((await sandbox.templates()).some((t) => t.name === name)) return name;

      const item = `template-${tag}`;
      const dir = `${worktrees}${item}`;
      const secrets = await projectSecrets(`fx-${item}`, "item");

      info("Building this project's sandbox template…");

      if (harness() !== piHarness && config.sandbox.kit !== SHELL_KIT) warn(kitUnused(config.sandbox.kit));

      await run(client, "git", ["-c", "core.hooksPath=/dev/null", "worktree", "add", "--detach", dir, ref]);

      try {
        await sandbox.remove(item);
        await createWithSecrets(`fx-${item}`, secrets, (hosts) =>
          sandbox.create(item, dir, harness().setup.kit, false, [], [], undefined, hosts, harness().setup.mixins, harness().setup.kitHosts),
        );

        await requireNode(item);

        const setup = await projectCommands(dir, config.commands.setup);

        if (!setup.ok) throw Error(`${setup.gate}: ${setup.output}`);

        await sandbox.saveTemplate(item, name);
        await sandbox.pruneTemplates(name);
      } finally {
        await sandbox.remove(item);
        await run(client, "git", ["worktree", "remove", "--force", dir]);
      }

      return name;
    },
    5000,
  );
}

const gitRoot = async (worktree: string) => dirname(dirname((await taskGitEnv(client, worktree)).GIT_DIR));

async function refuseRemoteCredential() {
  const credential = remoteCredential(
    await run(client, "git", ["config", "--local", "--get-regexp", "^remote\\..*url$|extraheader$"]).catch(() => ""),
  );

  if (credential)
    throw Error(
      `${credential} in ${projectRoot}/.git/config carries a credential, and agents in the sandbox can read it. Use an SSH remote or a credential helper (for example \`gh auth setup-git\`) instead.`,
    );
}

const agentMounts = async (paths: string[], readable = config.readable) =>
  readOnlyMounts(
    await realpath(installRoot),
    harness().setup.mounts(),
    await Promise.all([...readable.filter((p) => existsSync(p)), ...paths].map((p) => realpath(p))),
  );

async function createWithSecrets(name: string, secrets: SandboxSecret[], create: (hosts: string[]) => Promise<void>) {
  for (const s of secrets) await sandbox.secret(s.args);

  await create(secrets.flatMap((s) => s.hosts)).catch(async (error) => {
    for (const s of secrets) await sandbox.secret(["secret", "rm", "--sandbox", name, "--placeholder", s.placeholder, "-f"]);
    throw error;
  });
}

async function createAgentSandbox(item: string, worktree: string, mounts: string[], logins: unknown, bare = false, secrets: SandboxSecret[] = []) {
  const name = `fx-${item}`;
  const template = bare ? undefined : await projectTemplate();

  const { kit, kitHosts, mixins } = harness().setup;

  await createWithSecrets(name, [...harness().setup.secrets(name, logins), ...secrets], (hosts) =>
    sandbox.create(item, worktree, kit, false, mounts, [], template, hosts, bare ? mixins : [], kitHosts),
  );

  if (bare && mixins.length)
    await requireNode(item).catch(async (error) => {
      await sandbox.remove(item);
      throw error;
    });

  await harness().setup.after(item, name, logins);
}

async function checkoutSandbox(item: string, dir: string, role: RoleName, bare = false, readable = config.readable) {
  const secrets = role === "tester" ? await projectSecrets(`fx-${item}`, "tester") : [];

  await refuseRemoteCredential();
  await sandbox.remove(item);
  await createAgentSandbox(item, dir, await agentMounts([await gitRoot(dir)], readable), await harness().setup.logins([role], run), bare, secrets);
}

export async function prepareSandbox(item: string, worktree: string, tester = false) {
  if (!(await ownsWorktree(worktree)))
    throw Error("Worktree is not registered to this factory");

  await checkWorktree(worktree);
  await refuseRemoteCredential();

  if (tester) await harness().setup.logins(["tester"], run);

  const mounts = await agentMounts([historyDir(worktree), await gitRoot(worktree)]);
  const name = `fx-${item}`;
  const logins = await harness().setup.logins([], run);
  const secrets = await projectSecrets(name, "item");

  const existing = (await sandbox.list()).find((s) => s.name === name);

  const current =
    existing?.workspaces?.join("\n") === [worktree, ...mounts.map((p) => `${p}:ro`)].join("\n") &&
    (await builtByHarness(worktree)) &&
    (await sandbox.placeholders(item)).sort().join("\n") ===
      [...harness().setup.secrets(name, logins), ...secrets].map((s) => s.placeholder).sort().join("\n");

  if (existing && !current) {
    info(`Recreating sandbox ${name} with Flowline's read-only mounts and model credentials`);
    await sandbox.remove(item);
  }

  if (!current) {
    await createAgentSandbox(item, worktree, mounts, logins, false, secrets);
    await writeFile(harnessFile(worktree), harness().name);
  }

  const setup = await projectCommands(worktree, config.commands.setup);

  if (!setup.ok) throw Error(`${setup.gate}: ${setup.output}`);
}

/**
 * Runs the acceptance command in a fresh network-less sandbox and returns its verdict for `commit`; an adapter that
 * exits nonzero is an infrastructure failure. `inputs` (the adapter), `source/project.tar` and `checks` (a directory
 * per check, each with an executable `run`) are mounted read-only.
 */
export async function offlineAcceptance(
  item: string,
  a: {
    inputs: string;
    source: string;
    scratch: string;
    checks: string;
    commit: string;
    ref: string;
    assets?: string;
  },
) {
  // Never reuse an offline sandbox, even after an infrastructure failure.
  await sandbox.remove(item, true);

  try {
    await sandbox.create(item, a.scratch, config.sandbox.kit, true, [
      a.inputs,
      a.source,
      a.checks,
      ...(a.assets ? [a.assets] : []),
    ]);

    const result = await sandbox.exec(item, config.acceptance.command, {
      offline: true,
      workdir: a.inputs,
      timeoutMinutes: 60,
      env: {
        ...config.acceptance.env,
        FACTORY_ACCEPTANCE: "1",
        INPUTS: a.inputs,
        PROJECT_ARCHIVE: `${a.source}/project.tar`,
        CHECKS: a.checks,
        ...(a.assets ? { ASSETS: a.assets } : {}),
        REPO: config.repo,
        REF: a.ref,
        COMMIT: a.commit,
      },
    });

    if (result.code !== 0)
      throw Error(
        `Acceptance adapter failed (${result.code}):\n${result.output.length > 3000 ? result.output.slice(-3000).replace(/^[^\n]*\n/, "") : result.output}`,
      );

    return z
      .strictObject({
        commit: z.literal(a.commit),
        pass: z.boolean(),
        detail: z.string().min(1),
        checks: z.record(z.string(), z.enum(["pass", "fail", "error"])).optional(),
      })
      .parse(JSON.parse(result.stdout ?? result.output));
  } finally {
    await sandbox.remove(item, true);
  }
}

/**
 * Copies `from`'s .factory/ setup (config.json, acceptance/, docs/ and the .factory/ scripts its commands name) into
 * the setup checkout `dir`, and commits what differs there, so a setup step builds on what earlier steps wrote but
 * not yet pushed, and `untracked` still lists only the agent's files. Never assets, claims or items. Returns what
 * differed, relative to .factory/.
 */
export async function overlayFactory(from: string, dir: string) {
  const local = JSON.parse(
    await readFile(join(from, ".factory/config.json"), "utf8"),
  );

  const scripts = ["setup", "check", "gates"]
    .flatMap((k) => (local.commands?.[k] ?? []) as string[][])
    .flat()
    .map((arg) => normalize(arg))
    .filter((arg) => arg.startsWith(".factory/"))
    .map((arg) => arg.slice(".factory/".length));

  for (const path of new Set(["config.json", "acceptance", "docs", ...scripts]))
    if (
      path &&
      !["assets", "claims", "items"].includes(path.split("/")[0]!) &&
      existsSync(join(from, ".factory", path))
    )
      await cp(join(from, ".factory", path), join(dir, ".factory", path), {
        recursive: true,
      });

  const changed = (
    await run(
      dir,
      "git",
      [
        "status",
        "--porcelain",
        "--untracked-files=all",
        "-z",
        "--",
        ".factory",
      ],
      {},
      true,
    )
  )
    .split("\0")
    .filter(Boolean)
    .map((line) => line.slice(3 + ".factory/".length));

  if (changed.length) {
    await run(dir, "git", ["add", "-A", "--", ".factory"]);
    await run(dir, "git", [
      "-c",
      "user.name=Flowline",
      "-c",
      "user.email=flowline@localhost",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--no-verify",
      "-qm",
      "This checkout's .factory/ changes",
    ]);
  }

  return changed;
}

/**
 * `flowline setup sandbox|acceptance|docs`: a detached checkout of the base branch, with this checkout's .factory/
 * setup committed over it (`overlayFactory`), removed afterwards. The setup agent may write only `files` there
 * (within harnesses/pi.mjs's SETUP_FILES); `untracked` lists what else a try left behind.
 */
export async function withSetupCheckout<T>(
  work: (
    dir: string,
    tools: {
      /** Runs the setup agent, which may write only `scope` (by default, `files`). */
      ask(prompt: string, scope?: string[]): Promise<string>;
      untracked(): Promise<string[]>;
      /** Archives the checkout's commit (not the agent's files) to `file`; returns the commit. */
      archive(file: string): Promise<string>;
    },
  ) => Promise<T>,
  files: string[] = [],
): Promise<T> {
  await run(client, "git", ["fetch", "origin", config.base]);
  const dir = `${worktrees}setup-${Date.now()}`;
  await run(client, "git", [
    "-c",
    "core.hooksPath=/dev/null",
    "worktree",
    "add",
    "--detach",
    dir,
    `origin/${config.base}`,
  ]);
  const planner = currentModels().planner;
  const item = basename(dir);

  try {
    const overlaid = await overlayFactory(projectRoot, dir);

    if (overlaid.length)
      info(
        `Using this checkout's unpushed .factory/ changes: ${overlaid.join(", ")}`,
      );

    return await work(dir, {
      async ask(prompt, scope = files) {
        try {
          await checkoutSandbox(item, dir, "planner", true, []);

          return (await pi(dir, "setup", prompt, {
            paths: scope,
            vars: {
              FACTORY_READABLE: "[]",
              ...(planner ? { FACTORY_MODEL_POLICY: JSON.stringify(planner) } : {}),
            },
          }, item)).reply;
        } finally {
          await sandbox.remove(item);
        }
      },
      async untracked() {
        return (
          await run(
            dir,
            "git",
            ["status", "--porcelain", "--untracked-files=all", "-z"],
            {},
            true,
          )
        )
          .split("\0")
          .filter((line) => line.startsWith("?? "))
          .map((line) => line.slice(3));
      },
      async archive(file) {
        await run(dir, "git", ["archive", "-o", file, "HEAD"]);
        return run(dir, "git", ["rev-parse", "HEAD"]);
      },
    });
  } finally {
    await run(client, "git", ["worktree", "remove", "--force", dir]);
  }
}

const field = (node: YAMLMap, key: string) => String(node.get(key) ?? "");

/** `doc`'s block list under `key`, created when missing. */
const seqOf = (doc: Document, key: string) => {
  if (!doc.has(key)) doc.set(key, doc.createNode([]));

  const seq = doc.get(key, true) as YAMLSeq<YAMLMap>;
  seq.flow = false;
  return seq;
};

/**
 * Approved catalog or glossary changes applied to the worktree's file, its comments, layout and order kept: an update
 * replaces the entry with its id in place, an add goes where `place` says (or is skipped with its reason), a retire
 * moves the entry to `retiredPath` with when, by which item and why. A change whose id is gone (or an add whose id is
 * taken, live or retired) is skipped. Returns the files written and why any change was skipped.
 */
async function applyChanges(
  worktree: string,
  changes: (CatalogChange | TermChange)[],
  o: {
    path: string;
    retiredPath: string;
    key: string;
    what: string;
    empty: object;
    comment: string;
    date: string;
    item: string;
    place: (
      doc: Document,
      live: YAMLSeq<YAMLMap>,
      change: object,
    ) => string | { at: number; entry: object };
  },
): Promise<{ written: string[]; skipped: string[] }> {
  const skipped: string[] = [];

  if (!changes.length) return { written: [], skipped };

  const open = async (path: string, empty: object) => {
    const text = await readFile(`${worktree}/${path}`, "utf8").catch(() => "");
    return text.trim()
      ? parseDocument(text, { schema: "failsafe" })
      : new Document(empty, { schema: "failsafe" });
  };

  const doc = await open(o.path, o.empty);
  const retired = await open(o.retiredPath, { version: "1", [o.key]: [] });
  retired.commentBefore ??= o.comment;

  if (!isMap(doc.contents) || !isMap(retired.contents))
    return {
      written: [],
      skipped: [`every ${o.what} change: ${o.path} or ${o.retiredPath} is not a version: 1 map`],
    };

  const live = seqOf(doc, o.key);
  const gone = seqOf(retired, o.key);
  let changed = false;
  let retiredAny = false;

  for (const change of changes) {
    const at = live.items.findIndex((n) => field(n, "id") === change.id);

    if ("retire" in change) {
      if (at === -1) {
        skipped.push(`retire ${change.id}: the ${o.what} no longer lists ${change.id}`);
        continue;
      }

      const [node] = live.items.splice(at, 1);
      const next = live.items[at];

      if (node!.commentBefore && next)
        next.commentBefore = [node!.commentBefore, next.commentBefore]
          .filter(Boolean)
          .join("\n");

      gone.items.push(
        retired.createNode({
          ...(node!.toJSON() as object),
          retired: o.date,
          item: o.item,
          reason: change.retire.reason,
        }) as YAMLMap,
      );
      changed = retiredAny = true;
      continue;
    }

    const { update, ...entry } = change;
    const verb = update ? "update" : "add";

    if (update && at === -1) {
      skipped.push(`update ${entry.id}: the ${o.what} no longer lists ${entry.id}`);
      continue;
    }

    if (!update && at !== -1) {
      skipped.push(`add ${entry.id}: the ${o.what} already lists ${entry.id}`);
      continue;
    }

    if (!update && gone.items.some((n) => field(n, "id") === entry.id)) {
      skipped.push(`add ${entry.id}: ${o.retiredPath} lists ${entry.id}, and ids stay taken`);
      continue;
    }

    const placed = o.place(doc, live, entry);

    if (typeof placed === "string") {
      skipped.push(`${verb} ${entry.id}: ${placed}`);
      continue;
    }

    // Parsed again by `place` for the file's key order, whatever order the proposal came in.
    const node = doc.createNode(placed.entry) as YAMLMap;

    if (update) {
      node.commentBefore = live.items[at]!.commentBefore;
      live.items[at] = node;
    } else live.items.splice(placed.at, 0, node);

    changed = true;
  }

  const written: string[] = [];

  if (changed) {
    await writeFile(`${worktree}/${o.path}`, doc.toString());
    written.push(o.path);
  }

  if (retiredAny) {
    await mkdir(dirname(`${worktree}/${o.retiredPath}`), { recursive: true });
    await writeFile(`${worktree}/${o.retiredPath}`, retired.toString());
    written.push(o.retiredPath);
  }

  return { written, skipped };
}

/**
 * One acceptance run of `commit` (the pushed task branch, or the base branch's tip for a check's trial): the inputs at
 * `baseline`, the project archive and `checks` (name → files, each mounted under $CHECKS/<name>/) in an offline
 * sandbox. The run's directory keeps the inputs and report.json.
 */
async function acceptance(
  item: string,
  ref: string,
  commit: string,
  baseline: string,
  checks: Record<string, Record<string, string>>,
) {
    await realOps.uatBaseline(baseline);
    const root = `${stateRoot}/cache`;
    await mkdir(root, { recursive: true });

    const dir = await mkdtemp(`${root}/run-`),
      inputs = `${dir}/inputs`,
      scratch = `${dir}/scratch`,
      source = `${dir}/source`,
      checksDir = `${dir}/checks`;

    let completed = false;

    try {
      for (const sub of [inputs, scratch, source, checksDir]) await mkdir(sub);
      // The adapter and its fixtures come from the base branch, never from the task branch under test.
      await run(projectRoot, "git", [
        "archive",
        "-o",
        `${dir}/inputs.tar`,
        baseline,
        "--",
        ...config.acceptance.inputs,
      ]);
      await run(projectRoot, "tar", ["-xf", `${dir}/inputs.tar`, "-C", inputs]);
      await run(client, "git", [
        "archive",
        "-o",
        `${source}/project.tar`,
        commit,
      ]);

      await writeChecks(checks, checksDir);

      const verdict = await offlineAcceptance(item, {
        inputs,
        source,
        scratch,
        checks: checksDir,
        commit,
        ref,
        assets: config.acceptance.assets,
      });

      const report: UatReport = { ref, ...verdict };
      await writeFile(join(dir, "report.json"), JSON.stringify(report));
      completed = true;
      return { run: dir, report };
    } finally {
      if (completed) {
        await rm(scratch, { recursive: true, force: true });
        await rm(source, { recursive: true, force: true });
        await rm(checksDir, { recursive: true, force: true });
      } else await rm(dir, { recursive: true, force: true });
    }
}

/** Each check into its own directory under `dir`. */
async function writeChecks(checks: Record<string, Record<string, string>>, dir: string) {
  for (const [name, files] of Object.entries(checks))
    await writeCheck(join(dir, basename(historyDir(name))), files);
}

/**
 * Commits `paths` on the pushed, tested head and pushes: a factory commit of its own beside the approved change. One
 * that touches a file `allowed` refuses is dropped (the tree was clean, so only it and its files go).
 */
async function factoryCommit(
  worktree: string,
  paths: string[],
  message: string,
  allowed: (file: string) => boolean,
  what: string,
  branch?: string,
) {
  branch ??= await run(worktree, "git", ["branch", "--show-current"]);
  await run(worktree, "git", ["add", "--", ...paths]);
  await run(worktree, "git", ["commit", "-m", message]);

  try {
    const touched = (await run(worktree, "git", ["diff", "--name-only", "HEAD^", "HEAD"])).split("\n");

    if (touched.some((f) => !allowed(f)))
      throw new Error(`The commit touched more than ${what}: ${touched.join(", ")}`);

    await run(worktree, "git", ["push", "origin", `HEAD:refs/heads/${branch}`]);
  } catch (error) {
    await run(worktree, "git", ["reset", "--hard", "HEAD^"]);
    throw error;
  }
}

/** The regression suite at `commit`: each merged check's files, by item. */
async function mergedChecks(commit: string) {
  const paths = (
    await run(projectRoot, "git", ["ls-tree", "-r", "-z", "--name-only", commit, "--", `${CHECKS_PATH}/`], {}, true)
  )
    .split("\0")
    .filter(Boolean);

  const checks: Record<string, Record<string, string>> = {};

  for (const path of paths) {
    const [name, ...file] = path.slice(CHECKS_PATH.length + 1).split("/");

    // A stray file beside the checks, or a directory no item could have made, is not a check.
    if (!file.length || !/^[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(name)) continue;

    (checks[name] ??= {})[file.join("/")] = await run(projectRoot, "git", ["show", `${commit}:${path}`], {}, true);
  }

  return checks;
}

/** `flowline acceptance --all`: every merged check against the base branch's tip, with its adapter. Keeps nothing. */
export async function acceptanceAll() {
  await run(client, "git", ["fetch", "origin", config.base]);
  const commit = await run(client, "git", ["rev-parse", `origin/${config.base}`]);
  const baseline = await realOps.uatBaseline();
  const checks = await mergedChecks(baseline);
  const { run: dir, report } = await acceptance("regression-all", `origin/${config.base}`, commit, baseline, checks);
  await rm(dir, { recursive: true, force: true });
  return { checks: Object.keys(checks), report };
}

const SUBMIT = `node ${installRoot}/dist/submit.js`;

const clearSubmission = (item: string, worktree: string, path: string) =>
  sandbox.exec(item, ["sh", "-c", 'mkdir -p "$(dirname "$1")" && rm -f "$1"', "sh", path], { timeoutMinutes: 1, workdir: worktree });

async function readSubmission(item: string, worktree: string, path: string, section: Section, records?: string): Promise<Submitted | null> {
  const who = section === "review" ? "The reviewer" : "The planner";

  try {
    const read = await sandbox.exec(item, ["sh", "-c", 'cat "$1" 2>/dev/null; rm -f "$1"', "sh", path], { timeoutMinutes: 1, workdir: worktree });
    const submitted = (read.stdout ?? read.output).trim();

    if (!submitted) {
      if (records) await addEntry(records, `${who} submitted nothing`);

      return null;
    }

    const checked = validateSubmission(section, submitted);

    if ("problems" in checked) {
      if (records) await addEntry(records, `${who}'s submission was refused`, checked.problems.join("\n"));

      return null;
    }

    const value: Submitted = checked.value;

    if (records)
      await addEntry(
        records,
        "findings" in value
          ? `${who} submitted ${value.findings.length} finding${value.findings.length === 1 ? "" : "s"}`
          : `${who} submitted its check`,
      );

    return value;
  } catch {
    return null;
  }
}

async function pi<S extends Section>(worktree: string, role: RoleName, prompt: string, env: { paths?: string[]; vars?: Record<string, string> }, item: string, records?: string, section?: S): Promise<{ reply: string; submitted: Submitted<S> | null }> {
    await checkWorktree(worktree);
    const selected = currentModels()[role as "tester"];
    const path = section ? `/tmp/flowline/${randomUUID()}.json` : undefined;
    const fullPrompt = section ? `${prompt}\n\n${submitPrompt(section, SUBMIT)}` : prompt;

    const roleDecl = ROLES[role];
    const resolved = resolvePaths(role, env.paths);
    const roleWithPaths = { ...roleDecl, paths: resolved };

    const piVars: Record<string, string> = {
      FACTORY_TASK_GIT: JSON.stringify(await taskGitEnv(client, worktree)),
      FACTORY_BASE: `origin/${await baseOf(worktree)}`,
      FACTORY_READABLE: JSON.stringify([
        ...config.readable,
        historyDir(worktree),
      ]),
      FACTORY_CODER_SKILLS: JSON.stringify(config.skills.coder),
      FACTORY_CHECK_COMMANDS: JSON.stringify([...config.commands.autofix, ...config.commands.check]),
      FACTORY_COMMANDS_ENV: JSON.stringify(config.commands.env),
      FACTORY_CHANGED_CODE: JSON.stringify(config.commands.changedCode),
      ...(selected ? { FACTORY_MODEL_POLICY: JSON.stringify(selected) } : {}),
      ...(path ? { FLOWLINE_SUBMISSION: path } : {}),
    };

    const { argv, env: commandEnv } = await harness().command({
      worktree,
      prompt: fullPrompt,
      role: roleWithPaths,
      vars: { ...piVars, ...(env.vars ?? {}) },
    });

    const allEnv = { ...piVars, ...commandEnv };

    return guarded(
      worktree,
      role,
      () =>
        usingSandbox(item, async () => {
          if (path) await clearSubmission(item, worktree, path).catch(() => {});

          const r = await sandbox.exec(item, ["node", ...argv], { env: allEnv, timeoutMinutes: GATE_MINUTES, workdir: worktree });

          if (r.code) {
            if (records)
              await addEntry(records, `${harness().name} stopped the step`, r.output.trim().split("\n")[0].replace(/^Error: /, "")).catch(() => {});

            throw Error(`${harness().name} in sandbox fx-${item} failed (${r.code}): ${r.output.slice(-3000)}`);
          }

          const reply = (r.stdout ?? r.output).trim();

          return {
            reply,
            submitted: (section && path ? await readSubmission(item, worktree, path, section, records) : null) as Submitted<S> | null,
          };
        }),
      resolved,
      records && join(records, "steps"),
    );
}

function resolvePaths(role: RoleName, paths?: string[]): string[] {
  const writes = ROLES[role].writes;

  if (paths) return paths;

  if (writes === "tests") return config.paths.tests;

  if (writes === "nothing" || writes === "worktree") return [];

  throw new Error(`${role}: writes is '${writes}' but no paths were given`);
}

export const realOps: Ops = {
  paused,
  claim,
  async readIssue(number) {
    const item = await tracker.read(number);
    const issue: Issue = { ...item, number: item.id };
    return issue;
  },

  async branchExists(branch) {
    const local = await run(client, "git", ["branch", "--list", branch]);
    return (
      Boolean(local) ||
      Boolean(
        await run(client, "git", ["ls-remote", "--heads", "origin", branch]),
      )
    );
  },

  /**
   * Pins the acceptance inputs to a commit on the base branch. A task branch can edit `.factory/acceptance` in its
   * own worktree all it likes: acceptance runs what a human merged into the base branch, and nothing else.
   */
  async uatBaseline(at = `origin/${config.base}`, after, inputs = true) {
    await run(projectRoot, "git", ["fetch", "origin", config.base]).catch(
      () => "",
    );

    const commit = await run(projectRoot, "git", [
      "rev-parse",
      "--verify",
      `${at}^{commit}`,
    ]);

    await run(projectRoot, "git", [
      "merge-base",
      "--is-ancestor",
      commit,
      `origin/${config.base}`,
    ]).catch(() => {
      throw new Error(
        `Acceptance inputs must be on ${config.base}: ${commit} is not`,
      );
    });

    // Forward only along the base branch, so a run can't be pointed back at inputs it already failed.
    if (after)
      await run(projectRoot, "git", [
        "merge-base",
        "--is-ancestor",
        after,
        commit,
      ]).catch(() => {
        throw new Error(
          `UAT inputs only move forward: ${commit} does not descend from ${after}`,
        );
      });

    // Acceptance `off`: the commit still pins the knowledge (ADRs, catalog, glossary); no adapter is needed.
    if (!inputs) return commit;

    // Only regular files, all present: a symlink in the inputs could point a UAT run outside the tree.
    const paths = (
      await run(projectRoot, "git", [
        "ls-tree",
        "-r",
        "--full-tree",
        commit,
        "--",
        ...acceptanceInputs,
      ])
    )
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const match = /^100(?:644|755) blob [a-f0-9]+\t(.+)$/.exec(line);

        if (!match)
          throw new Error(`Unsupported acceptance input at ${commit}: ${line}`);

        return match[1];
      });

    // The default command runs an adapter only `flowline setup acceptance` writes; say so before any sandbox.
    if (
      config.acceptance.command.join(" ") ===
        "bash .factory/acceptance/run.sh" &&
      !paths.includes(".factory/acceptance/run.sh")
    )
      throw new Error(
        `No acceptance adapter on ${config.base}: run \`flowline setup acceptance\`, commit and push .factory/acceptance/, then Retry.`,
      );

    for (const input of acceptanceInputs)
      if (!paths.some((p) => p === input || p.startsWith(`${input}/`)))
        throw new Error(
          `${input} is not on ${config.base} (at ${commit.slice(0, 8)}). Commit it and push: acceptance runs what ` +
            `is on the base branch, never what a task branch carries.`,
        );
    return commit;
  },

  async provision(branch, base, tester) {
    // Always branch from the remote tip; the local base checkout is never kept current.
    await run(client, "git", ["fetch", "origin", base]);
    await onBase(base, ".factory");

    // The tracker's id leads the name, so accept any safe ref: no option-like or traversing names.
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(branch) ||
      branch.includes("..")
    )
      throw Error("Invalid task branch");

    checkItemName(branch);

    const worktree = `${worktrees}${branch}`;

    if (await exists(worktree)) {
      await checkWorktree(worktree);

      if (
        (await run(worktree, "git", ["branch", "--show-current"])) !== branch ||
        (await baseOf(worktree)) !== base
      )
        throw Error("Unexpected task registration");

      await prepareSandbox(branch, worktree, tester);
      return worktree;
    }

    await run(client, "git", [
      "-c",
      "core.hooksPath=/dev/null",
      "worktree",
      "add",
      "-b",
      branch,
      worktree,
      `origin/${base}`,
    ]);
    await mkdir(historyDir(worktree), { recursive: true });
    await writeFile(`${historyDir(worktree)}/worktree`, worktree);
    await run(client, "git", ["config", `branch.${branch}.factoryBase`, base]);
    await checkWorktree(worktree);
    await mkdir(`${worktree}/.agents/artefacts`, { recursive: true });

    // A project that keeps AGENTS.md out of its repo (gitignored in the checkout) still gives every task one.
    const agentsMd =
      !(await exists(`${worktree}/AGENTS.md`)) &&
      (await exists(`${client}/AGENTS.md`));

    if (agentsMd) await cp(`${client}/AGENTS.md`, `${worktree}/AGENTS.md`);

    await addSkills(worktree, agentsMd ? ["/AGENTS.md"] : []);

    // A stack member reads the stack's design and history: what earlier PRs decided.
    if (base.startsWith("stack/") && (await exists(stackDir(base)))) {
      await cp(stackDir(base), `${worktree}/.agents/artefacts/stack`, {
        recursive: true,
      });
    }

    await prepareSandbox(branch, worktree, tester);
    return worktree;
  },

  checkWorktree,

  runPi: (worktree, role, prompt, section) => pi(worktree, role as RoleName, prompt, {}, basename(worktree), historyDir(worktree), section),

  async writeCheck(workItem, base, prompt, revise) {
    // The tester's own detached checkout of the base branch: no plan, no change, no history of the item.
    checkItemName(workItem);
    await run(client, "git", ["fetch", "origin", base]);
    const dir = `${worktrees}tester-${Date.now()}`;
    const item = `${workItem}-tester`;
    await run(client, "git", ["-c", "core.hooksPath=/dev/null", "worktree", "add", "--detach", dir, `origin/${base}`]);

    try {
      if (revise) await cp(checkDir(workItem), join(dir, CHECK_DIR), { recursive: true });

      await checkoutSandbox(item, dir, "tester");

      const reply = await usingSandbox(item, async () => {
        const setup = await projectCommands(dir, config.commands.setup, [], undefined, item);

        if (!setup.ok) throw Error(`${setup.gate}: ${setup.output}`);

        return (await pi(dir, "tester", prompt, { paths: [`${CHECK_DIR}/**`] }, item)).reply;
      });

      const files = await readCheck(join(dir, CHECK_DIR));

      if (!files.run) throw Error(`The tester wrote no ${CHECK_DIR}/run`);

      await writeCheck(checkDir(workItem), files);
      return { reply, files };
    } finally {
      await sandbox.remove(item).finally(() => run(client, "git", ["worktree", "remove", "--force", dir]));
    }
  },

  saveCheck: (workItem, files) => writeCheck(checkDir(workItem), files),

  async trialCheck(workItem, base, baseline) {
    await run(client, "git", ["fetch", "origin", base]);
    const commit = await run(client, "git", ["rev-parse", `origin/${base}`]);
    const checks = { [workItem]: await readCheck(checkDir(workItem)) };
    const { run: dir, report } = await acceptance(workItem, `origin/${base}`, commit, baseline, checks);
    await rm(dir, { recursive: true, force: true });
    return report;
  },

  inspect,
  fingerprint,
  diff: branchDiff,
  changeSize: measureChange,
  record,
  friction: (worktree, delta) =>
    updateFriction(basename(worktree), (f) => addFriction(f, delta)),
  frictionOf: (worktree) => readFriction(basename(worktree)),

  async knowledge(at) {
    const show = (path: string) =>
      run(projectRoot, "git", ["show", `${at}:${path}`]);

    const paths = (
      await run(projectRoot, "git", [
        "ls-tree",
        "--name-only",
        at,
        "--",
        `${ADR_DIR}/`,
      ])
    )
      .split("\n")
      .filter((p) => p.endsWith(".md"))
      .sort();

    return {
      adrs: await Promise.all(
        paths.map(async (path) => ({
          name: basename(path),
          text: await show(path),
        })),
      ),
      adrTemplate: await show(".factory/templates/adr.md").catch(() =>
        readFile(`${installRoot}/templates/adr.md`, "utf8"),
      ),
      prTemplate: await show(".factory/templates/pr.md").catch(() =>
        readFile(`${installRoot}/templates/pr.md`, "utf8"),
      ),
      primitives: await show(PRIMITIVES_PATH).catch(() => ""),
      retired: await show(RETIRED_PATH).catch(() => ""),
      context: await show(CONTEXT_PATH).catch(() => ""),
      retiredTerms: await show(RETIRED_TERMS_PATH).catch(() => ""),
    };
  },

  async commitAdrs(worktree, drafts, primitives, terms, item) {
    await checkWorktree(worktree);
    const base = await baseOf(worktree);
    await run(worktree, "git", ["fetch", "origin", base]);

    // The next free number on the base branch now, or on this branch if it already carries a later one.
    const taken = (
      await Promise.all(
        ["HEAD", `origin/${base}`].map((ref) =>
          run(worktree, "git", [
            "ls-tree",
            "--name-only",
            ref,
            "--",
            `${ADR_DIR}/`,
          ]),
        ),
      )
    )
      .flatMap((out) => out.split("\n"))
      .filter(Boolean)
      .map((p) => basename(p));

    const date = new Date().toISOString().slice(0, 10);
    const files = numberAdrs(drafts, taken, date);

    await mkdir(`${worktree}/${ADR_DIR}`, { recursive: true });

    for (const file of files)
      await writeFile(`${worktree}/${file.path}`, file.text);

    const catalog = await applyChanges(worktree, primitives, {
      path: PRIMITIVES_PATH,
      retiredPath: RETIRED_PATH,
      key: "primitives",
      what: "catalog",
      empty: { version: "1", groups: [], primitives: [] },
      comment:
        " Primitives retired by Flowline work items, moved here from ../primitives.yaml with when, by which item and\n why. Kept for their history and never path-checked; their ids stay taken.",
      date,
      item,
      // An add goes after its group's last entry, its group added first when new.
      place(doc, live, change) {
        const { groupName, ...entry } = change as Exclude<CatalogChange, { retire: unknown }>;
        const groups = seqOf(doc, "groups");

        if (!groups.items.some((g) => field(g, "id") === entry.group)) {
          if (!groupName) return `group ${entry.group} is not in the catalog`;

          groups.items.push(doc.createNode({ id: entry.group, name: groupName }) as YAMLMap);
        }

        const last = live.items.findLastIndex((n) => field(n, "group") === entry.group);
        return { at: last === -1 ? live.items.length : last + 1, entry: Primitive.parse(entry) };
      },
    });

    const glossary = await applyChanges(worktree, terms, {
      path: CONTEXT_PATH,
      retiredPath: RETIRED_TERMS_PATH,
      key: "terms",
      what: "glossary",
      empty: { version: "1", terms: [] },
      comment:
        " Terms retired by Flowline work items, moved here from ../context.yaml with when, by which item and why. Kept\n for their history; their ids stay taken.",
      date,
      item,
      place: (_doc, live, change) => ({ at: live.items.length, entry: Term.parse(change) }),
    });

    const written = [...catalog.written, ...glossary.written];
    const skipped = [...catalog.skipped, ...glossary.skipped];

    if (!files.length && !written.length)
      return { head: await run(worktree, "git", ["rev-parse", "HEAD"]), skipped };

    await factoryCommit(
      worktree,
      [...files.map((f) => f.path), ...written],
      "docs: record the decisions, building blocks and terms approved with this change",
      (f) =>
        f.startsWith(`${ADR_DIR}/`) ||
        [PRIMITIVES_PATH, RETIRED_PATH, CONTEXT_PATH, RETIRED_TERMS_PATH].includes(f),
      "ADRs, the catalog and the glossary",
    );

    return { head: await run(worktree, "git", ["rev-parse", "HEAD"]), skipped };
  },

  async checkSkills(worktree, skills) {
    await checkWorktree(worktree);
    await run(installRoot, "node", [
      `${installRoot}/scripts/role-tools.mjs`,
      "skills",
      worktree,
      JSON.stringify(skills),
    ]);
  },

  async updateIssueSection(number, name, text) {
    await tracker.section(number, name, text);
  },

  removeWorktree: (worktree, workItem) => removeTask(worktree, workItem, true),

  async recordSplit(base, member, parts) {
    await mkdir(`${stackDir(base)}/splits`, { recursive: true });
    await writeFile(splitFile(base, member), JSON.stringify(parts, null, 2));
  },

  async recordMemberPr(base, member, pr) {
    await mkdir(`${stackDir(base)}/members`, { recursive: true });
    await writeFile(memberPrFile(base, member), JSON.stringify(pr, null, 2));
  },

  async runGates(worktree) {
    await checkWorktree(worktree);
    await mkdir(historyDir(worktree), { recursive: true });
    const log = (text: string) => appendFile(checksLog(worktree), text);
    const item = `${basename(worktree)}-gates`;
    const secrets = await projectSecrets(`fx-${item}`, "gates");

    await run(worktree, "git", ["clean", "-fdX", "-e", "!/AGENTS.md", "-e", "!/.agents/skills/**", "-e", "!/.agents/artefacts/stack/**"]);
    await sandbox.remove(item);

    try {
      const mounts = [await realpath(await gitRoot(worktree))];
      const template = await projectTemplate();

      await createWithSecrets(`fx-${item}`, secrets, (hosts) => sandbox.create(item, worktree, harness().setup.kit, false, mounts, [], template, hosts, [], harness().setup.kitHosts));

      return await usingSandbox(item, async () => {
        const setup = await projectCommands(worktree, config.commands.setup, [], log, item);

        if (!setup.ok) return setup;

        await autofix(worktree, item);
        const result = await projectCommands(worktree, [...config.commands.check, ...config.commands.gates], [], log, item);
        await inspect(worktree);
        return result;
      });
    } finally {
      await sandbox.remove(item);
    }
  },

  async commitAndPush(worktree, message) {
    const branch = await run(worktree, "git", ["branch", "--show-current"]);

    if (!(await changedFiles(worktree)).length)
      throw new Error("No changes to publish");

    // Nothing new since the last push (a redelivery with the same code): publish nothing, UAT the pushed commit.
    const files = await changedFiles(worktree, "HEAD");

    if (files.length) {
      await run(worktree, "git", ["add", "--", ...files]);
      await run(worktree, "git", ["commit", "-m", message]);
    }

    try {
      await run(worktree, "git", ["push", "-u", "origin", branch]);
    } catch (error) {
      // Undo only the commit just made, so the approved files are uncommitted again and a retry starts clean.
      if (files.length)
        await run(worktree, "git", ["reset", "--mixed", "HEAD^"]);

      throw error;
    }

    return run(worktree, "git", ["rev-parse", "HEAD"]);
  },

  async pushedHead(worktree) {
    const branch = await run(worktree, "git", ["branch", "--show-current"]);
    const head = await run(worktree, "git", ["rev-parse", "HEAD"]);

    if (
      (await changedFiles(worktree, "HEAD")).length ||
      (await remoteHead(worktree, branch)) !== head
    )
      return "";

    return head;
  },

  mergedChecks,

  async commitCheck(worktree, workItem, hash, covers) {
    await checkWorktree(worktree);
    const files = await readCheck(checkDir(workItem));

    if (checkHash(files) !== hash) throw Error("The item's check changed since it was approved");

    // What the PR changed (the pushed, tested head is clean), plus the tester's own globs.
    const changed = await changedFiles(worktree);
    const dir = `${CHECKS_PATH}/${basename(historyDir(workItem))}`;
    await writeCheck(join(worktree, dir), { ...files, covers: [...new Set([...changed, ...covers])].join("\n") + "\n" });

    await factoryCommit(
      worktree,
      [dir],
      `test(acceptance): add the check for ${workItem} to the regression suite`,
      (f) => f.startsWith(`${dir}/`),
      dir,
    );

    return run(worktree, "git", ["rev-parse", "HEAD"]);
  },

  async runUat(branch, baseline, check, regression = {}) {
    const commit = await remoteHead(client, branch);

    if (
      !/^[a-f0-9]{40,64}$/.test(commit) ||
      (await run(client, "git", ["rev-parse", `refs/heads/${branch}`])) !==
        commit
    )
      throw Error("Local task commit does not match remote");

    const checks: Record<string, Record<string, string>> = {};

    if (check) {
      const files = await readCheck(checkDir(branch));

      if (checkHash(files) !== check)
        throw Error("The item's check changed since it was approved");

      checks[branch] = files;
    }

    return acceptance(branch, branch, commit, baseline, { ...regression, ...checks });
  },

  async openDraftPr(worktree, title, body) {
    const branch = await run(worktree, "git", ["branch", "--show-current"]);
    return (await tracker.deliver(branch, await baseOf(worktree), title, body))
      .url;
  },

  async commentOnIssue(number, text) {
    await tracker.comment(number, text);
  },
};

const splitFile = (branch: string, member: string) =>
  `${stackDir(branch)}/splits/${member}.json`;

const memberPrFile = (branch: string, member: string) =>
  `${stackDir(branch)}/members/${member}.json`;

export const realStackOps: StackOps = {
  paused,
  claim,
  readIssue: realOps.readIssue,
  commentOnIssue: realOps.commentOnIssue,

  record: (branch, title, body) => addEntry(stackDir(branch), title, body),

  async saveDesign(branch, design) {
    await mkdir(stackDir(branch), { recursive: true });
    await writeFile(`${stackDir(branch)}/design.md`, `${design.trim()}\n`);
  },

  async createStackBranch(branch) {
    if (await run(client, "git", ["ls-remote", "--heads", "origin", branch]))
      return;

    await run(client, "git", ["fetch", "origin", config.base]);
    await run(client, "git", [
      "push",
      "origin",
      `refs/remotes/origin/${config.base}:refs/heads/${branch}`,
    ]);
  },

  async createSubIssue(parent, title, body, after) {
    return (
      await tracker.create("child", {
        title,
        body,
        parent,
        ...(after ? { after } : {}),
      })
    ).id;
  },

  async retitleIssue(number, title) {
    await tracker.retitle(number, title);
  },

  async updateIssueSection(number, name, text) {
    await tracker.section(number, name, text);
  },

  async withReviewCheckout(name, work) {
    // Never use the read-only base checkout for an agent session.
    checkItemName(name);
    await run(client, "git", ["fetch", "origin", config.base]);
    const dir = `${worktrees}review-${Date.now()}`;
    const item = `${name}-review`;
    await run(client, "git", [
      "worktree",
      "add",
      "--detach",
      dir,
      `origin/${config.base}`,
    ]);

    try {
      await addSkills(dir);
      await checkoutSandbox(item, dir, "review");
      return await usingSandbox(item, () => work((prompt, section) => pi(dir, "review" as RoleName, prompt, {}, item, undefined, section)));
    } finally {
      await sandbox.remove(item).finally(() => run(client, "git", ["worktree", "remove", "--force", dir]));
    }
  },

  async splitOf(branch, member) {
    const text = await readFile(splitFile(branch, member), "utf8").catch(
      () => "",
    );

    return text ? (JSON.parse(text) as string[]) : [];
  },

  async issueOpen(number) {
    return (await tracker.state(number)).open;
  },

  closeIssue,

  async memberPr(branch, member) {
    const text = await readFile(memberPrFile(branch, member), "utf8").catch(() => "");

    return text ? JSON.parse(text) : null;
  },

  prTemplate: async () => (await realOps.knowledge(config.base)).prTemplate,

  async openStackPr(branch, title, body) {
    return (await tracker.deliver(branch, config.base, title, body)).url;
  },

  writeCheck: (name, prompt, revise) => realOps.writeCheck(name, config.base, prompt, revise),
  saveCheck: realOps.saveCheck,
  trialCheck: async (name) => realOps.trialCheck(name, config.base, await realOps.uatBaseline()),

  async mergedChecks(branch) {
    await run(client, "git", ["fetch", "origin", config.base, branch]);
    const base = await run(client, "git", ["merge-base", `origin/${config.base}`, `origin/${branch}`]);
    const baseline = await realOps.uatBaseline(base);
    return { baseline, checks: await mergedChecks(baseline) };
  },

  async finalUat(branch, baseline, check, regression) {
    await run(client, "git", ["fetch", "origin", branch]);
    const commit = await run(client, "git", ["rev-parse", `origin/${branch}`]);
    const name = basename(historyDir(branch));
    const checks = { ...regression };

    if (check) {
      const files = await readCheck(checkDir(name));

      if (checkHash(files) !== check) throw Error("The stack's check changed since it was approved");

      checks[name] = files;
    }

    return acceptance(name, `origin/${branch}`, commit, baseline, checks);
  },

  async commitCheck(branch, at, hash, covers) {
    const name = basename(historyDir(branch));
    const files = await readCheck(checkDir(name));

    if (checkHash(files) !== hash) throw Error("The stack's check changed since it was approved");

    await run(client, "git", ["fetch", "origin", config.base, branch]);
    const dir = `${worktrees}stack-check-${Date.now()}`;
    await run(client, "git", ["-c", "core.hooksPath=/dev/null", "worktree", "add", "--detach", dir, at]);

    // ponytail: a crash between the push and the run saving it leaves the branch ahead of `at`, and a retry's push is
    // refused; adopt a head whose only change is this check if that ever happens.
    try {
      // Every file the whole stack changed (its members' merged checks aside), plus the tester's own globs.
      const changed = (await run(dir, "git", ["diff", "--name-only", `origin/${config.base}...HEAD`]))
        .split("\n")
        .filter((f) => f && !f.startsWith(`${CHECKS_PATH}/`));

      const path = `${CHECKS_PATH}/${name}`;
      await writeCheck(join(dir, path), { ...files, covers: [...new Set([...changed, ...covers])].join("\n") + "\n" });

      await factoryCommit(
        dir,
        [path],
        `test(acceptance): add the check for ${branch} to the regression suite`,
        (f) => f.startsWith(`${path}/`),
        path,
        branch,
      );

      return await run(dir, "git", ["rev-parse", "HEAD"]);
    } finally {
      await run(client, "git", ["worktree", "remove", "--force", dir]);
    }
  },
};
