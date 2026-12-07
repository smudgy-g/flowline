import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
const exec = promisify(execFile);

// Read registration from the checkout's private gitdir. Never discover it from mounted files.
export async function taskGitEnv(checkout: string, worktree: string) {
  if ((await realpath(worktree)) !== worktree)
    throw Error("Unexpected worktree path");

  const safe = {
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_0: "core.hooksPath",
    GIT_CONFIG_VALUE_0: "/dev/null",
    GIT_CONFIG_KEY_1: "core.fsmonitor",
    GIT_CONFIG_VALUE_1: "false",
    GIT_CONFIG_KEY_2: "submodule.recurse",
    GIT_CONFIG_VALUE_2: "false",
  };

  const common = (
    await exec(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd: checkout, env: { ...process.env, ...safe } },
    )
  ).stdout.trim();

  const entries = join(common, "worktrees");

  for (const entry of await readdir(entries, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;

    const dir = join(entries, entry.name);
    const owner = (await readFile(join(dir, "gitdir"), "utf8")).trim();

    if (resolve(dir, owner) === join(worktree, ".git"))
      return { ...safe, GIT_DIR: dir, GIT_WORK_TREE: worktree };
  }

  throw Error(`No trusted Git registration for ${worktree}`);
}

/** Git with no terminal: fail promptly on an encrypted SSH key or an HTTPS credential prompt rather than hang. */
export const promptlessGit = () => ({
  GIT_TERMINAL_PROMPT: "0",
  GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || "ssh -o BatchMode=yes",
});

/** Why a promptless git network command failed, in one sentence, when its stderr says; otherwise "". */
export function gitHint(stderr: string) {
  const why = "Flowline runs git without a terminal, so it cannot ask";

  if (/Permission denied \(publickey/.test(stderr))
    return `${why} for an SSH key's passphrase. Load the key into your ssh-agent (\`ssh-add ~/.ssh/<key>\`), then retry.`;

  if (/Host key verification failed/.test(stderr))
    return `${why} you to trust the server's SSH host key. Run \`git ls-remote origin\` once in a terminal and accept it, then retry.`;

  if (/could not read Username/.test(stderr))
    return `${why} for HTTPS credentials. Set up a credential helper (for example \`gh auth setup-git\`) or use an SSH remote, then retry.`;

  return "";
}

export function remoteCredential(gitConfig: string) {
  return gitConfig
    .split("\n")
    .find((line) =>
      /^\S*extraheader\s|^remote\.\S*url\s+[a-z][\w+.-]*:\/\/(?:[^/@\s]*:[^/@\s]*|[^/@:\s]{20,})@/i.test(line),
    )
    ?.split(/\s/)[0];
}
