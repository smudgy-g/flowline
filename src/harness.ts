import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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
    mounts(): string[];
    logins(roles: string[], run: Run): Promise<Logins>;
    secrets(sandbox: string, logins: Logins): SandboxSecret[];
    after(item: string, sandbox: string, logins: Logins): Promise<void>;
  };
}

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
