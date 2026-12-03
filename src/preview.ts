// `flowline inspect` and `flowline preview`: look at a work item's worktree, and run its app, without running any of
// its code on the host. Git goes through the factory's guarded calls; the preview runs in the item's sandbox.
import { config } from "./config.ts";
import { branchDiff, changedFiles } from "./ops.ts";
import { sandbox } from "./sandbox.ts";

type Lane = { workItem: string; worktree: string; base: string };

export async function inspect(issue: string, lane: Lane, diff = false) {
  if (diff) return console.log(await branchDiff(lane.worktree));

  const [files, boxes] = await Promise.all([
    changedFiles(lane.worktree),
    sandbox.list().catch(() => null),
  ]);

  const box =
    boxes?.find((b) => b.name === `fx-${lane.workItem}`)?.status ??
    (boxes ? "missing" : "unavailable");

  console.log(`${lane.workItem} (from ${lane.base})
  worktree: ${lane.worktree}
  sandbox:  ${box}
  changed:  ${files.length ? `\n${files.map((f) => `    ${f}`).join("\n")}` : "nothing yet"}

Browse it without plugins or language servers, which would run its node_modules on this machine:
  nvim --clean ${lane.worktree}
Whole diff: flowline inspect ${issue} --diff
Run it: flowline preview ${issue}`);
}

/** The port a dev-server command names (`--port 5173`, `--port=5173`, `-p 5173`), unless the human overrides it. */
export function previewPort(command: string[], override?: string) {
  const named = command
    .map(
      (arg, i) =>
        /^--port=(\d+)$/.exec(arg)?.[1] ??
        (["--port", "-p"].includes(arg) ? command[i + 1] : undefined),
    )
    .find(Boolean);

  const port = Number(override ?? named);

  if (
    override !== undefined &&
    !(Number.isInteger(port) && port > 0 && port < 65536)
  )
    throw Error(`Invalid --port ${override}`);

  return Number.isInteger(port) && port > 0 && port < 65536 ? port : undefined;
}

export async function preview(item: string, override?: string) {
  const command = config.commands.preview;

  if (!command)
    throw Error(
      'Set commands.preview in .factory/config.json, e.g. ["pnpm", "dev", "--host", "0.0.0.0", "--port", "5173"]',
    );

  const port = previewPort(command, override);

  let stopped = false;

  const stop = async () => {
    if (stopped) return;

    stopped = true;

    if (port) await sandbox.unpublish(item, port).catch(() => {});

    await sandbox.stop(item).catch(() => {});
  };

  process.once("SIGINT", () => void stop().then(() => process.exit(130)));
  // Start it through admission first: publishing alone would start a stopped sandbox past the capacity check.
  await sandbox.exec(item, ["true"], { timeoutMinutes: 1 });

  if (port) {
    // A publication left by an earlier preview (or by hand) would make publish fail with a conflict.
    await sandbox.unpublish(item, port).catch(() => {});
    await sandbox.publish(item, port);
    // `localhost` can resolve to ::1 and reach some other server; the published port is IPv4 loopback.
    console.error(
      `Open http://127.0.0.1:${port}. Ctrl-C stops the preview and the sandbox.`,
    );
  } else
    console.error(
      "No port in commands.preview and no --port given, so nothing is published to this machine. Ctrl-C stops it.",
    );

  const result = await sandbox.exec(item, command, {
    env: { ...config.commands.env, FACTORY_SANDBOX_PREVIEW: "1" },
    timeoutMinutes: 120,
  });

  console.error(result.output);
  await stop();
  process.exitCode = result.code;
}
