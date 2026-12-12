import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type Run = (
  command: string[],
  input?: string,
) => Promise<{ ok: boolean; stdout: string }>;

export const runCommand: Run = (command, input) =>
  new Promise((done) => {
    const child = execFile(
      command[0],
      command.slice(1),
      { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => done({ ok: !error, stdout }),
    );

    child.stdin?.end(input ?? "");
  });

export type CredentialStore = {
  id: string;
  probe: string[];
  lookup: string[];
  save?: (value: string, run: Run) => Promise<boolean>;
  forget?: string[];
};

function savedOnStdin(command: string[]): CredentialStore["save"] {
  return async (value, run) => (await run(command, value)).ok;
}

function savedInOnePassword(title: string, vault: string): CredentialStore["save"] {
  return async (value, run) => {
    const dir = await mkdtemp(join(tmpdir(), "flowline-op-"));
    const template = join(dir, "item.json");

    const item = {
      title,
      category: "PASSWORD",
      fields: [{ id: "password", type: "CONCEALED", value }],
    };

    try {
      await writeFile(template, JSON.stringify(item), { mode: 0o600 });

      const created = await run(["op", "item", "create", `--vault=${vault}`, `--template=${template}`]);

      return created.ok;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

function savedInKeychain(service: string, name: string): CredentialStore["save"] {
  return async (value, run) => {
    if (value.includes("\n"))
      throw Error("A value with a newline cannot go into the macOS keychain");

    const quoted = value.replace(/[\\"]/g, (char) => `\\${char}`);
    const line = `add-generic-password -U -s ${service} -a ${name} -w "${quoted}"\n`;

    return (await run(["security", "-i"], line)).ok;
  };
}

const powershell = (script: string) => [
  "pwsh",
  "-NoProfile",
  "-NonInteractive",
  "-Command",
  script,
];

export const githubHost = (host: string) =>
  host === "github.com" || host.endsWith(".github.com");

export function credentialStores(
  service: string,
  name: string,
  hosts: string[],
  vault = "Private",
): CredentialStore[] {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(service))
    throw Error(`Invalid credential-store namespace: ${service}`);

  if (!/^[A-Z][A-Z0-9_]*$/.test(name))
    throw Error(
      `A project secret's name is its environment variable's: upper case, digits and underscores (${name})`,
    );

  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(vault))
    throw Error(`Invalid 1Password vault: ${vault}`);

  const key = `${service}-${name}`;
  const path = `${service}/${name}`;

  return [
    {
      id: "1Password",
      probe: ["op", "whoami"],
      lookup: ["op", "read", "--no-newline", `op://${vault}/${key}/password`],
      save: savedInOnePassword(key, vault),
      forget: ["op", "item", "delete", key, `--vault=${vault}`],
    },
    {
      id: "pass",
      probe: ["pass", "ls"],
      lookup: ["pass", "show", path],
      save: savedOnStdin(["pass", "insert", "--multiline", "--force", path]),
      forget: ["pass", "rm", "--force", path],
    },
    ...(hosts.length && hosts.every(githubHost)
      ? [{ id: "GitHub CLI", probe: ["gh", "auth", "token"], lookup: ["gh", "auth", "token"] }]
      : []),
    {
      id: "libsecret",
      probe: ["secret-tool", "search", "--all", "service", service],
      lookup: ["secret-tool", "lookup", "service", service, "account", name],
      save: savedOnStdin(["secret-tool", "store", `--label=${key}`, "service", service, "account", name]),
      forget: ["secret-tool", "clear", "service", service, "account", name],
    },
    {
      id: "macOS keychain",
      probe: ["security", "list-keychains"],
      lookup: ["security", "find-generic-password", "-w", "-s", service, "-a", name],
      save: savedInKeychain(service, name),
      forget: ["security", "delete-generic-password", "-s", service, "-a", name],
    },
    {
      id: "PowerShell SecretManagement",
      probe: powershell("if (-not (Get-SecretVault)) { exit 1 }"),
      // Without -ErrorAction Stop a missing secret is a non-terminating error: pwsh exits 0 and the value reads as empty.
      lookup: powershell(`[Console]::Out.Write((Get-Secret -Name ${key} -AsPlainText -ErrorAction Stop))`),
      save: savedOnStdin(powershell(`Set-Secret -Name ${key} -Secret ([Console]::In.ReadToEnd())`)),
      forget: powershell(`Get-SecretInfo -Name ${key} | Remove-Secret`),
    },
  ];
}

export async function detectStore(stores: CredentialStore[], run: Run = runCommand) {
  for (const store of stores) if ((await run(store.probe)).ok) return store;

  return undefined;
}
