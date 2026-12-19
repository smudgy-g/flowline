import { boardUrl, owned } from "./board-process.ts";
import { localSettings, projectRoot, settingsFile } from "./config.ts";
import { claudeModels, harness, piHarness } from "./harness.ts";
import { installedSbxProblem, setupStatus } from "./setup.ts";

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
    ...(settings.harness ? ["the harness"] : []),
    ...(roles.length ? [`${and(roles)} model${roles.length > 1 ? "s" : ""}`] : []),
    ...(settings.editor ? ["the editor"] : []),
  ];

  const newer = installedSbxProblem();

  const claude = harness() === piHarness ? undefined : await claudeModels();

  const models =
    claude &&
    `Claude Code: ${Object.entries(claude)
      .map(([role, m]) => `${role} ${m.primary}${m.replaced ? ` (replaces ${m.replaced})` : ""}`)
      .join(", ")}`;

  return [
    await boardLine(),
    ...(models ? [models] : []),
    ...(newer && !newer.refuse ? [newer.message] : []),
    ...(toDo.length ? [`Setup: ${toDo.join(", ")}`] : []),
    ...(overrides.length
      ? [`Local: ${overrides.join(", ")} (${settingsFile})`]
      : []),
  ].join("\n");
}
