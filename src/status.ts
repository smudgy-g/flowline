import { boardUrl, owned } from "./board-process.ts";
import { localSettings, projectRoot, settingsFile } from "./config.ts";
import { setupStatus } from "./setup.ts";

const and = (items: string[]) => new Intl.ListFormat("en-GB").format(items);

export async function boardLine() {
  const running = await owned();

  return running
    ? `Board: ${boardUrl(running.port)}`
    : "Board: not running (flowline server start)";
}

export async function statusHeader(root = projectRoot) {
  const toDo = [
    ...new Set(
      (await setupStatus(root))
        .filter((step) => !step.done)
        .map((step) => step.command),
    ),
  ];

  const settings = localSettings();
  const roles = Object.keys(settings.models);

  const overrides = [
    ...(roles.length ? [`${and(roles)} model${roles.length > 1 ? "s" : ""}`] : []),
    ...(settings.editor ? ["the editor"] : []),
  ];

  return [
    await boardLine(),
    ...(toDo.length ? [`Setup: ${toDo.join(", ")}`] : []),
    ...(overrides.length
      ? [`Local: ${overrides.join(", ")} (${settingsFile})`]
      : []),
  ].join("\n");
}
