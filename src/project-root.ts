import { execFileSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export function findProjectRoot(): string | undefined {
  const asked = process.env.FACTORY_PROJECT;

  if (asked) return resolve(asked);

  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".factory/config.json"))) return resolveWorktree(dir);

    if (dirname(dir) === dir) return undefined;
  }
}

function resolveWorktree(root: string): string {
  const gitPath = join(root, ".git");

  try {
    if (lstatSync(gitPath).isDirectory()) return root;
  } catch {
    return root;
  }

  try {
    const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: root,
      encoding: "utf8",
      timeout: 5000,
    }).trim();

    if (basename(common) === ".git") return resolve(root, dirname(common));
  } catch {}

  return root;
}
