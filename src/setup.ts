// `flowline setup`: turn the repository you are standing in into a project this factory can work on. It writes
// `.factory/`, never anything else, and refuses rather than overwrite what is already there. Then it offers the
// steps it offers rather than runs (`setup models`, `sandbox`, `acceptance`, `docs`), each also a command of its own.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { kitUnused, SBX_OLDEST, SHELL_KIT, sbxVersionProblem } from "./kit.ts";
import { findProjectRoot } from "./project-root.ts";
import { choose, fail, info, intro, note, ok, outro, warn, yesNo } from "./ui.ts";
import { gitHint, promptlessGit } from "./worktree-git.ts";

const installRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export type Step = {
  name: string;
  command: string;
  doneWhen: string;
  needs?: string;
  offered?: boolean;
  needsOrigin?: boolean;
  done(): boolean | Promise<boolean>;
  run(): Promise<void>;
};

const read = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

const steps = (root: string, base: string): Step[] => {
  const later = async () => import("./sandbox-setup.ts");

  return [
    {
      name: "machine",
      command: "flowline setup",
      doneWhen: "sbx is installed, with a deny-all network policy",
      done: () => checks(root).every(([, check]) => check()),
      run: async () => {
        for (const [what, check] of checks(root)) (check() ? ok : fail)(what);

        const newer = sbxVersionProblem(sbxVersion(root) ?? "");

        if (newer && !newer.refuse) warn(newer.message);
      },
    },
    {
      name: "project",
      command: "flowline setup",
      doneWhen: ".factory/config.json and .factory/.gitignore are written",
      done: () =>
        existsSync(join(root, ".factory/config.json")) &&
        existsSync(join(root, ".factory/.gitignore")),
      run: () => writeProject(root, base),
    },
    {
      name: "models",
      command: "flowline setup models",
      doneWhen: "every provider the models in effect use has a login",
      offered: true,
      done: async () =>
        existsSync(join(root, ".factory/config.json")) &&
        (await import("./sign-in.ts")).modelProvidersSignedIn(),
      run: async () => (await import("./sign-in.ts")).setupModels(),
    },
    {
      name: "secrets",
      command: "flowline setup secrets",
      doneWhen: "every secret the config declares has a value on this machine",
      offered: true,
      done: async () =>
        existsSync(join(root, ".factory/config.json")) &&
        (await (await import("./sandbox.ts")).secretStatus()).every(
          (secret) => secret.resolved,
        ),
      run: async () => {
        await (await import("./secrets.ts")).setupSecrets();
      },
    },
    {
      name: "sandbox",
      command: "flowline setup sandbox",
      doneWhen: "commands.setup is set, and every script it names is there",
      needs: "secrets",
      offered: true,
      needsOrigin: true,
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
      command: "flowline setup acceptance",
      doneWhen: ".factory/acceptance/run.sh is written",
      needs: "sandbox",
      offered: true,
      needsOrigin: true,
      done: () => existsSync(join(root, ".factory/acceptance/run.sh")),
      run: async () => (await later()).setupAcceptance(),
    },
    {
      name: "docs",
      command: "flowline setup docs",
      doneWhen: ".factory/docs/primitives.yaml is written",
      offered: true,
      needsOrigin: true,
      done: () => existsSync(join(root, ".factory/docs/primitives.yaml")),
      run: async () => (await later()).setupDocs(),
    },
  ];
};

export const setupStatus = (root: string) =>
  Promise.all(
    steps(root, currentBranch(root) ?? "main").map(async (step) => ({
      name: step.name,
      command: step.command,
      doneWhen: step.doneWhen,
      done: await step.done(),
    })),
  );

/**
 * Offers each step that is not done, in order (`ask` says yes for `--yes`). A step that ran but is still not done,
 * declined or failed, stops the steps that build on it; a step you said no to stops nothing.
 */
export async function runSteps(
  list: Step[],
  ask: (question: string) => Promise<boolean> = yesNo,
) {
  const failed = new Set<string>();

  for (const step of list) {
    if (await step.done()) {
      ok(`setup ${step.name}: already done`);
      continue;
    }

    if (step.needs && failed.has(step.needs)) {
      info(`Not offering setup ${step.name}: setup ${step.needs} is not done.`);
      failed.add(step.name);
      continue;
    }

    if (!(await ask(`Run \`flowline setup ${step.name}\` now?`))) {
      info(`Skipped setup ${step.name}.`);
      continue;
    }

    await step.run();

    if (!(await step.done())) failed.add(step.name);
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
    kit: SHELL_KIT,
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

async function writeProject(root: string, base: string) {
  const dir = join(root, ".factory");
  const config = join(dir, "config.json");

  if (existsSync(config)) {
    warn(`.factory/config.json exists; leaving it alone`);
  } else {
    await mkdir(dir, { recursive: true });
    await writeFile(config, `${JSON.stringify(template(base), null, 2)}\n`);
    ok(`.factory/config.json (base branch "${base}")`);
  }

  await askEditor(config, root);
  await askHarness(config);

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
}

export async function setup(baseArg?: string) {
  const root = gitRoot();
  const elsewhere = findProjectRoot();

  if (elsewhere && resolve(elsewhere) !== resolve(root))
    throw new Error(
      `This is ${root}, but Flowline's project is ${elsewhere} (FACTORY_PROJECT, or a .factory/config.json above this one): setup would write into the other one. Run it from there, or without FACTORY_PROJECT.`,
    );

  intro(`flowline setup · ${root}`);

  const base = baseArg ?? currentBranch(root) ?? "main";
  const list = steps(root, base);
  const offered = list.filter((step) => step.offered);

  for (const step of list) if (!step.offered) await step.run();

  const unreachable = reach(root, base);

  if (unreachable)
    fail(`origin/${base} is reachable without a prompt\n${unreachable}`);
  else ok(`origin/${base} is reachable without a prompt`);

  if (unreachable)
    info(
      `Not offering setup ${new Intl.ListFormat("en-GB").format(offered.filter((step) => step.needsOrigin).map((step) => step.name))}: each works on a checkout of origin/${base}. Fix origin, then run \`flowline setup\` again.`,
    );

  await runSteps(
    unreachable ? offered.filter((step) => !step.needsOrigin) : offered,
  );

  const commit = changed(root);
  const pending: Step[] = [];

  for (const step of offered) if (!(await step.done())) pending.push(step);

  note(
    [
      ...(commit.length
        ? [
            `Commit and push to ${base} (runs read origin/${base}):`,
            ...commit.map((file) => `  ${file}`),
          ]
        : []),
      ...pending.map((step) => step.command),
      "flowline server start",
      "",
      'Tracker: local. For GitHub Issues set "tracker": { "command": ["github"] } before the first run.',
      "Guide: https://github.com/smudgy-g/flowline/blob/main/docs/get-started/config.md",
      `Installed guide: ${join(installRoot, "docs/get-started/config.md")}`,
    ].join("\n"),
    "Next",
  );

  outro(pending.length ? "Set up, with steps to go." : "Set up.");
}

/**
 * The board's Open in editor, in a mode that runs none of the item's code on this host (docs/get-started/config.md). Neovim
 * runs in a terminal: xdg-terminal-exec takes the command as it is, any other $TERMINAL takes it after -e.
 */
export function editorCommand(
  editor: "code" | "zed" | "nvim",
  terminal = onPath("xdg-terminal-exec") ? "xdg-terminal-exec" : process.env.TERMINAL,
): string[] | undefined {
  if (editor === "code") return ["code", "--disable-extensions"];

  if (editor === "zed") return ["zed"];

  if (!terminal) return undefined;

  return /(?:^|\/)xdg-terminal-exec$/.test(terminal)
    ? [terminal, "nvim", "--clean"]
    : [terminal, "-e", "nvim", "--clean"];
}

const onPath = (command: string) => {
  try {
    quiet("which", [command], process.cwd());
    return true;
  } catch {
    return false;
  }
};

/** Asks once: an editor already set, in this machine's settings or the team's config (or none chosen), is left alone. */
async function askEditor(file: string, root: string) {
  let config;

  try {
    config = JSON.parse(read(file) ?? "");
  } catch {
    return; // An unreadable config is the board's to report.
  }

  const settings = await import("./config.ts").catch((error) => {
    warn((error as Error).message);
    return undefined;
  });

  if (!settings || config.editor || settings.localSettings().editor) return;

  const editor = await choose<"code" | "zed" | "nvim" | "none">("The board's Open in editor uses", [
    { value: "code", label: "VS Code", hint: "extensions off" },
    { value: "zed", label: "Zed", hint: "language servers on: they can run the item's code on this host" },
    { value: "nvim", label: "Neovim", hint: "in a terminal, no plugins" },
    { value: "none", label: "None", hint: "no button" },
  ]);

  if (!editor || editor === "none") return;

  const command = editorCommand(editor);

  if (!command)
    return warn(`No terminal for Neovim: set $TERMINAL, or set editor in ${settings.settingsFile} by hand`);

  await settings.setLocalEditor(command);
  ok(`editor: ${command.join(" ")} (this machine's settings)`);
}

const HARNESS_LABELS = { pi: "Pi", "claude-code": "Claude Code" } as const;

async function askHarness(file: string) {
  const settings = await import("./config.ts").catch(() => undefined);

  if (!settings) return;

  if (!settings.localSettings().harness) {
    const harness = await choose<"pi" | "claude-code">("Your agents run on", [
      { value: "pi", label: HARNESS_LABELS.pi, hint: "the default: any provider Pi has a login for" },
      { value: "claude-code", label: HARNESS_LABELS["claude-code"], hint: "your Claude subscription or Anthropic API key, signed in with `flowline login`" },
    ]);

    if (harness) {
      await settings.setLocalHarness(harness);
      ok(`harness: ${HARNESS_LABELS[harness]} (this machine's settings)`);
    }
  }

  const kit = JSON.parse(read(file) ?? "{}").sandbox?.kit;

  if (settings.localSettings().harness === "claude-code" && kit && kit !== SHELL_KIT) warn(kitUnused(kit));
}

/** The path of a `git status --porcelain` line ("XY path"), even one whose leading space was trimmed. */
export const porcelainPath = (line: string) =>
  line.replace(/^\s*\S{1,2}\s+/, "");

/** What under .factory/ (and the instructions file setup docs writes or adds its section to) git has not got yet: new or changed, not ignored. */
function changed(root: string) {
  try {
    return quiet(
      "git",
      [
        "status",
        "--porcelain",
        "--untracked-files=all",
        "--",
        ".factory",
        "AGENTS.md",
        "CLAUDE.md",
        ".github/copilot-instructions.md",
      ],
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
    timeout: 30_000,
  }).trim();

function currentBranch(root: string) {
  try {
    return quiet("git", ["branch", "--show-current"], root) || undefined;
  } catch {
    return undefined;
  }
}

const sbxVersion = (root: string) => {
  try {
    return quiet("sbx", ["--version"], root);
  } catch {
    return undefined;
  }
};

export const installedSbxProblem = () => sbxVersionProblem(sbxVersion(process.cwd()) ?? "");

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

  const found = sbxVersion(root);
  const problem = sbxVersionProblem(found ?? "");
  const tooOld = problem?.refuse ? problem : undefined;

  return [
    [
      "sbx is installed (every project command runs in a sandbox)",
      () => has("sbx", ["--version"]),
    ],
    [
      tooOld?.message ?? `sbx is ${SBX_OLDEST} or newer, the oldest Flowline works with`,
      () => found !== undefined && !tooOld,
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
  ];
}
