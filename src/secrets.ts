import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { config, stateRoot } from "./config.ts";
import { credentialStores, detectStore, runCommand } from "./credential-store.ts";
import { secretCommand, secretStatus } from "./sandbox.ts";
import { fail, info, intro, ok, outro, warn, yesNo } from "./ui.ts";

const service = `flowline-${basename(stateRoot)}`;
const settingsFile = join(stateRoot, "secrets.json");
const fallbackFile = join(stateRoot, "secrets.env");

export async function readSecret(
  prompt: string,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
) {
  if (input === process.stdin && !process.stdin.isTTY)
    throw Error(
      `Typing a secret needs an interactive terminal; nothing was read. Run it yourself, or write NAME=value into ${fallbackFile} by hand.`,
    );

  let muted = false;

  const echo = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) output.write(chunk);

      callback();
    },
  });

  const reader = createInterface({ input, output: echo, terminal: true });
  const typed = reader.question(prompt);
  muted = true;

  try {
    return (await typed).trim();
  } finally {
    reader.close();
    output.write("\n");
  }
}

async function writePrivate(file: string, text: string) {
  await mkdir(stateRoot, { recursive: true });
  await writeFile(file, text, { mode: 0o600 });
  await chmod(file, 0o600);
}

async function record(name: string, command?: string[]) {
  const settings = JSON.parse(
    await readFile(settingsFile, "utf8").catch(() => "{}"),
  );

  if (command) settings[name] = command;
  else delete settings[name];

  await writePrivate(settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
}

async function keepInFile(name: string, value?: string) {
  const kept = (await readFile(fallbackFile, "utf8").catch(() => ""))
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith(`${name}=`));

  const lines = value === undefined ? kept : [...kept, `${name}=${value}`];
  await writePrivate(fallbackFile, `${lines.join("\n")}\n`);
}

async function askVault() {
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await reader.question("1Password vault [Private]: ");
  reader.close();

  return answer.trim() || "Private";
}

const source = (command: string[]) =>
  command[1]?.endsWith("flowline-secret.mjs")
    ? fallbackFile
    : command.join(" ");

export async function setSecret(
  name: string,
  declared = config.secrets[name],
  ask = readSecret,
  exec = runCommand,
) {
  const hosts = declared?.hosts ?? [];

  if (!declared)
    warn(
      `${name} is not declared in .factory/config.json: add it under "secrets" with the hosts it may be sent to, or no sandbox will be given it.`,
    );

  const found = await detectStore(credentialStores(service, name, hosts), exec);

  const store =
    found?.id === "1Password"
      ? credentialStores(service, name, hosts, await askVault()).find((s) => s.id === found.id)!
      : found;

  if (store && !store.save) {
    await record(name, store.lookup);

    return ok(`${name}: ${store.id} already has it, looked up with \`${store.lookup.join(" ")}\``);
  }

  const value = await ask(`Value for ${name} (not shown): `);

  if (!value) throw Error(`Nothing typed; ${name} is unchanged.`);

  if (!store) {
    await keepInFile(name, value);
    await record(name, undefined);
    warn("No credential store here: tried 1Password, pass, libsecret, the macOS keychain and PowerShell SecretManagement.");

    return ok(`${name}: written to ${fallbackFile}, readable by you alone. Anyone who can read your home directory can read the value.`);
  }

  if (!(await store.save!(value, exec)))
    throw Error(`${store.id} would not store ${name}; nothing was recorded.`);

  const back = await exec(store.lookup);

  if (!back.ok || back.stdout.replace(/\r?\n$/, "") !== value) {
    if (store.forget) await exec(store.forget);

    throw Error(
      `${store.id} did not give ${name} back as it was stored, so the entry was removed and nothing was recorded. Store it by hand and record the lookup command in ${settingsFile}.`,
    );
  }

  await record(name, store.lookup);

  if (existsSync(fallbackFile)) await keepInFile(name, undefined);

  ok(`${name}: stored in ${store.id}, looked up with \`${store.lookup.join(" ")}\``);
}

export async function listSecrets(
  secrets = config.secrets,
  status: (names: string[]) => ReturnType<typeof secretStatus> = secretStatus,
) {
  const names = Object.keys(secrets);

  if (!names.length) {
    info('No project secrets declared: add them under "secrets" in .factory/config.json.');

    return [];
  }

  const resolved = await status(names);

  for (const secret of resolved)
    (secret.resolved ? ok : fail)(`${secret.name}: ${source(secret.command)}`);

  if (resolved.some((secret) => !secret.resolved))
    info("Run `flowline secret set <NAME>` for each ✗; until then its sandboxes refuse to start.");

  return resolved.filter((secret) => !secret.resolved).map((secret) => secret.name);
}

export async function setupSecrets(
  secrets = config.secrets,
  outstanding = listSecrets,
  store = setSecret,
  ask = (name: string) =>
    process.stdin.isTTY
      ? yesNo(`Store a value for ${name} now?`)
      : Promise.resolve(false),
) {
  intro("flowline setup secrets");

  const left: string[] = [];

  for (const name of await outstanding(secrets)) {
    if (!(await ask(name))) {
      left.push(name);
      continue;
    }

    try {
      await store(name);
    } catch (error) {
      fail((error as Error).message);
      left.push(name);
    }
  }

  outro(
    left.length
      ? `Still without a value on this machine: ${left.join(", ")}. \`flowline setup secrets\` asks again.`
      : Object.keys(secrets).length
        ? "Every declared secret has a value on this machine."
        : "This project declares no secrets, so there is nothing to store.",
  );

  return left;
}

export async function removeSecret(
  name: string,
  declared = config.secrets[name],
  exec = runCommand,
) {
  const recorded = secretCommand(name);

  const store = credentialStores(service, name, declared?.hosts ?? []).find(
    (candidate) => candidate.forget && candidate.lookup[0] === recorded[0],
  );

  if (store?.forget) {
    const forgotten = await exec(store.forget);

    if (forgotten.ok) ok(`${store.id}: forgot ${name}`);
    else warn(`${store.id} would not forget ${name}: run \`${store.forget.join(" ")}\` yourself`);
  }

  await record(name, undefined);

  if (existsSync(fallbackFile)) await keepInFile(name, undefined);

  ok(`${name}: no value on this machine any more`);
}
