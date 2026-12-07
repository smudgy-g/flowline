import { basename, matchesGlob } from "node:path";
import { config } from "./config.ts";
import { sandbox } from "./sandbox.ts";

// Quiesce the writable mount before the host reads it, including on a failed install/check.
export async function projectCommands(
  worktree: string,
  commands: string[][],
  changed: string[] = [],
  log?: (text: string) => Promise<unknown>,
) {
  const item = basename(worktree);

  const codeFiles = changed.filter((f) =>
    config.commands.changedCode.some((g) => matchesGlob(f, g)),
  );

  return usingSandbox(item, async () => {
    for (const command of commands) {
      if (command.includes("{changedCode}") && !codeFiles.length) continue;

      const argv = command.flatMap((a) =>
        a === "{changedCode}" ? codeFiles : [a],
      );

      await log?.(
        `\n=== ${new Date().toISOString()} · ${JSON.stringify(argv)}\n`,
      );

      const result = await sandbox.exec(item, argv, {
        env: config.commands.env,
        timeoutMinutes: 40,
      });

      await log?.(result.output);

      if (result.code === 124 || result.code === 137)
        throw Error(`${argv[0]} timed out or was killed`);

      if (result.code !== 0) {
        const hosts = await sandbox.blocked(item);

        const hint = hosts.length
          ? `\n\nThe sandbox blocked: ${hosts.join(", ")}. If this command needs them, add those hostnames to sandbox.allowlist in .factory/config.json.`
          : "";

        await log?.(hint);

        return {
          ok: false as const,
          gate: command.join(" "),
          output: result.output.slice(-6000) + hint,
          blocked: hosts,
        };
      }
    }

    return { ok: true as const };
  });
}

const users = new Map<string, number>();

export async function usingSandbox<T>(item: string, work: () => Promise<T>) {
  users.set(item, (users.get(item) ?? 0) + 1);

  try {
    return await work();
  } finally {
    users.set(item, users.get(item)! - 1);

    if (!users.get(item)) {
      users.delete(item);
      await quiesce(item);
    }
  }
}

async function quiesce(item: string) {
  if (
    (await sandbox.list()).some(
      (s) => s.name === `fx-${item}` && s.status !== "stopped",
    )
  )
    await sandbox.stop(item);
}
