import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { config, installRoot, stateRoot } from "./config.ts";
import { CLAUDE_KIT, sbxVersionProblem } from "./kit.ts";

type Result = { code: number; output: string; stdout?: string };
type Cli = (argv: string[]) => Promise<Result>;

const cli: Cli = (argv) =>
  new Promise((done, fail) => {
    execFile(
      "sbx",
      ["--no-input", ...argv],
      { cwd: stateRoot, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err && typeof err.code !== "number") return fail(err);

        done({ code: Number(err?.code ?? 0), output: stdout + stderr, stdout });
      },
    );
  });

const rows = z.array(
  z.object({
    name: z.string(),
    status: z.string(),
    workspaces: z.array(z.string()).optional(),
  }),
);

const id = (item: string, offline = false) => {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(item))
    throw Error("Invalid sandbox work item");

  return (offline ? "fx-uat-" : "fx-") + item;
};

export function checkItemName(item: string) {
  if (item.length > 53)
    throw Error(`The work item name ${item} has ${item.length} characters, more than the 53 its sandboxes allow (sbx names stop at 63, and the tester's is fx-<item>-tester): use a shorter work item name`);
}

// The CLI and board are separate processes. SQLite releases this short admission lock even if its owner dies.
export async function admit<T>(
  file: string,
  op: () => Promise<T>,
  retryMs = 100,
) {
  await mkdir(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);

  try {
    for (;;)
      try {
        db.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        if ((error as { errcode?: number }).errcode !== 5)
          throw error;

        await sleep(retryMs);
      }

    return await op();
  } finally {
    db.close();
  }
}

const within = (dir: string, path: string) =>
  !relative(dir, path).startsWith("..");

export function readOnlyMounts(install: string, programs: string[], paths: string[]) {
  let root = install;

  for (const program of programs) {
    while (!within(root, program)) root = dirname(root);

    if (within(root, homedir()))
      throw Error(
        `Flowline (${install}) and its Pi (${program}) share no folder below your home; reinstall Flowline with npm or pnpm`,
      );
  }

  const all = [...new Set([root, ...paths])];
  return all.filter((p) => !all.some((o) => o !== p && within(o, p)));
}

export type Access = {
  provider: string;
  kind: "oauth" | "api_key";
  hosts: string[];
  accountId?: string;
  source?: string;
};

export type ProviderAccess =
  | Access
  | { provider: string; kind?: undefined; models?: string[] };

export function signedIn(access: ProviderAccess[]) {
  const missing = access.flatMap((a) => (a.kind ? [] : [a.models?.length ? `${a.provider} (${a.models.join(", ")})` : a.provider]));

  if (missing.length)
    throw Error(
      `The configured models use ${missing.join(", ")}, which Pi has no login for. Run \`flowline pi auth login\` for each, or choose another model with \`flowline model <role> <provider/model>\`, then retry.`,
    );

  const outside = (access as Access[]).filter((a) => a.kind === "api_key" && a.source !== "stored credential");

  if (outside.length)
    throw Error(
      `Pi takes the API key for ${outside.map((a) => `${a.provider} from ${a.source}`).join(", ")}, not from its own login store. sbx runs the command that reads the key in its own service on the host, which may not see your shell's environment variables. Store the key with \`flowline pi auth login\`, then retry.`,
    );

  return access as Access[];
}

export function placeholder(name: string, a: Access) {
  const id = createHash("sha256").update(`${name}/${a.provider}`).digest("hex").slice(0, 40);

  if (a.kind === "api_key") return `flowline-${id}`;

  if (a.provider === "anthropic") return `sk-ant-oat01-${id}`;

  if (a.provider !== "openai-codex") return `flowline-${id}`;

  return [{ alg: "none", typ: "JWT" }, { "https://api.openai.com/auth": { chatgpt_account_id: a.accountId }, jti: id }]
    .map((part) => {
      let json = JSON.stringify(part);

      while (json.length % 3) json += " ";

      return Buffer.from(json).toString("base64");
    })
    .join(".")
    .concat(".");
}

export function secretArgs(name: string, a: Access, flowline: string[]) {
  if (!/^[a-z0-9-]+$/.test(a.provider) || flowline.some((p) => p.includes("'")))
    throw Error(`Invalid provider credential: ${a.provider}`);

  return [
    "secret",
    "set-custom",
    "--sandbox",
    name,
    ...a.hosts.flatMap((h) => ["--host", h]),
    "--placeholder",
    placeholder(name, a),
    "--command",
    [
      ...flowline.map((p) => `'${p}'`),
      a.kind === "api_key" ? "pi auth print-api-key --provider" : "pi auth print-bearer-token --provider",
      a.provider,
      ...(a.kind === "api_key" ? [] : ["--min-expiry 30m"]),
    ].join(" "),
    "--refresh",
    "15m",
  ];
}

const recordedCommands = z.record(
  z.string(),
  z.array(z.string().min(1)).min(1),
);

export function secretCommand(name: string, dir = stateRoot) {
  const settings = `${dir}/secrets.json`;

  const recorded = existsSync(settings)
    ? recordedCommands.parse(JSON.parse(readFileSync(settings, "utf8")))[name]
    : undefined;

  return (
    recorded ?? [
      process.execPath,
      join(installRoot, "scripts/flowline-secret.mjs"),
      `${dir}/secrets.env`,
      name,
    ]
  );
}

export const secretPlaceholder = (sandbox: string, name: string) =>
  `flowline-${createHash("sha256").update(`${sandbox}/${name}`).digest("hex").slice(0, 40)}`;

export function projectSecretArgs(
  sandbox: string,
  name: string,
  secret: { hosts: string[]; header?: string },
  command: string[],
) {
  if (!/^[A-Z][A-Z0-9_]*$/.test(name) || command.some((p) => /['"]/.test(p)))
    throw Error(`Invalid project secret: ${name}`);

  return [
    "secret",
    "set-custom",
    "--sandbox",
    sandbox,
    ...secret.hosts.flatMap((h) => ["--host", h]),
    "--env",
    name,
    "--placeholder",
    secretPlaceholder(sandbox, name),
    ...(secret.header ? ["--header", secret.header] : []),
    "--command",
    command.map((p) => `'${p}'`).join(" "),
    "--refresh",
    "15m",
  ];
}

const succeeds = (command: string[]) =>
  new Promise<boolean>((done) =>
    execFile(command[0], command.slice(1), { timeout: 30_000 }, (err) =>
      done(!err),
    ),
  );

export function secretStatus(
  names: string[] = Object.keys(config.secrets),
  run = succeeds,
  dir = stateRoot,
) {
  return Promise.all(
    names.map(async (name) => {
      const command = secretCommand(name, dir);

      return { name, command, resolved: await run(command) };
    }),
  );
}

export class MissingSecrets extends Error {
  names: string[];

  constructor(names: string[]) {
    super(
      `.factory/config.json declares the project secret${names.length > 1 ? "s" : ""} ${names.join(", ")}, which this machine has no value for. Run ${names.map((n) => `\`flowline secret set ${n}\``).join(", ")}, then retry.`,
    );
    this.names = names;
  }
}

export type SandboxSecret = {
  hosts: string[];
  placeholder: string;
  args: string[];
};

export async function projectSecrets(
  sandbox: string,
  kind: "item" | "gates" | "tester",
  secrets = config.secrets,
  status: (names: string[]) => ReturnType<typeof secretStatus> = secretStatus,
): Promise<SandboxSecret[]> {
  const declared = Object.entries(secrets).filter(([, s]) =>
    s.sandboxes.includes(kind),
  );

  const resolved = await status(declared.map(([name]) => name));
  const missing = resolved.filter((s) => !s.resolved).map((s) => s.name);

  if (missing.length) throw new MissingSecrets(missing);

  return declared.map(([name, secret], i) => ({
    hosts: secret.hosts,
    placeholder: secretPlaceholder(sandbox, name),
    args: projectSecretArgs(sandbox, name, secret, resolved[i].command),
  }));
}

export const piAuth = (name: string, access: Access[]) =>
  Object.fromEntries(
    access.map((a) => [
      a.provider,
      a.kind === "api_key"
        ? { type: "api_key", key: placeholder(name, a) }
        : {
            type: "oauth",
            access: placeholder(name, a),
            refresh: "none",
            expires: Date.UTC(2100, 0),
            ...(a.accountId ? { accountId: a.accountId } : {}),
          },
    ]),
  );

export function staleSandbox(box: { name: string; workspaces?: string[] }, live: Set<string>, worktrees: string, cache: string) {
  const m = /^fx-(uat-)?(?!template-)(.+)$/.exec(box.name);
  const mount = box.workspaces?.[0];

  if (!m) return;

  if (m[1]) return !live.has(m[2]) && mount?.startsWith(`${cache}/run-`) && mount.endsWith("/scratch") ? { item: m[2], offline: true } : undefined;

  const checkout = /^(.+)-(tester|review)$/.exec(m[2]);

  if (checkout && mount?.startsWith(`${worktrees}${checkout[2]}-`)) return live.has(checkout[1]) ? undefined : { item: m[2], offline: false };

  const item = m[2].endsWith("-gates") && mount === `${worktrees}${m[2].slice(0, -6)}` ? m[2].slice(0, -6) : m[2];

  return !live.has(item) && mount === `${worktrees}${item}` ? { item: m[2], offline: false } : undefined;
}

export function sandboxClient(
  call: Cli = cli,
  settings = config.sandbox,
  lock = `${stateRoot}/sandbox-admission.sqlite`,
) {
  const must = async (args: string[]) => {
    const r = await call(args);

    if (r.code)
      throw Error(`sbx ${args[0]} (${r.code}): ${r.output.slice(-3000)}`);

    return r.stdout ?? r.output;
  };

  const list = async () =>
    rows.parse(JSON.parse(await must(["list", "--json"])));

  const capacity = (all: Awaited<ReturnType<typeof list>>) => {
    if (
      all.filter((s) => s.status !== "stopped").length >= settings.maxConcurrent
    )
      throw Error("Sandbox capacity reached; stop an idle sandbox and retry");
  };

  const policyRules = async (sandboxName?: string) =>
    z
      .object({
        rules: z.array(
          z.object({
            id: z.string(),
            scope: z.string(),
            resource_type: z.string(),
            decision: z.string(),
            resources: z.union([z.string(), z.array(z.string())]).optional(),
            resource: z.string().optional(),
          }),
        ),
      })
      .parse(JSON.parse(await must(["policy", "ls", ...(sandboxName ? [sandboxName] : []), "--json"])))
      .rules;

  let version: Promise<string> | undefined;

  const refuseOldSbx = async () => {
    version ??= call(["--version"]).then((r) => r.output);

    const problem = sbxVersionProblem(await version);

    if (problem?.refuse) throw Error(problem.message);
  };

  const templates = async () =>
    z
      .array(z.object({ id: z.string(), repository: z.string(), tag: z.string() }))
      .parse(JSON.parse(await must(["template", "ls", "--json"])))
      .map((t) => ({ ...t, name: `${t.repository.split("/").pop()}:${t.tag}` }));

  return {
    list,
    templates,
    secret: must,
    async placeholders(item: string) {
      return z
        .object({ custom_secrets: z.array(z.object({ placeholder: z.string() })) })
        .parse(JSON.parse(await must(["secret", "ls", "--sandbox", id(item), "--json"])))
        .custom_secrets.map((s) => s.placeholder);
    },
    async pruneTemplates(keep: string) {
      const all = await templates();
      const kept = all.find((t) => t.name === keep)?.id;
      const repository = keep.split(":")[0];

      for (const t of all)
        if (
          t.id !== kept &&
          all.some((o) => o.id === t.id && o.name.startsWith(`${repository}:`))
        )
          await must(["template", "rm", "--force", `${t.repository}:${t.tag}`]);
    },
    async create(
      item: string,
      worktree: string,
      kit: string,
      offline = false,
      readOnly: string[] = [],
      writable: string[] = [],
      template?: string,
      hosts: string[] = [],
      mixins: string[] = [],
      kitHosts?: string[],
    ) {
      const name = id(item, offline);

      await refuseOldSbx();

      if (name.length > 63) throw Error(`Sandbox name ${name} is longer than sbx's 63 characters: use a shorter work item name`);

      for (const path of [worktree, ...readOnly, ...writable]) {
        if (
          (await realpath(path)) !== path ||
          path.includes(":") ||
          path === resolve("/")
        )
          throw Error("Invalid sandbox mount");
      }

      await admit(lock, async () => {
        const all = await list();

        if (all.some((s) => s.name === name))
          throw Error(`Sandbox already exists: ${name}`);

        capacity(all);

        const rules = await policyRules();

        if (
          !rules.some(
            (r) => r.id === "default-deny-all" && r.decision === "deny",
          ) ||
          rules.some(
            (r) =>
              r.scope === "global" &&
              /^(network|http)/.test(r.resource_type) &&
              r.decision !== "deny",
          )
        )
          throw Error("Worker needs an exclusive deny-all network policy");

        await must([
          "create",
          "--name",
          name,
          "--cpus",
          String(settings.cpus),
          "--memory",
          settings.memory,
          "--skills",
          "off",
          "--static-mcp",
          "none",
          ...(offline ? ["--deny-network", "**"] : []),
          ...(template ? ["--pull", "never", "-t", template] : []),
          ...mixins.flatMap((m) => ["--kit", m]),
          kit,
          worktree,
          ...writable,
          ...readOnly.map((p) => `${p}:ro`),
        ]).catch((err) => {
          if (!mixins.length) throw err;

          throw Error(`Creating ${name} from ${kit} with Flowline's mixin ${mixins.join(", ")} failed: ${err.message}`);
        });

        try {
          const allow = [...new Set([...settings.allowlist, ...hosts])];

          if (!offline && allow.length)
            await must([
              "policy",
              "allow",
              "network",
              "--sandbox",
              name,
              allow.join(","),
            ]);

          if (kitHosts) {
            const known = [...allow, ...kitHosts];

            const opened = (await policyRules(name))
              .filter(
                (r) =>
                  r.decision === "allow" &&
                  r.scope === `sandbox:${name}` &&
                  /^(network|http)/.test(r.resource_type),
              )
              .flatMap((r) => [r.resources ?? r.resource ?? []].flat().flatMap((h) => h.split(",")))
              .map((h) => h.trim().replace(/:\d+$/, ""))
              .filter(Boolean);

            if (!offline && allow.length && !allow.some((h) => opened.includes(h)))
              throw Error(`Flowline cannot read sbx's policy rules: the hosts it just allowed in ${name} are not among the rules sbx lists for it. Update Flowline.`);

            const extra = [...new Set(opened.filter((h) => !known.includes(h)))];

            if (extra.length)
              throw Error(
                `The kit ${kit} opens ${extra.join(", ")} in ${name}, which Flowline was not told about. If you trust them, add them to \`sandbox.allowlist\` in \`.factory/config.json\` and retry.${kit === CLAUDE_KIT ? " Flowline's pin of the claude kit lists the hosts it expects; if the kit changed, update Flowline." : ""}`,
              );
          }
        } catch (err) {
          await must(["rm", "--force", name]);
          throw err;
        }
      });
    },
    async exec(
      item: string,
      argv: string[],
      options: {
        env?: Record<string, string>;
        timeoutMinutes: number;
        offline?: boolean;
        workdir?: string;
      },
    ) {
      const name = id(item, options.offline);

      if (
        !argv[0] ||
        !Number.isSafeInteger(options.timeoutMinutes) ||
        options.timeoutMinutes < 1
      )
        throw Error("Invalid sandbox command");

      const env = Object.entries(options.env ?? {}).flatMap(([k, v]) => {
        if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(k))
          throw Error("Invalid environment name");

        return ["--env", `${k}=${v}`];
      });

      // exec implicitly starts a stopped VM. Reserve that start before releasing the admission lock.
      await admit(lock, async () => {
        const all = await list(),
          row = all.find((s) => s.name === name);

        if (!row) throw Error(`Missing sandbox ${name}`);

        if (row.status !== "running") {
          capacity(all.filter((s) => s.name !== name));
          await must(["exec", name, "true"]);
        }
      });
      return call([
        "exec",
        ...env,
        ...(options.workdir ? ["--workdir", options.workdir] : []),
        name,
        "timeout",
        "-k",
        "30s",
        "--",
        `${options.timeoutMinutes}m`,
        ...argv,
      ]);
    },
    /** Hostnames the proxy refused for this item's sandbox; best effort, since it only explains a failure. */
    async blocked(item: string) {
      try {
        const log = z
          .object({ blocked: z.array(z.object({ host: z.string() })) })
          .parse(JSON.parse(await must(["policy", "log", id(item), "--json"])));

        return [
          ...new Set(log.blocked.map((b) => b.host.replace(/:\d+$/, ""))),
        ];
      } catch {
        return [];
      }
    },
    async saveTemplate(item: string, name: string) {
      await must(["stop", id(item)]);
      await must(["template", "save", id(item), name]);
    },
    stop: (item: string, offline = false) =>
      admit(lock, () => must(["stop", id(item, offline)])),
    publish: (item: string, port: number) =>
      must(["port", "publish", id(item), `127.0.0.1:${port}:${port}`]),
    unpublish: (item: string, port: number) =>
      must(["port", "unpublish", id(item), `127.0.0.1:${port}:${port}`]),
    remove: (item: string, offline = false) =>
      admit(lock, async () => {
        const name = id(item, offline);

        if ((await list()).some((s) => s.name === name))
          await must(["rm", "--force", name]);
      }),
  };
}

export const sandbox = sandboxClient();
