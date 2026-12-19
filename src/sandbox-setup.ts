// `flowline setup sandbox|acceptance|docs` and `flowline assets`. An agent reads the repository (CI, version files,
// lockfiles, Dockerfiles) and proposes scripts and settings; Flowline tries them in real sandboxes on the base branch,
// gives the agent what failed, and writes into .factory/ only when you say so. Docs are only checked, never run.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import {
  Config,
  config,
  HOSTNAME,
  installRoot,
  projectRoot,
  stateRoot,
} from "./config.ts";
import { SHELL_KIT } from "./kit.ts";
import { harness, piHarness } from "./harness.ts";
import { MissingSecrets, sandboxClient } from "./sandbox.ts";
import {
  offlineAcceptance,
  projectTemplate,
  withSetupCheckout,
} from "./ops.ts";
import {
  CONTEXT_PATH,
  parsePrimitives,
  parseTerms,
  PRIMITIVES_PATH,
} from "./rules.ts";
import {
  fail,
  info,
  interactive,
  intro,
  note,
  ok,
  outro,
  progress,
  warn,
  working,
  writeOrView,
  yesNo,
} from "./ui.ts";

// ponytail: fixed number of rounds; make it a flag if real projects need more.
const ATTEMPTS = 3;
// Blocked hosts Flowline adds to a proposal itself per setup command, before they count as a failed try.
const AUTO_HOSTS = 3;
const BLOCKED = "The sandbox blocked these hosts: ";
const SCRIPT = ".factory/sandbox-setup.sh";
const PROPOSAL = ".factory/sandbox-proposal.json";
const STAGE = ".factory/acceptance/stage.sh";
const ADAPTER = ".factory/acceptance/run.sh";
const ACCEPTANCE_PROPOSAL = ".factory/acceptance-proposal.json";
const DEFAULT_ASSETS = ".factory/assets";

const PASSED = {
  sandbox: "setup, check and gates passed",
  acceptance: "staged, and the adapter passed the base branch offline",
};

type Profile = Record<string, any>;
type Sandbox = Pick<
  ReturnType<typeof sandboxClient>,
  "create" | "exec" | "remove" | "blocked"
>;
type Merged = { profile: Profile; notes: string } | { error: string };
type Tools = {
  untracked(): Promise<string[]>;
  archive(file: string): Promise<string>;
};

const invalid = (file: string, profile: Profile): Merged | undefined => {
  const parsed = Config.safeParse(profile);
  return parsed.success
    ? undefined
    : {
        error: `${file} is invalid:\n${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n")}`,
      };
};

const parse = (text: string) => {
  try {
    return JSON.parse(text) as Profile;
  } catch {
    return undefined;
  }
};

/** The project's config with the proposal's commands, env and allowlist in it, or what is wrong with the proposal. */
export function merge(profile: Profile, text: string): Merged {
  const p = parse(text);

  if (!p) return { error: `${PROPOSAL} is missing or not JSON` };

  const merged = {
    ...profile,
    sandbox: { ...profile.sandbox, allowlist: p.allowlist },
    commands: {
      ...profile.commands,
      setup: p.setup,
      check: p.check,
      gates: p.gates,
      env: p.env,
    },
  };

  return (
    invalid(PROPOSAL, merged) ?? {
      profile: merged,
      notes: typeof p.notes === "string" ? p.notes : "",
    }
  );
}

/** As `merge`, for acceptance: the staging hosts join the allowlist, and acceptance gets an assets directory. */
export function mergeAcceptance(profile: Profile, text: string): Merged {
  const p = parse(text);

  if (!p) return { error: `${ACCEPTANCE_PROPOSAL} is missing or not JSON` };

  if (!Array.isArray(p.allowlist))
    return {
      error: `${ACCEPTANCE_PROPOSAL}: allowlist must be a list of hostnames`,
    };

  const merged = {
    ...profile,
    sandbox: {
      ...profile.sandbox,
      allowlist: [
        ...new Set([...(profile.sandbox?.allowlist ?? []), ...p.allowlist]),
      ],
    },
    acceptance: {
      ...profile.acceptance,
      assets: profile.acceptance?.assets ?? DEFAULT_ASSETS,
    },
  };

  return (
    invalid(ACCEPTANCE_PROPOSAL, merged) ?? {
      profile: merged,
      notes: typeof p.notes === "string" ? p.notes : "",
    }
  );
}

/** Runs each command in turn; returns what failed (with the hosts the sandbox blocked), or "" when all passed. */
async function runAll(
  client: Sandbox,
  item: string,
  commands: string[][],
  env: Record<string, string>,
) {
  for (const argv of commands) {
    progress(`$ ${argv.join(" ")}`);
    const r = await client.exec(item, argv, { env, timeoutMinutes: 40 });

    if (r.code) {
      const hosts = await client.blocked(item);
      return (
        `\`${argv.join(" ")}\` failed (exit ${r.code}):\n${r.output.slice(-6000)}` +
        (hosts.length ? `\n\n${BLOCKED}${hosts.join(", ")}` : "")
      );
    }
  }

  return "";
}

const strays = (left: string[], own: string[]) => {
  const files = left.filter((f) => !own.includes(f));
  return files.length
    ? `Everything passed, but setup left files in the repository (keep caches outside it): ${files.slice(0, 20).join(", ")}`
    : "";
};

const createFor = (client: Sandbox, item: string, dir: string, profile: Profile, writable: string[] = []) => {
  const { kit, mixins, kitHosts } = harness().setup;

  return client.create(item, dir, harness() === piHarness ? Config.parse(profile).sandbox.kit : kit, false, [], writable, undefined, [], mixins, kitHosts);
};

/** Runs setup, check and gates in a fresh sandbox of `dir`; returns what failed, or "" when everything passed. */
export async function tryProposal(
  dir: string,
  profile: Profile,
  untracked: () => Promise<string[]>,
  client: Sandbox = sandboxClient(undefined, Config.parse(profile).sandbox),
) {
  const item = basename(dir);
  const { setup, check, gates, env } = Config.parse(profile).commands;
  await client.remove(item);
  await createFor(client, item, dir, profile);

  try {
    return (
      (await runAll(client, item, [...setup, ...check, ...gates], env)) ||
      strays(await untracked(), [SCRIPT, PROPOSAL])
    );
  } finally {
    await client.remove(item);
  }
}

/** Runs the checkout's stage.sh in a networked sandbox, with `assets` mounted writable as $ASSETS. */
export async function stage(
  dir: string,
  assets: string,
  profile: Profile,
  client: Sandbox = sandboxClient(undefined, Config.parse(profile).sandbox),
) {
  const item = basename(dir);
  await client.remove(item);
  await createFor(client, item, dir, profile, [assets]);

  try {
    return await runAll(client, item, [["bash", STAGE]], {
      ...Config.parse(profile).commands.env,
      ASSETS: assets,
    });
  } finally {
    await client.remove(item);
  }
}

/** Stages into `assets`, then runs the adapter offline against the checkout's commit, which must pass. */
async function tryAcceptance(
  dir: string,
  profile: Profile,
  assets: string,
  tools: Tools,
  client?: Sandbox,
) {
  working("Staging the offline toolchain in a sandbox with network…");
  const staged = await stage(dir, assets, profile, client);

  if (staged) return staged;

  const left = strays(await tools.untracked(), [
    STAGE,
    ADAPTER,
    ACCEPTANCE_PROPOSAL,
  ]);

  if (left) return left.replace("setup", "stage.sh");

  working("Running the adapter offline against the base branch…");
  const run = await mkdtemp(join(stateRoot, "cache", "setup-acceptance-"));

  try {
    const [inputs, source, scratch, checks] = ["inputs", "source", "scratch", "checks"].map((d) =>
      join(run, d),
    );

    await Promise.all([inputs, source, scratch, checks].map((d) => mkdir(d)));

    for (const path of Config.parse(profile).acceptance.inputs)
      await cp(join(dir, path), join(inputs, path), { recursive: true });

    const commit = await tools.archive(join(source, "project.tar"));

    const verdict = await offlineAcceptance(basename(dir), {
      inputs,
      source,
      scratch,
      checks,
      commit,
      ref: `origin/${profile.base}`,
      assets,
    });

    return verdict.pass
      ? ""
      : `${ADAPTER} failed the base branch, which should pass: ${verdict.detail}`;
  } catch (error) {
    return (error as Error).message;
  } finally {
    await rm(run, { recursive: true, force: true });
  }
}

/**
 * The lines of a command's output that say what went wrong: the last few, or the last few that look like errors,
 * without the `Node.js v24.14.0` Node prints after a crash's stack trace.
 */
export function excerpt(output: string, n = 4) {
  const lines = output
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    // Chromium's own log lines ("[30:30:1204/102220.084491:ERROR:dbus/…]") are noise, not the failure.
    .filter((l) => !/^\[\d+:\d+:\d+\/[\d.]+:[A-Z]+:/.test(l));

  if (/^Node\.js v\d/.test(lines.at(-1) ?? "")) lines.pop();

  const errors = lines.filter((l) =>
    /error|Error|failed|denied|not found|ERR_/.test(l),
  );

  return (errors.length ? errors : lines).slice(-n).map((l) => l.slice(0, 200));
}

/** A failure's first line (usually the command), then the excerpt of the rest and any blocked hosts. */
const summary = (failure: string) => {
  const [first, ...rest] = failure.trim().split("\n");
  const blocked = rest.filter((l) => l.startsWith(BLOCKED));

  return [
    first,
    ...[
      ...excerpt(rest.filter((l) => !l.startsWith(BLOCKED)).join("\n")),
      ...blocked,
    ].map((l) => `  … ${l}`),
  ].join("\n");
};

/** The hosts a failed try was blocked from that may join the allowlist: bare hostnames, not on it already. */
export function blockedHosts(failure: string, profile: Profile) {
  const line = failure.split("\n").find((l) => l.startsWith(BLOCKED));
  const allowed: string[] = profile.sandbox?.allowlist ?? [];

  return (line?.slice(BLOCKED.length).split(", ") ?? []).filter(
    (h) => HOSTNAME.test(h) && !allowed.includes(h),
  );
}

/** Adds `hosts` to the allowlist of the proposal file. */
async function allow(file: string, hosts: string[]) {
  const p = JSON.parse(await readFile(file, "utf8"));
  p.allowlist = [...(Array.isArray(p.allowlist) ? p.allowlist : []), ...hosts];
  await writeFile(file, `${JSON.stringify(p, null, 2)}\n`);
}

/** Rows of label and value, the values lined up. */
const table = (rows: Array<[string, string]>) => {
  const width = Math.max(0, ...rows.map(([label]) => label.length));
  return rows.map(([label, value]) => `${label.padEnd(width)}  ${value}`);
};

/** A sandbox or acceptance proposal at a glance: its commands, PATH, hosts and files, not the scripts' text. */
export function changesSummary(
  changes: Profile,
  files: string[],
  notes: string,
) {
  const commands = ["setup", "check", "gates"].flatMap((k) =>
    (changes.commands?.[k] as string[][] | undefined)?.length
      ? (changes.commands[k] as string[][]).map((argv, i): [string, string] => [
          i ? "" : k,
          argv.join(" "),
        ])
      : [],
  );

  return [
    ...table([
      ...commands,
      ...(changes.commands?.env?.PATH
        ? [["PATH", changes.commands.env.PATH] as [string, string]]
        : []),
      ...(changes.sandbox?.kit
        ? [["kit", changes.sandbox.kit] as [string, string]]
        : []),
      ["allowlist", changes.sandbox?.allowlist?.join(", ") || "none"],
      ...(changes.acceptance?.assets
        ? [["assets", changes.acceptance.assets] as [string, string]]
        : []),
      ["writes", [...files, ".factory/config.json"].join(", ")],
    ]),
    ...(notes ? ["", notes] : []),
  ].join("\n");
}

/** A docs proposal at a glance: each catalog entry's name, id, group and code, each glossary term with its id, and the files. */
export function docsSummary(
  primitives: string,
  context: string,
  files: string[] = [],
) {
  const catalog = parsePrimitives(primitives);
  const entries = "error" in catalog ? [] : catalog.primitives;

  const group = (id: string) =>
    ("groups" in catalog && catalog.groups.find((g) => g.id === id)?.name) || id;

  const parsed = parseTerms(context);
  const terms = Array.isArray(parsed) ? parsed : [];

  return [
    `${PRIMITIVES_PATH}: ${entries.length} entr${entries.length === 1 ? "y" : "ies"}`,
    ...table(
      entries.map((e) => [`${e.name} (${e.id})`, `${group(e.group)} → ${e.code.join(", ")}`]),
    ).map(
      (l) => `  ${l}`,
    ),
    `${CONTEXT_PATH}: ${terms.length} term${terms.length === 1 ? "" : "s"}`,
    ...terms.map((t) => `  ${t.term} (${t.id})`),
    ...(files.length ? [`writes ${files.join(", ")}`] : []),
  ].join("\n");
}

type Kind = {
  name: string;
  files: string[];
  proposal: string;
  context: string;
  merge(profile: Profile, text: string): Merged;
  attempt(dir: string, profile: Profile, tools: Tools): Promise<string>;
  /** The config.json changes to show. None: the proposal file is itself written, and config.json is left alone. */
  changes?(profile: Profile): Profile;
  /** The proposal at a glance, when not `changesSummary`. */
  summary?(written: Record<string, string>): string;
  passed: string;
  /** What the spinner says while the proposal is tried. */
  trying?: string;
  /** Fits the step to the checkout before the agent starts. */
  prepare?(dir: string): Promise<Partial<Kind>>;
  /** The sandbox kit to try and write in place of the project's. */
  kit?: string;
};

type Deps = {
  checkout: typeof withSetupCheckout;
  /** Write (true) or not, given the question and the full proposal to view. */
  confirm: typeof writeOrView;
  /** The sandboxes tries run in (sandbox setup only). */
  client?: Sandbox;
  /** A yes/no question, default no (docs setup's Flowline section). */
  ask?: (message: string) => Promise<boolean>;
};

async function propose(
  kind: Kind,
  /** Runs once the proposal is written; returns any further files it wrote, to commit with it. */
  after?: (profile: Profile) => Promise<string[] | void>,
  cleanup?: () => Promise<void>,
  { checkout, confirm }: Deps = {
    checkout: withSetupCheckout,
    confirm: writeOrView,
  },
) {
  intro(`flowline setup ${kind.name.replace("-setup", "")}`);
  const configFile = join(projectRoot, ".factory/config.json");
  const committed: Profile = JSON.parse(await readFile(configFile, "utf8"));

  const profile: Profile = kind.kit
    ? { ...committed, sandbox: { ...committed.sandbox, kit: kind.kit } }
    : committed;

  const skill = await readFile(
    join(installRoot, "skills/setup", kind.name, "SKILL.md"),
    "utf8",
  );

  const saved = join(stateRoot, kind.name);

  const { failure, proposal, written, files } = await checkout(
    async (dir, { ask, untracked, archive }) => {
      const step = { ...kind, ...(await kind.prepare?.(dir)) };

      let failure = "",
        added = 0,
        proposal: { profile: Profile; notes: string } | undefined;

      for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        working(
          attempt === 1
            ? "Reading the repository and writing a proposal…"
            : `Try ${attempt} of ${ATTEMPTS}: fixing…`,
        );
        await ask(
          `${skill}\n\nThe repository is the current directory, a checkout of origin/${profile.base}. ${harness() === piHarness ? `The sandbox kit is \`${profile.sandbox?.kit}\`.` : "Your sandbox is Docker's claude image (Debian, no `xz`, Node present), not the project's `sandbox.kit`, which is not used."} ${step.context}\n\n` +
            (failure
              ? `Your last proposal failed:\n\n${failure}\n\nRead ${step.files.join(", ")}, fix them and write them again.`
              : `Write ${step.files.join(", ")}.`),
          step.files,
        );

        // A try that failed only on blocked hosts runs again with them allowed, up to AUTO_HOSTS times in all.
        let hosts: string[] = [];

        do {
          if (hosts.length) {
            added++;
            warn(
              `Added blocked hosts to the allowlist: ${hosts.join(", ")}; trying again`,
            );
            await allow(join(dir, kind.proposal), hosts);
          }

          const merged = kind.merge(
            profile,
            await readFile(join(dir, kind.proposal), "utf8").catch(() => ""),
          );

          if ("error" in merged) {
            failure = merged.error;
            fail(summary(failure));
            break;
          }

          proposal = merged;

          if (kind.trying) working(kind.trying);

          failure = await step.attempt(dir, merged.profile, {
            untracked,
            archive,
          });
          (failure ? fail : ok)(failure ? summary(failure) : kind.passed);
          hosts =
            added < AUTO_HOSTS ? blockedHosts(failure, merged.profile) : [];
        } while (hosts.length);

        if (!failure) break;
      }

      // Kept after the checkout is removed, so a failed proposal can still be read and finished by hand.
      const written: Record<string, string> = {};

      for (const file of step.files) {
        written[file] = await readFile(join(dir, file), "utf8").catch(() => "");
        await mkdir(dirname(join(saved, file)), { recursive: true });
        await writeFile(join(saved, file), written[file]);
      }

      return { failure, proposal, written, files: step.files };
    },
    kind.files,
  );

  if (failure || !proposal) {
    await cleanup?.();
    fail(
      `No working proposal after ${ATTEMPTS} tries. Last failure:\n${failure}`,
    );
    outro(`The last files are in ${saved}/.`);
    process.exitCode = 1;
    return;
  }

  const scripts = kind.changes
    ? files.filter((f) => f !== kind.proposal)
    : files;

  const changes = kind.changes?.(proposal.profile);

  const full =
    scripts.map((file) => `--- ${file}\n${written[file]}`).join("\n") +
    (changes
      ? `\n--- .factory/config.json changes\n${JSON.stringify(changes, null, 2)}${proposal.notes ? `\n\nNotes: ${proposal.notes}` : ""}\n`
      : "");

  note(
    kind.summary?.(written) ??
      changesSummary(changes ?? {}, scripts, proposal.notes),
    "Proposal",
  );
  info(`The full proposal is in ${saved}/.`);

  const yes = await confirm(
    `Write ${scripts.join(" and ")}${kind.changes ? " and update .factory/config.json" : ""}?`,
    full,
  );

  if (!yes) {
    await cleanup?.();
    return outro(
      interactive()
        ? `Not written. The proposal is in ${saved}/.`
        : `Not written: run this in a terminal (or with --yes) to write it, or copy it from ${saved}/.`,
    );
  }

  for (const file of scripts) {
    await mkdir(dirname(join(projectRoot, file)), { recursive: true });
    await writeFile(join(projectRoot, file), written[file]!);
  }

  if (kind.changes)
    await writeFile(
      configFile,
      `${JSON.stringify(proposal.profile, null, 2)}\n`,
    );

  const more = (await after?.(proposal.profile)) || [];
  outro(
    `Written. Commit ${[...scripts, ...more].join(", ")}${kind.changes ? " and .factory/config.json" : ""} to ${profile.base} and push; runs read them from origin/${profile.base}.`,
  );
}

export async function setupSandbox(deps?: Deps, kit?: string) {
  await propose(
    {
      name: "sandbox-setup",
      kit,
      files: [SCRIPT, PROPOSAL],
      proposal: PROPOSAL,
      context: "",
      merge,
      attempt: (dir, profile, { untracked }) =>
        tryProposal(dir, profile, untracked, deps?.client),
      trying: "Trying setup, check and gates in a sandbox on the base branch…",
      changes: ({ sandbox, commands }) => ({
        sandbox: { ...(kit && { kit: sandbox.kit }), allowlist: sandbox.allowlist },
        commands: {
          setup: commands.setup,
          check: commands.check,
          gates: commands.gates,
          env: commands.env,
        },
      }),
      passed: PASSED.sandbox,
    },
    undefined,
    undefined,
    deps,
  );

  if (deps || process.exitCode) return;

  try {
    execFileSync("git", ["diff", "--quiet", `origin/${config.base}`, "--", ".factory/config.json", SCRIPT], { cwd: projectRoot });
  } catch {
    return info("The first item builds the sandbox template once this setup is pushed.");
  }

  await reportTemplate();
}

export async function reportTemplate(build = projectTemplate) {
  try {
    info(`Sandbox template: ${await build()}`);
  } catch (error) {
    info(
      error instanceof MissingSecrets
        ? `No sandbox template yet: this machine has no value for ${error.names.join(", ")}. Run \`flowline setup secrets\`, then \`flowline setup sandbox\` again.`
        : `No sandbox template yet: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** The proposed catalog must parse; nothing runs. */
export function mergeDocs(profile: Profile, text: string): Merged {
  if (!text.trim()) return { error: `${PRIMITIVES_PATH} is missing` };

  const catalog = parsePrimitives(text);
  return "error" in catalog
    ? { error: `${PRIMITIVES_PATH} is invalid:\n${catalog.error}` }
    : { profile, notes: "" };
}

/** Where agents look for a project's instructions, in that order. */
const INSTRUCTIONS = [
  "AGENTS.md",
  "CLAUDE.md",
  ".github/copilot-instructions.md",
];

/**
 * The project's agent instructions file in `dir` (a symlink counts), after copying in a gitignored AGENTS.md from
 * the project checkout as each task worktree gets one; undefined when it has none.
 */
export async function instructionsFile(dir: string) {
  const found = (f: string) =>
    lstat(join(dir, f)).then(
      () => true,
      () => false,
    );

  if (!(await found("AGENTS.md")))
    await cp(join(projectRoot, "AGENTS.md"), join(dir, "AGENTS.md")).catch(
      () => {},
    );

  for (const file of INSTRUCTIONS) if (await found(file)) return file;
}

const START = "<!-- flowline:start -->";
const END = "<!-- flowline:end -->";

/** Flowline's own section of the project's agent instructions; setup docs adds it, never the docs agent. */
export const FLOWLINE_SECTION = `${START}
## Flowline

Work in this repository is defined as Flowline work items and run by Flowline: sandbox, checks, review and acceptance. Approvals are the developer's, on the board.

When the developer asks to build, fix or plan something, draft it as a work item. With the \`flowline\` MCP tools connected: \`read_docs\` and \`read_template\` first, then \`check_item\`, and \`create_item\` only when the developer says so; \`read_item\` reads a running item, and \`update_item\` or \`revise_plan\` corrects one; never approve. Without them, write the item to a file and run \`flowline check <file>\`.

Reuse what \`.factory/docs/primitives.yaml\` lists, follow the ADRs in \`.factory/docs/adrs/\`, and never edit \`.factory/\`.
${END}`;

/**
 * `text` with Flowline's section appended after a blank line, or put in place of the text between its markers
 * (nothing outside them changes); an error when only one marker is there, since that is not ours to guess.
 */
export function withSection(text: string): string | { error: string } {
  const start = text.indexOf(START);
  const end = text.indexOf(END);

  if (start < 0 && end < 0)
    return text
      ? `${text}${text.endsWith("\n") ? "" : "\n"}\n${FLOWLINE_SECTION}\n`
      : `${FLOWLINE_SECTION}\n`;

  if (start < 0 || end < start)
    return { error: `its Flowline markers are damaged (${START} … ${END})` };

  return text.slice(0, start) + FLOWLINE_SECTION + text.slice(end + END.length);
}

/**
 * Asks to add Flowline's section to the project's own instructions file (default no) and adds it on a yes; a
 * symlink is written through to its target. Returns the file when it was changed.
 */
export async function addSection(
  file: string,
  ask: (message: string) => Promise<boolean> = (m) => yesNo(m, false),
) {
  const path = join(projectRoot, file);
  const text = await readFile(path, "utf8").catch(() => undefined);

  if (text === undefined)
    return void warn(
      `${file} is not in this checkout: Flowline section not added`,
    );

  const next = withSection(text);

  if (typeof next !== "string")
    return void warn(
      `${file}: ${next.error}; Flowline section not added. Fix or remove them and run this again.`,
    );

  if (next === text) return void ok(`${file} already has the Flowline section`);

  note(FLOWLINE_SECTION, "Flowline section");

  if (!(await ask(`Add this Flowline section to the end of ${file}?`)))
    return void info(`${file} not changed.`);

  // writeFile follows a symlink (CLAUDE.md → AGENTS.md), so the target changes, once.
  await writeFile(path, next);
  ok(`Added the Flowline section to ${file}`);
  return [file];
}

/**
 * `flowline setup docs`: an agent proposes the primitives catalog and the glossary (context.yaml), building on the project's agent
 * instructions, or proposes a general AGENTS.md when it has none; written only if you agree. Flowline adds its own
 * marked section to the instructions: to the proposed AGENTS.md, or to the project's own file on a separate yes.
 */
export function setupDocs(deps?: Deps) {
  const docs = [PRIMITIVES_PATH, CONTEXT_PATH];
  let own: string | undefined;

  return propose(
    {
      name: "docs-setup",
      files: docs,
      proposal: PRIMITIVES_PATH,
      context: "",
      merge: mergeDocs,
      attempt: async () => "",
      async prepare(dir) {
        own = await instructionsFile(dir);

        if (own)
          info(
            `Using the project's ${own} (Flowline asks before adding its section)`,
          );

        const files = own ? docs : [...docs, "AGENTS.md"];

        return {
          files,
          context: own
            ? `The project's agent instructions are in ${own}: build on them, do not repeat them, and do not change ${own}.`
            : "The project has no agent instructions file: also write a general root AGENTS.md (section 4 of the skill).",
          // The agent may write only `files`; anything else it left (an AGENTS.md beside the project's own) is refused.
          attempt: async (_dir, _profile, { untracked }) => {
            const left = (await untracked()).filter(
              (f) => !files.includes(f) && f !== own,
            );

            if (left.length)
              return `Docs setup writes only ${files.join(", ")}; it also left: ${left.join(", ")}`;

            const terms = parseTerms(
              await readFile(join(dir, CONTEXT_PATH), "utf8").catch(() => ""),
            );

            if (!Array.isArray(terms))
              return `${CONTEXT_PATH} is invalid:\n${terms.error}`;

            if (own) return "";

            const agents = join(dir, "AGENTS.md");
            const text = await readFile(agents, "utf8").catch(() => "");

            if (!text.trim()) return "AGENTS.md is missing";

            // Flowline's section goes into the proposed AGENTS.md, so the proposal you approve shows it.
            const next = withSection(text);

            if (typeof next !== "string") return `AGENTS.md: ${next.error}`;

            await writeFile(agents, next);
            return "";
          },
        };
      },
      summary: (written) =>
        docsSummary(
          written[PRIMITIVES_PATH]!,
          written[CONTEXT_PATH]!,
          Object.keys(written),
        ) +
        (written["AGENTS.md"]
          ? "\nAGENTS.md ends with the Flowline section"
          : ""),
      passed: "the catalog and glossary are valid",
    },
    async () => (own ? addSection(own, deps?.ask) : undefined),
    undefined,
    deps,
  );
}

const assetsPath = (profile: Profile) => {
  const path = profile.acceptance?.assets ?? DEFAULT_ASSETS;
  return isAbsolute(path) ? path : join(projectRoot, path);
};

/** Replaces the project's assets with freshly staged ones. */
async function install(staged: string, profile: Profile) {
  const target = assetsPath(profile);
  await rm(target, { recursive: true, force: true });
  await cp(staged, target, { recursive: true, verbatimSymlinks: true });
  await rm(staged, { recursive: true, force: true });
  ok(`Staged assets are in ${target}.`);
}

export async function setupAcceptance() {
  await mkdir(join(stateRoot, "cache"), { recursive: true });
  // One staging directory across tries, so a fix does not download everything again.
  const staged = await mkdtemp(join(stateRoot, "cache", "assets-"));
  const drop = () => rm(staged, { recursive: true, force: true });

  try {
    await propose(
      {
        name: "acceptance-setup",
        files: [STAGE, ADAPTER, ACCEPTANCE_PROPOSAL],
        proposal: ACCEPTANCE_PROPOSAL,
        context: `The sandbox setup is ${SCRIPT} and .factory/config.json's commands.`,
        merge: mergeAcceptance,
        attempt: (dir, profile, tools) =>
          tryAcceptance(dir, profile, staged, tools),
        changes: ({ sandbox, acceptance }) => ({
          sandbox: { allowlist: sandbox.allowlist },
          acceptance: { assets: acceptance.assets },
        }),
        passed: PASSED.acceptance,
      },
      (profile) => install(staged, profile),
      drop,
    );
  } finally {
    await drop();
  }
}

export async function trySetup(
  kind: "sandbox" | "acceptance",
  deps: { checkout?: typeof withSetupCheckout; client?: Sandbox } = {},
) {
  const checkout = deps.checkout ?? withSetupCheckout;

  const profile = parse(
    await readFile(join(projectRoot, ".factory/config.json"), "utf8").catch(
      () => "",
    ),
  );

  if (!profile)
    return ".factory/config.json is missing or not JSON: run `flowline setup` in this project first.";

  const wrong = invalid(".factory/config.json", profile);

  if (wrong && "error" in wrong) return wrong.error;

  if (kind === "sandbox") {
    const failure = await checkout((dir, { untracked }) =>
      tryProposal(dir, profile, untracked, deps.client),
    );

    return failure ? summary(failure) : PASSED.sandbox;
  }

  await mkdir(join(stateRoot, "cache"), { recursive: true });
  const staged = await mkdtemp(join(stateRoot, "cache", "try-acceptance-"));

  try {
    const failure = await checkout((dir, tools) =>
      tryAcceptance(dir, profile, staged, tools, deps.client),
    );

    return failure ? summary(failure) : PASSED.acceptance;
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

/** `flowline assets`: run the committed stage.sh again, for example after a lockfile changed. */
export async function restage() {
  const profile: Profile = JSON.parse(
    await readFile(join(projectRoot, ".factory/config.json"), "utf8"),
  );

  if (!profile.acceptance?.assets)
    throw new Error(
      "acceptance.assets is not set; run `flowline setup acceptance` first",
    );

  await mkdir(join(stateRoot, "cache"), { recursive: true });
  const staged = await mkdtemp(join(stateRoot, "cache", "assets-"));

  try {
    const failure = await withSetupCheckout((dir) => {
      console.log(`Staging from ${STAGE} on origin/${profile.base}:`);
      return stage(dir, staged, profile);
    });

    if (failure)
      throw new Error(`${failure}\n\nThe existing assets were left alone.`);

    await install(staged, profile);
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

export type Freshness = {
  name: "sandbox kit" | "acceptance adapter" | "docs" | "Flowline section";
  state: "up to date" | "out of date" | "not set up";
  why: string;
};

const imageName = (kit: string) => kit.split("@")[0]!.replace(/:[^/]*$/, "");

const firstLine = (text: string) => text.split("\n")[0];

function kitFreshness(kit: string): Freshness {
  const name = "sandbox kit";

  if (kit === SHELL_KIT) return { name, state: "up to date", why: kit };

  return imageName(kit) === imageName(SHELL_KIT)
    ? { name, state: "out of date", why: `${kit}; this version pins ${SHELL_KIT}` }
    : { name, state: "up to date", why: `${kit} is the project's own kit, not compared` };
}

function adapterFreshness(adapter?: string): Freshness {
  const name = "acceptance adapter";

  if (adapter === undefined) return { name, state: "not set up", why: `no ${ADAPTER}` };

  return /\bCHECKS\b/.test(adapter)
    ? { name, state: "up to date", why: `${ADAPTER} runs $CHECKS` }
    : { name, state: "out of date", why: `${ADAPTER} does not run $CHECKS, the work items' acceptance checks` };
}

function docsFreshness(primitives?: string, context?: string): Freshness {
  const name = "docs";

  if (primitives === undefined) return { name, state: "not set up", why: `no ${PRIMITIVES_PATH}` };

  const catalog = parsePrimitives(primitives);

  if ("error" in catalog)
    return { name, state: "out of date", why: `${PRIMITIVES_PATH}: ${firstLine(catalog.error)}` };

  if (context === undefined) return { name, state: "out of date", why: `no ${CONTEXT_PATH}` };

  const terms = parseTerms(context);

  return Array.isArray(terms)
    ? { name, state: "up to date", why: "the catalog and glossary parse" }
    : { name, state: "out of date", why: `${CONTEXT_PATH}: ${firstLine(terms.error)}` };
}

function sectionFreshness(file?: string, text?: string): Freshness {
  const name = "Flowline section";

  if (!file || text === undefined) return { name, state: "not set up", why: "no agent instructions file" };

  if (!text.includes(START) && !text.includes(END))
    return { name, state: "not set up", why: `${file} has no Flowline section` };

  const next = withSection(text);

  if (typeof next !== "string") return { name, state: "out of date", why: `${file}: ${next.error}` };

  return next === text
    ? { name, state: "up to date", why: `${file} has this version's section` }
    : { name, state: "out of date", why: `${file}'s section is not this version's` };
}

export function setupFreshness(
  kit: string,
  read: (file: string) => string | undefined,
  instructions?: string,
): Freshness[] {
  return [
    kitFreshness(kit),
    adapterFreshness(read(ADAPTER)),
    docsFreshness(read(PRIMITIVES_PATH), read(CONTEXT_PATH)),
    sectionFreshness(instructions, instructions && read(instructions)),
  ];
}

export async function setupUpdate() {
  intro("flowline setup update");
  const instructions = await instructionsFile(projectRoot);

  const read = (file: string) => {
    try {
      return readFileSync(join(projectRoot, file), "utf8");
    } catch {
      return undefined;
    }
  };

  const compare = () =>
    setupFreshness(
      JSON.parse(read(".factory/config.json") ?? "{}").sandbox?.kit ?? "",
      read,
      instructions,
    ).filter((row) => row.name !== "sandbox kit" || harness() === piHarness);

  const outOfDate = () => compare().filter((row) => row.state === "out of date");
  const rows = compare();
  const stale = rows.filter((row) => row.state === "out of date");
  note(table(rows.map((row) => [row.name, `${row.state}: ${row.why}`])).join("\n"), "Compared with this version");

  if (!stale.length) return outro("Nothing is out of date.");

  const steps: Record<Freshness["name"], { question?: string; run(): Promise<unknown> }> = {
    "sandbox kit": {
      question: `Run \`flowline setup sandbox\` again on ${SHELL_KIT}?`,
      run: () => setupSandbox(undefined, SHELL_KIT),
    },
    "acceptance adapter": {
      question: "Run `flowline setup acceptance` again?",
      run: setupAcceptance,
    },
    docs: { question: "Run `flowline setup docs` again?", run: setupDocs },
    "Flowline section": { run: async () => addSection(instructions!) },
  };

  for (const { name } of stale) {
    if (!outOfDate().some((row) => row.name === name)) {
      ok(`${name}: now up to date`);
      continue;
    }

    const { question, run } = steps[name];

    if (question && !(await yesNo(question))) {
      info(`Skipped ${name}.`);
      continue;
    }

    await run();
  }

  const left = outOfDate();
  outro(left.length ? `Still out of date: ${left.map((row) => row.name).join(", ")}.` : "Up to date.");
}
