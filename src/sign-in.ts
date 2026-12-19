import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  currentModels,
  HARNESSES,
  installRoot,
  localSettings,
  type ModelRole,
  setLocalHarness,
  setModel,
  settingsFile,
} from "./config.ts";
import { claudeModels, claudeModelsLine, harness, piHarness, type Run } from "./harness.ts";
import { ANTHROPIC_MODELS } from "./kit.ts";
import { type ProviderAccess, signedIn } from "./sandbox.ts";
import {
  choose,
  fail,
  info,
  interactive,
  intro,
  ok,
  outro,
  warn,
  yesNo,
} from "./ui.ts";

const ROLES: ModelRole[] = ["planner", "coder", "review", "tester"];
const HELPER_COMMANDS = ["access", "role-models"];

type Questions = {
  model(role: ModelRole, choices: string[]): Promise<string | undefined>;
  scope(
    role: ModelRole,
    model: string,
  ): Promise<"team" | "local" | undefined>;
};

function piCommand(args: string[]): [string, string[]] {
  const standIn = process.env.FACTORY_PI;

  if (standIn) return [standIn, args];

  const program = HELPER_COMMANDS.includes(args[0])
    ? join(installRoot, "scripts/harnesses/pi.mjs")
    : fileURLToPath(
        new URL(
          "bundle/cli.js",
          import.meta.resolve("@earendil-works/pi-coding-agent"),
        ),
      );

  return [process.execPath, [program, ...args]];
}

function piRead(args: string[]) {
  const [command, argv] = piCommand(args);

  try {
    return runPi(command, argv);
  } catch (error) {
    const stderr = (error as { stderr?: Buffer | string }).stderr?.toString().trim();

    throw new Error(
      `flowline pi ${args.join(" ")} failed${stderr ? `:\n${stderr}` : ""}`,
    );
  }
}

function runPi(command: string, argv: string[]) {
  return execFileSync(command, argv, {
    encoding: "utf8",
    env: {
      ...process.env,
      FACTORY_MODEL_POLICIES: JSON.stringify(currentModels()),
    },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
}

const providerLogins = (): ProviderAccess[] =>
  JSON.parse(piRead(["access", ...ROLES]));

const roleModels = (): Record<ModelRole, string[]> =>
  JSON.parse(piRead(["role-models", ...ROLES]));

export function parseModelTable(listed: string) {
  return listed
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(
      (cells) =>
        cells.length >= 6 &&
        /^(?:yes|no)$/.test(cells.at(-1)!) &&
        /^(?:yes|no)$/.test(cells.at(-2)!),
    )
    .map(([provider, model]) => `${provider}/${model}`);
}

function loginProblem(logins: ProviderAccess[]) {
  try {
    signedIn(logins);
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

const unused: Run = async () => "";

export async function modelProvidersSignedIn() {
  if (harness() !== piHarness) return harness().setup.logins([], unused).then(() => true, () => false);

  try {
    return !loginProblem(providerLogins());
  } catch {
    return false;
  }
}

const teamScope = { value: "team" as const, label: "the team", hint: ".factory/config.json" };

const localScope = { value: "local" as const, label: "this machine only", hint: settingsFile };

const prompts: Questions = {
  model: (role, choices) =>
    choose(
      `Which model should ${role} use?`,
      choices.map((model) => ({ value: model, label: model })),
    ),
  scope: (role, model) => choose(`Set ${role} to ${model} for`, [teamScope, localScope]),
};

const claudePrompts: Questions = {
  ...prompts,
  scope: (role, model) => choose(`Set ${role} to ${model} for`, [localScope, teamScope]),
};

const where = (scope: "team" | "local") =>
  scope === "local" ? settingsFile : ".factory/config.json";

export const rolesWithoutLogin = (
  used: Record<string, string[]>,
  missing: string[],
) =>
  ROLES.filter(
    (role) => used[role]?.[0] && missing.includes(used[role][0].split("/")[0]),
  );

export async function chooseModels(
  roles: ModelRole[],
  choices: string[],
  questions: Questions = prompts,
) {
  for (const role of roles) {
    const model = await questions.model(role, choices);

    if (!model) continue;

    const scope = await questions.scope(role, model);

    if (!scope) continue;

    await setModel(role, model, scope);
    ok(`${role}: ${model} (${where(scope)})`);
  }
}

async function setupClaudeModels() {
  const signedIn = () => harness().setup.logins([], unused).then(() => undefined, (error: Error) => error.message);

  let problem = await signedIn();

  if (problem && interactive() && (await yesNo("Sign in to Claude Code now? (flowline login)"))) {
    await harness().setup.signIn();
    problem = await signedIn();
  }

  if (problem) fail(problem);
  else ok("Claude Code: signed in to Claude");

  const before = await claudeModels();
  const replaced = ROLES.filter((role) => before[role].replaced);

  if (replaced.length && interactive()) await chooseModels(replaced, ANTHROPIC_MODELS, claudePrompts);

  const resolved = await claudeModels();

  for (const role of ROLES) for (const notice of resolved[role].notices) warn(notice);

  for (const role of ROLES) ok(`${role}: ${resolved[role].primary}`);

  outro(problem ?? "Claude Code will use the models above.");
}

export async function setupModels() {
  intro("flowline setup models");

  if (harness() !== piHarness) return setupClaudeModels();

  let logins = providerLogins();

  const missing = () =>
    logins.filter((login) => !login.kind).map((login) => login.provider);

  for (const provider of missing()) {
    const login = `flowline pi auth login ${provider}`;

    if (interactive() && (await yesNo(`Sign in to ${provider} now? (${login})`)))
      signIn(provider);
    else info(`${provider} needs a login: run \`${login}\`.`);
  }

  if (missing().length) logins = providerLogins();

  if (missing().length && interactive()) {
    const choices = parseModelTable(piRead(["--list-models"]));

    if (!choices.length)
      warn(
        "Pi lists no models you can use: sign in to a provider with `flowline pi auth login <provider>`.",
      );
    else {
      await chooseModels(rolesWithoutLogin(roleModels(), missing()), choices);
      logins = providerLogins();
    }
  }

  if (!logins.length)
    warn(
      "Pi names no provider for the models in effect: choose one with `flowline model <role> <provider/model>`.",
    );

  for (const login of logins)
    if (login.kind) ok(`${login.provider}: signed in`);
    else
      fail(
        `${login.provider}: no login for ${(login.models ?? []).join(", ")}`,
      );

  const problem = loginProblem(logins);

  outro(
    problem ??
      (logins.length
        ? "Signed in to every provider the models in effect use."
        : "No model in effect names a provider: nothing to sign in to."),
  );
}

function signIn(provider: string) {
  const [command, argv] = piCommand(["auth", "login", provider]);
  const { status } = spawnSync(command, argv, { stdio: "inherit" });

  if (status !== 0) fail(`flowline pi auth login ${provider} did not finish`);
}

export async function login() {
  intro("flowline login");
  await harness().setup.signIn();
  outro(`${harness().name}: sign-in finished. \`flowline setup models\` checks that every model in effect has a login.`);
}

export async function harnessCommand(args: string[]) {
  const usage = "Usage: flowline harness [pi|claude-code]";
  const [choice] = args;

  if (args.length > 1 || (choice && !HARNESSES.some((name) => name === choice))) throw new Error(usage);

  if (!choice) {
    const chosen = localSettings().harness;
    console.log(chosen ? `${chosen} (${settingsFile})` : "pi (default)");
    return;
  }

  await setLocalHarness(choice as (typeof HARNESSES)[number]);
  console.log(`harness: ${choice} (${settingsFile})`);

  const problem = await (harness() === piHarness
    ? Promise.resolve().then(() => loginProblem(providerLogins()))
    : harness().setup.logins([], unused).then(() => undefined)
  ).catch((error: Error) => error.message);

  console.log(problem ?? "Signed in.");

  if (harness() !== piHarness) console.log(claudeModelsLine(await claudeModels()));

  console.log("Takes effect from each item's next step.");
}
