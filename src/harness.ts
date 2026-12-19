import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { config, currentModels, installRoot, localSettings, stateRoot } from "./config.ts";
import { CLAUDE_KIT, CLAUDE_KIT_HOSTS } from "./kit.ts";
import type { Role } from "./roles.ts";
import {
  piAuth,
  placeholder,
  sandbox,
  secretArgs,
  signedIn,
  type Access,
  type SandboxSecret,
} from "./sandbox.ts";
import { choose } from "./ui.ts";

export type Run = (cwd: string, bin: string, args: string[], env: Record<string, string>) => Promise<string>;

export interface Harness<Logins = unknown> {
  name: string;
  command(call: {
    worktree: string;
    prompt: string;
    role: Role & { paths: string[] };
    vars: Record<string, string>;
  }): Promise<{ argv: string[]; env: Record<string, string> }>;
  setup: {
    kit: string;
    mixins: string[];
    kitHosts: string[];
    mounts(): string[];
    logins(roles: string[], run: Run): Promise<Logins>;
    secrets(sandbox: string, logins: Logins): SandboxSecret[];
    after(item: string, sandbox: string, logins: Logins): Promise<void>;
    signIn(): Promise<void>;
  };
}

const commandFor =
  (adapter: string): Harness["command"] =>
  async ({ worktree, prompt, role, vars }) => ({
    argv: [join(installRoot, "scripts/factory.mjs"), adapter, worktree, prompt],
    env: { FACTORY_ROLE: JSON.stringify(role), ...vars },
  });

async function piAccess(roles: string[], run: Run) {
  const stdout = await run(
    installRoot,
    "node",
    [join(installRoot, "scripts/harnesses/pi.mjs"), "access", ...roles],
    { FACTORY_MODEL_POLICIES: JSON.stringify(currentModels()) },
  );

  return signedIn(JSON.parse(stdout));
}

export const piHarness: Harness<Access[]> = {
  name: "Pi",
  command: commandFor("pi"),
  setup: {
    kit: config.sandbox.kit,
    mixins: [],
    kitHosts: [],
    mounts: () => [
      dirname(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")))),
    ],
    logins: piAccess,
    secrets: (name, logins) =>
      logins.map((a) => ({
        hosts: a.hosts,
        placeholder: placeholder(name, a),
        args: secretArgs(name, a, [process.execPath, process.argv[1]]),
      })),
    async after(item, name, logins) {
      const auth = await sandbox.exec(item, ["sh", "-c", 'mkdir -p ~/.pi/agent && printf %s "$FACTORY_PI_AUTH" > ~/.pi/agent/auth.json'], {
        env: { FACTORY_PI_AUTH: JSON.stringify(piAuth(name, logins)) },
        timeoutMinutes: 1,
      });

      if (auth.code) throw Error(`Writing Pi's placeholder logins in ${name} failed: ${auth.output.slice(-3000)}`);
    },
    async signIn() {
      const pi = fileURLToPath(new URL("bundle/cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")));

      if (spawnSync(process.execPath, [pi, "auth", "login"], { stdio: "inherit" }).status !== 0)
        throw Error("flowline pi auth login did not finish");
    },
  },
};

export const claudeCodeHarness: Harness<void> = {
  name: "Claude Code",
  command: commandFor("claude-code"),
  setup: {
    kit: CLAUDE_KIT,
    mixins: [`${join(installRoot, "kits/flowline-node")}/`],
    kitHosts: CLAUDE_KIT_HOSTS,
    mounts: () => [],
    async logins() {
      if (!/anthropic\s+\((?:oauth configured|stored)\)/.test(await sandbox.secret(["secret", "ls"])))
        throw Error("Claude Code has no Claude login in sbx. Run `flowline login`, then retry.");
    },
    secrets: () => [],
    after: async () => {},
    async signIn() {
      const way = await choose("Sign in to Claude Code with", [
        { value: "subscription", label: "a Claude subscription", hint: "/login in a throwaway sandbox" },
        { value: "key", label: "an Anthropic API key", hint: "stored by sbx; Flowline never sees it" },
      ]);

      if (!way) throw Error("Signing in to Claude Code needs a terminal: run `flowline login` in one.");

      if (way === "key") {
        if (spawnSync("sbx", ["secret", "set", "anthropic"], { stdio: "inherit" }).status !== 0)
          throw Error("sbx secret set anthropic did not finish");

        return;
      }

      await mkdir(stateRoot, { recursive: true });

      const empty = await mkdtemp(join(stateRoot, "login-"));
      const name = `flowline-login-${Date.now()}`;

      try {
        spawnSync("sbx", ["run", "--name", name, CLAUDE_KIT, empty], { cwd: stateRoot, stdio: "inherit" });
      } finally {
        spawnSync("sbx", ["--no-input", "rm", "--force", name], { stdio: "ignore" });
        await rm(empty, { recursive: true, force: true });
      }

      await claudeCodeHarness.setup.logins([], async () => "");
    },
  },
};

export const harness = (): Harness => (localSettings().harness === "claude-code" ? claudeCodeHarness : piHarness);

type ResolvedModels = { primary: string; fallbacks: string[]; replaced?: string; notices: string[] };

export const claudeModels = async (): Promise<Record<"planner" | "coder" | "review" | "tester", ResolvedModels>> => {
  const { resolveModels } = await import(pathToFileURL(join(installRoot, "scripts/harnesses/claude-code.mjs")).href);
  const models = currentModels();

  return Object.fromEntries(
    (["planner", "coder", "review", "tester"] as const).map((role) => [role, resolveModels(models[role], role)]),
  ) as Record<"planner" | "coder" | "review" | "tester", ResolvedModels>;
};

export const claudeModelsLine = (models: Awaited<ReturnType<typeof claudeModels>>) =>
  `Claude Code: ${Object.entries(models)
    .map(([role, m]) => `${role} ${m.primary}${m.replaced ? ` (replaces ${m.replaced})` : ""}`)
    .join(", ")}`;
