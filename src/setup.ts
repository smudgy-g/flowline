// `flowline setup`: turn the repository you are standing in into a project this factory can work on. It writes
// `.factory/`, never anything else, and refuses rather than overwrite what is already there. Then it offers the
// steps that need an agent (`setup sandbox`, `acceptance`, `docs`), each also a command of its own.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, info, intro, note, ok, outro, warn, yesNo } from "./ui.ts";
import { gitHint, promptlessGit } from "./worktree-git.ts";

const installRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STUB = join(installRoot, "templates/acceptance/run.sh");

export type Step = { name: string; done(): boolean; run(): Promise<void> };

const read = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

/** The steps after `.factory/` exists, in order, each done when what it writes is there. */
const steps = (root: string): Step[] => {
  const later = async () => import("./sandbox-setup.ts");

  return [
    {
      name: "sandbox",
      // commands.setup is set, and every script it names is there.
      done: () => {
        try {
          const commands: string[][] =
            JSON.parse(read(join(root, ".factory/config.json")) ?? "").commands
              ?.setup ?? [];

          return (
            commands.length > 0 &&
            commands
              .flat()
              .filter((arg) => arg.endsWith(".sh"))
              .every((script) => existsSync(join(root, script)))
          );
        } catch {
          return false;
        }
      },
      run: async () => (await later()).setupSandbox(),
    },
    {
      name: "acceptance",
      // The adapter is no longer the shipped stub.
      done: () => {
        const adapter = read(join(root, ".factory/acceptance/run.sh"));
        return adapter !== undefined && adapter !== read(STUB);
      },
      run: async () => (await later()).setupAcceptance(),
    },
    {
      name: "docs",
      done: () => existsSync(join(root, ".factory/docs/primitives.yaml")),
      run: async () => (await later()).setupDocs(),
    },
  ];
};

/**
 * Offers each step that is not done, in order (`ask` says yes for `--yes`). A step that ran but is still not done,
 * declined or failed, ends the chain: the next one builds on it.
 */
export async function runSteps(
  list: Step[],
  ask: (question: string) => Promise<boolean> = yesNo,
) {
  for (const step of list) {
    if (step.done()) {
      ok(`setup ${step.name}: already done`);
      continue;
    }

    if (!(await ask(`Run \`flowline setup ${step.name}\` now?`))) {
      info(`Skipped setup ${step.name}.`);
      continue;
    }

    await step.run();

    if (!step.done()) return;
  }
}

/** The defaults a new project starts from: enough to boot, not enough to pass acceptance. */
const template = (base: string) => ({
  base,
  tracker: { command: ["local"] },
  paths: {
    tests: ["test/**", "tests/**", "**/*.test.*", "**/*.spec.*"],
    protected: [".factory/**"],
    sensitive: [],
  },
  sandbox: {
    kit: "shell",
    cpus: 2,
    memory: "2g",
    allowlist: [],
    maxConcurrent: 1,
  },
  commands: {
    changedCode: ["**/*"],
    setup: [] as string[][],
    autofix: [] as string[][],
    check: [] as string[][],
    gates: [["echo", "set commands.gates in .factory/config.json"]],
    env: { CI: "true" },
  },
});

export async function setup(baseArg?: string) {
  const root = gitRoot();
  const dir = join(root, ".factory");
  intro(`flowline setup · ${root}`);

  const base = baseArg ?? currentBranch(root) ?? "main";
  const config = join(dir, "config.json");

  if (existsSync(config)) {
    warn(`.factory/config.json exists; leaving it alone`);
  } else {
    await mkdir(dir, { recursive: true });
    await writeFile(config, `${JSON.stringify(template(base), null, 2)}\n`);
    ok(`.factory/config.json (base branch "${base}")`);
  }

  const ignore = join(dir, ".gitignore");

  if (existsSync(ignore))
    warn(
      ".factory/.gitignore exists; leaving it alone (ignore assets/ and claims/ if needed)",
    );
  else {
    await writeFile(
      ignore,
      "# Downloaded acceptance toolchains and caches (rebuild locally).\nassets/\n# Local work-item locks (never share across clones).\nclaims/\n",
    );
    ok(".factory/.gitignore (local assets and claims only)");
  }

  await mkdir(join(dir, "items"), { recursive: true });
  await mkdir(join(dir, "acceptance"), { recursive: true });
  const adapter = join(dir, "acceptance/run.sh");

  if (existsSync(adapter))
    warn(
      read(adapter) === read(STUB)
        ? ".factory/acceptance/run.sh is still the stub that refuses to pass; `flowline setup acceptance` writes a real one"
        : ".factory/acceptance/run.sh exists; leaving it alone",
    );
  else {
    await copyFile(join(installRoot, "templates/acceptance/run.sh"), adapter);
    ok(".factory/acceptance/run.sh (a stub that refuses to pass)");
  }

  for (const [what, check] of checks(root)) (check() ? ok : fail)(what);

  const unreachable = reach(root, base);

  if (unreachable)
    fail(`origin/${base} is reachable without a prompt\n${unreachable}`);
  else ok(`origin/${base} is reachable without a prompt`);

  const list = steps(root);

  if (unreachable)
    info(
      `Not offering setup sandbox, acceptance and docs: each works on a checkout of origin/${base}. Fix origin, then run \`flowline setup\` again.`,
    );
  else await runSteps(list);

  const commit = changed(root);
  const pending = list.filter((step) => !step.done());

  note(
    [
      ...(commit.length
        ? [
            `Commit and push to ${base} (runs read origin/${base}):`,
            ...commit.map((file) => `  ${file}`),
          ]
        : []),
      ...pending.map((step) => `flowline setup ${step.name}`),
      "flowline board start",
      "",
      'Tracker: local. For GitHub Issues set "tracker": { "command": ["github"] } before the first run.',
      "Guide: https://github.com/smudgy-g/flowline/blob/main/docs/config.md",
      `Installed guide: ${join(installRoot, "docs/config.md")}`,
    ].join("\n"),
    "Next",
  );

  outro(pending.length ? "Set up, with steps to go." : "Set up.");
}

/** What under .factory/ git has not got yet: new or changed, not ignored. */
/** The path of a `git status --porcelain` line ("XY path"), even one whose leading space was trimmed. */
export const porcelainPath = (line: string) =>
  line.replace(/^\s*\S{1,2}\s+/, "");

function changed(root: string) {
  try {
    return quiet(
      "git",
      ["status", "--porcelain", "--untracked-files=all", "--", ".factory"],
      root,
    )
      .split("\n")
      .filter(Boolean)
      .map(porcelainPath);
  } catch {
    return [];
  }
}

/** "" when origin has `base` and git reaches it as Flowline runs it, with no terminal; otherwise why not. */
function reach(root: string, base: string) {
  try {
    const heads = execFileSync(
      "git",
      ["ls-remote", "--heads", "origin", base],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, ...promptlessGit() },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30_000,
      },
    );

    return heads.trim() ? "" : `origin has no ${base} branch: push it first.`;
  } catch (error) {
    const stderr = String(
      (error as { stderr?: string }).stderr || (error as Error).message,
    );

    return [stderr.trim().split("\n")[0], gitHint(stderr)]
      .filter(Boolean)
      .join("\n");
  }
}

function gitRoot() {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf8",
    }).trim();
  } catch {
    throw new Error(
      "Not inside a git repository: the factory works on a checkout with an origin remote.",
    );
  }
}

const quiet = (cmd: string, args: string[], cwd: string) =>
  execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

function currentBranch(root: string) {
  try {
    return quiet("git", ["branch", "--show-current"], root) || undefined;
  } catch {
    return undefined;
  }
}

/** What a run will need, reported now rather than as a failure halfway through a lane. */
function checks(root: string): Array<[string, () => boolean]> {
  const has = (cmd: string, args: string[], cwd = root) => {
    try {
      quiet(cmd, args, cwd);
      return true;
    } catch {
      return false;
    }
  };

  const globalPi = () => {
    try {
      return existsSync(
        join(
          quiet("npm", ["root", "-g"], root),
          "@earendil-works/pi-coding-agent/dist/index.js",
        ),
      );
    } catch {
      return false;
    }
  };

  return [
    [
      "sbx is installed (every project command runs in a sandbox)",
      () => has("sbx", ["--version"]),
    ],
    [
      "sbx has a deny-all network policy",
      () => {
        try {
          const rules =
            JSON.parse(
              quiet("sbx", ["--no-input", "policy", "ls", "--json"], root),
            ).rules ?? [];

          return rules.some(
            (r: { id: string; decision: string }) =>
              r.id === "default-deny-all" && r.decision === "deny",
          );
        } catch {
          return false;
        }
      },
    ],
    [
      "pi is installed (the agents run on it)",
      () =>
        (!process.env.PI_MANAGED_INSTALL_ROOT && globalPi()) ||
        existsSync(
          join(
            process.env.PI_MANAGED_INSTALL_ROOT ||
              join(process.env.HOME ?? "", ".pi/agent/install"),
            "current-version",
          ),
        ),
    ],
  ];
}
