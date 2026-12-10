import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export function findProjectRoot(): string | undefined {
  const asked = process.env.FACTORY_PROJECT;

  if (asked) return resolve(asked);

  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".factory/config.json"))) return dir;

    if (dirname(dir) === dir) return undefined;
  }
}
