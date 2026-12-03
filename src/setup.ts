// `flowline setup`: turn the repository you are standing in into a project this factory can work on. It writes
// `.factory/`, never anything else, and refuses rather than overwrite what is already there.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const installRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const ok = (text: string) => console.log(`  ✓ ${text}`);
const warn = (text: string) => console.log(`  ! ${text}`);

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
  console.log(`Setting up ${root}`);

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
    warn(".factory/acceptance/run.sh exists; leaving it alone");
  else {
    await copyFile(join(installRoot, "templates/acceptance/run.sh"), adapter);
    ok(".factory/acceptance/run.sh (a stub that refuses to pass)");
  }

  for (const [what, check] of checks(root)) (check() ? ok : warn)(what);

  console.log(`
Next:
  1. Choose tracker (local by default; set ["github"] for GitHub Issues before the first run).
  2. Run \`flowline setup sandbox\`: an agent proposes the sandbox toolchain, check and test gates, tries them
     in a sandbox and asks before writing. Then \`flowline setup acceptance\` does the same for offline
     acceptance; add each item's checks to its adapter. The stubs cannot deliver.
  3. Commit and push .factory/ to ${base}, then start the board and create a work item.
Guide: https://github.com/smudgy-g/flowline/blob/main/docs/config.md
Installed guide: ${join(installRoot, "docs/config.md")}`);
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
      "git origin remote (the factory pushes task branches to it)",
      () => has("git", ["remote", "get-url", "origin"]),
    ],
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
