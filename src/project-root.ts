import { execFileSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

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
    const lines = execFileSync("git", ["rev-parse", "--git-dir", "--git-common-dir"], {
      cwd: root,
      encoding: "utf8",
      timeout: 5000,
    })
      .trim()
      .split("\n");

    const gitDir = resolve(root, lines[0]);
    const gitCommon = resolve(root, lines[1]);

    if (gitDir === gitCommon) return root;

    const worktreeList = execFileSync("git", ["worktree", "list", "--porcelain"], {
      cwd: root,
      encoding: "utf8",
      timeout: 5000,
    });

    const match = worktreeList.match(/^worktree (.+)$/m);

    if (match) return match[1];
  } catch {}

  return root;
}
