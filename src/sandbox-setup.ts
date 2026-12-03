// `flowline setup sandbox|acceptance|docs` and `flowline assets`. An agent reads the repository (CI, version files,
// lockfiles, Dockerfiles) and proposes scripts and settings; Flowline tries them in real sandboxes on the base branch,
// gives the agent what failed, and writes into .factory/ only when you say so. Docs are only checked, never run.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Config, installRoot, projectRoot, stateRoot } from "./config.ts";
import { sandboxClient } from "./sandbox.ts";
import { offlineAcceptance, withSetupCheckout } from "./ops.ts";
import { CONTEXT_PATH, parsePrimitives, PRIMITIVES_PATH } from "./rules.ts";

// ponytail: fixed number of rounds; make it a flag if real projects need more.
const ATTEMPTS = 3;
const SCRIPT = ".factory/sandbox-setup.sh";
const PROPOSAL = ".factory/sandbox-proposal.json";
const STAGE = ".factory/acceptance/stage.sh";
const ADAPTER = ".factory/acceptance/run.sh";
const ACCEPTANCE_PROPOSAL = ".factory/acceptance-proposal.json";
const DEFAULT_ASSETS = ".factory/assets";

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
    console.log(`    $ ${argv.join(" ")}`);
    const r = await client.exec(item, argv, { env, timeoutMinutes: 40 });

    if (r.code) {
      const hosts = await client.blocked(item);
      return (
        `\`${argv.join(" ")}\` failed (exit ${r.code}):\n${r.output.slice(-6000)}` +
        (hosts.length
          ? `\n\nThe sandbox blocked these hosts: ${hosts.join(", ")}`
          : "")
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
  await client.create(item, dir);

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
  await client.create(item, dir, false, [], [assets]);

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
) {
  console.log("  Staging the offline toolchain in a sandbox with network:");
  const staged = await stage(dir, assets, profile);

  if (staged) return staged;

  const left = strays(await tools.untracked(), [
    STAGE,
    ADAPTER,
    ACCEPTANCE_PROPOSAL,
  ]);

  if (left) return left.replace("setup", "stage.sh");

  console.log("  Running the adapter offline against the base branch:");
  const run = await mkdtemp(join(stateRoot, "cache", "setup-acceptance-"));

  try {
    const [inputs, source, scratch] = ["inputs", "source", "scratch"].map((d) =>
      join(run, d),
    );

    await Promise.all([inputs, source, scratch].map((d) => mkdir(d)));

    for (const path of Config.parse(profile).acceptance.inputs)
      await cp(join(dir, path), join(inputs, path), { recursive: true });

    const commit = await tools.archive(join(source, "project.tar"));

    const verdict = await offlineAcceptance(basename(dir), {
      inputs,
      source,
      scratch,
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

/** A failure's first line and, when different, its last: usually the command, then the error it ended on. */
const summary = (failure: string) => {
  const lines = failure
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  return `  ✗ ${lines[0]}${lines.length > 1 ? `\n    … ${lines.at(-1)!.slice(0, 200)}` : ""}`;
};

type Kind = {
  name: string;
  files: string[];
  proposal: string;
  context: string;
  merge(profile: Profile, text: string): Merged;
  attempt(dir: string, profile: Profile, tools: Tools): Promise<string>;
  /** The config.json changes to show. None: the proposal file is itself written, and config.json is left alone. */
  changes?(profile: Profile): object;
  passed: string;
};

/** Asks at the terminal; no terminal is a no. */
async function confirmWrite(question: string) {
  if (!process.stdin.isTTY) return false;

  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const answer = await prompt.question(question);
  prompt.close();
  return answer.trim().toLowerCase() === "y";
}

type Deps = {
  checkout: typeof withSetupCheckout;
  confirm: typeof confirmWrite;
};

async function propose(
  kind: Kind,
  after?: (profile: Profile) => Promise<void>,
  cleanup?: () => Promise<void>,
  { checkout, confirm }: Deps = {
    checkout: withSetupCheckout,
    confirm: confirmWrite,
  },
) {
  const configFile = join(projectRoot, ".factory/config.json");
  const profile: Profile = JSON.parse(await readFile(configFile, "utf8"));

  const skill = await readFile(
    join(installRoot, "skills/setup", kind.name, "SKILL.md"),
    "utf8",
  );

  const saved = join(stateRoot, kind.name);

  const { failure, proposal, written } = await checkout(
    async (dir, { ask, untracked, archive }) => {
      let failure = "",
        proposal: { profile: Profile; notes: string } | undefined;

      for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        console.log(
          attempt === 1
            ? "Reading the repository and writing a proposal…"
            : `Try ${attempt} of ${ATTEMPTS}: fixing…`,
        );
        await ask(
          `${skill}\n\nThe repository is the current directory, a checkout of origin/${profile.base}. The sandbox kit is \`${profile.sandbox?.kit}\`. ${kind.context}\n\n` +
            (failure
              ? `Your last proposal failed:\n\n${failure}\n\nRead ${kind.files.join(", ")}, fix them and write them again.`
              : `Write ${kind.files.join(", ")}.`),
        );

        const merged = kind.merge(
          profile,
          await readFile(join(dir, kind.proposal), "utf8").catch(() => ""),
        );

        if ("error" in merged) {
          failure = merged.error;
          console.log(summary(failure));
          continue;
        }

        proposal = merged;
        failure = await kind.attempt(dir, merged.profile, {
          untracked,
          archive,
        });
        console.log(failure ? summary(failure) : `  ✓ ${kind.passed}`);

        if (!failure) break;
      }

      // Kept after the checkout is removed, so a failed proposal can still be read and finished by hand.
      const written: Record<string, string> = {};

      for (const file of kind.files) {
        written[file] = await readFile(join(dir, file), "utf8").catch(() => "");
        await mkdir(dirname(join(saved, file)), { recursive: true });
        await writeFile(join(saved, file), written[file]);
      }

      return { failure, proposal, written };
    },
    kind.files,
  );

  if (failure || !proposal) {
    await cleanup?.();
    console.log(
      `\nNo working proposal after ${ATTEMPTS} tries. Last failure:\n${failure}\n\nThe last files are in ${saved}/.`,
    );
    process.exitCode = 1;
    return;
  }

  const scripts = kind.changes
    ? kind.files.filter((f) => f !== kind.proposal)
    : kind.files;

  for (const file of scripts) console.log(`\n--- ${file}\n${written[file]}`);

  if (kind.changes)
    console.log(
      `--- .factory/config.json changes\n${JSON.stringify(kind.changes(proposal.profile), null, 2)}${proposal.notes ? `\n\nNotes: ${proposal.notes}` : ""}\n`,
    );

  const yes = await confirm(
    `Write ${scripts.join(" and ")}${kind.changes ? " and update .factory/config.json" : ""}? [y/N] `,
  );

  if (!yes) {
    await cleanup?.();
    return console.log(
      process.stdin.isTTY
        ? `Not written. The proposal is in ${saved}/.`
        : `Run this in a terminal to write it, or copy it from ${saved}/.`,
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

  await after?.(proposal.profile);
  console.log(
    `Written. Commit ${scripts.join(", ")}${kind.changes ? " and .factory/config.json" : ""} to ${profile.base} and push; runs read them from origin/${profile.base}.`,
  );
}

export function setupSandbox() {
  return propose({
    name: "sandbox-setup",
    files: [SCRIPT, PROPOSAL],
    proposal: PROPOSAL,
    context: "",
    merge,
    attempt: (dir, profile, { untracked }) => {
      console.log("  Trying it in a sandbox on the base branch:");
      return tryProposal(dir, profile, untracked);
    },
    changes: ({ sandbox, commands }) => ({
      sandbox: { allowlist: sandbox.allowlist },
      commands: {
        setup: commands.setup,
        check: commands.check,
        gates: commands.gates,
        env: commands.env,
      },
    }),
    passed: "setup, check and gates passed",
  });
}

/** The proposed catalog must parse; nothing runs. */
export function mergeDocs(profile: Profile, text: string): Merged {
  if (!text.trim()) return { error: `${PRIMITIVES_PATH} is missing` };

  const catalog = parsePrimitives(text);
  return Array.isArray(catalog)
    ? { profile, notes: "" }
    : { error: `${PRIMITIVES_PATH} is invalid:\n${catalog.error}` };
}

/** `flowline setup docs`: an agent proposes the primitives catalog and context.md; written only if you agree. */
export function setupDocs(deps?: Deps) {
  return propose(
    {
      name: "docs-setup",
      files: [PRIMITIVES_PATH, CONTEXT_PATH],
      proposal: PRIMITIVES_PATH,
      context: "",
      merge: mergeDocs,
      attempt: async () => "",
      passed: "the catalog is valid",
    },
    undefined,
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
  console.log(`Staged assets are in ${target}.`);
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
        passed: "staged, and the adapter passed the base branch offline",
      },
      (profile) => install(staged, profile),
      drop,
    );
  } finally {
    await drop();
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
