import { join } from "node:path";
import type { Role } from "./roles.ts";

export interface Harness {
  name: string;
  command(call: {
    worktree: string;
    prompt: string;
    role: Role & { paths: string[] };
    vars: Record<string, string>;
  }): Promise<{ argv: string[]; env: Record<string, string> }>;
}

export const piHarness: Harness = {
  name: "Pi",
  async command({ worktree, prompt, role, vars }) {
    const { installRoot } = await import("./config.ts");

    const argv = [
      join(installRoot, "scripts/factory-pi.mjs"),
      worktree,
      prompt,
    ];

    const env: Record<string, string> = {
      FACTORY_ROLE: JSON.stringify(role),
      ...vars,
    };

    return { argv, env };
  },
};
