import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { config, currentModels, installRoot } from "./config.ts";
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
    mounts(): string[];
    logins(roles: string[]): Promise<Logins>;
    secrets(sandbox: string, logins: Logins): SandboxSecret[];
    after(item: string, sandbox: string, logins: Logins): Promise<void>;
  };
}

const { NODE_ENV: _serverMode, ...inherited } = process.env;
const exec = promisify(execFile);

async function piAccess(roles: string[]) {
  const { stdout } = await exec(
    "node",
    [join(installRoot, "scripts/harnesses/pi.mjs"), "access", ...roles],
    {
      cwd: installRoot,
      env: { ...inherited, FACTORY_MODEL_POLICIES: JSON.stringify(currentModels()) },
      maxBuffer: 64 * 1024 * 1024,
    },
  );

  return signedIn(JSON.parse(stdout));
}

export const piHarness: Harness<Access[]> = {
  name: "Pi",
  async command({ worktree, prompt, role, vars }) {
    const argv = [
      join(installRoot, "scripts/factory.mjs"),
      "pi",
      worktree,
      prompt,
    ];

    const env: Record<string, string> = {
      FACTORY_ROLE: JSON.stringify(role),
      ...vars,
    };

    return { argv, env };
  },
  setup: {
    kit: config.sandbox.kit,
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
  },
};

export const harness = (): Harness => piHarness;
