// Three roots, never one: the installed package (code, skills, trackers), the project (its repo, holding
// `.factory/config.json` and the acceptance adapter), and this machine's state for that project.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { pinned, SHELL_KIT } from "./kit.ts";
import { findProjectRoot } from "./project-root.ts";
import { ACCEPTANCE_LEVELS } from "./rules.ts";

/** Where the factory's own code, skills and trackers live. */
export const installRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
);

/** Upstream ponytail's two skills (MIT, @dietrichgebert/ponytail), copied into each task with the core pack. */
export const PONYTAIL_SKILLS = ["ponytail", "ponytail-review"].map((name) =>
  fileURLToPath(
    new URL(
      `../../skills/${name}`,
      import.meta.resolve("@dietrichgebert/ponytail"),
    ),
  ),
);

/** The project this factory works on: the nearest ancestor of the working directory holding `.factory/config.json`. */
export const projectRoot = (() => {
  const found = findProjectRoot();

  if (!found)
    throw new Error(
      "No .factory/config.json here or above. Run `flowline setup` in your repository.",
    );

  return found;
})();

/**
 * Run state for this project on this machine: never in the repository, and keyed by its path so two checkouts of
 * the same repo cannot share a database.
 */
const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local/state");
const stateName = `${basename(projectRoot)}-${createHash("sha256").update(projectRoot).digest("hex").slice(0, 8)}`;
export const stateRoot =
  process.env.FACTORY_STATE ?? join(stateHome, "flowline", stateName);

const AcceptanceLevel = z.enum(ACCEPTANCE_LEVELS);
const SkillName = z.string().regex(/^[a-z0-9-]+$/);
/** An executable and its literal arguments; never a shell string. */
const Command = z.tuple([z.string().trim().min(1)]).rest(z.string());

/** A path inside the project, with no parent-directory escape. */
const ProjectPath = z
  .string()
  .regex(/^(?!.*(?:^|\/)\.\.(?:\/|$))[a-zA-Z0-9_.][a-zA-Z0-9_./-]*$/);

const Role = z.enum(["planner", "coder", "review", "tester"]);
const Model = z.string().trim().min(1);
const FallbackReason = z.enum(["usage-limit", "rate-limit", "unavailable"]);

const ModelChoice = z.union([
  Model,
  z.strictObject({
    primary: Model,
    fallbacks: z.array(Model).default([]),
    on: z
      .array(FallbackReason)
      .default(["usage-limit", "rate-limit", "unavailable"]),
  }),
]);

const Models = z.strictObject({
  planner: ModelChoice.optional(),
  coder: ModelChoice.optional(),
  review: ModelChoice.optional(),
  tester: ModelChoice.optional(),
});

export type ModelRole = z.infer<typeof Role>;

/** A bare hostname: no scheme, port, path or wildcard. */
export const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/;

export const Config = z.strictObject({
  /** Role-specific models. Only this section is re-read for each agent call; no board restart is needed. */
  models: Models.prefault({}),
  /** What the tracker calls this project, e.g. a GitHub `owner/name`. Defaults to the `origin` remote. */
  repo: z.string().min(1).optional(),
  /**
   * The board's Open in editor: run on this machine with the worktree path added at the end. Use a mode without
   * plugins or language servers (`["code", "--disable-extensions"]`, `["ghostty", "-e", "nvim", "--clean"]`): they
   * would run the item's code on your host. Unset: no button.
   */
  editor: Command.optional(),
  /** The branch every task builds on and a finished change is aimed at. */
  base: z
    .string()
    .regex(/^[\w.-]+(\/[\w.-]+)*$/)
    .default("main"),
  /** Where the factory creates each task's worktree, relative to the project. */
  worktrees: z.string().optional(),
  /** Outside the worktree, what agents may read (e.g. a schema repository). */
  readable: z.array(z.string()).default([]),
  paths: z.strictObject({
    /** Where the tester role may write. */
    tests: z.array(z.string().min(1)).min(1),
    /** A task may never change these. */
    protected: z.array(z.string().min(1)).default([]),
    /** Changes here are flagged for the human at the outcome gate. */
    sensitive: z.array(z.string().min(1)).default([]),
  }),
  /** The microVM each work item gets; every project command runs inside it. */
  sandbox: z.strictObject({
    /** The sandbox kit or image with the project's toolchain. */
    kit: z
      .string()
      .min(1)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_./:@-]*$/)
      .refine(pinned, {
        message: `pin a kit version (for example ${SHELL_KIT}): a bare name or :latest follows whatever is published that day`,
      }),
    cpus: z.number().int().positive(),
    memory: z
      .string()
      .regex(/^[1-9]\d*[mg]$/)
      .refine((v) => v.endsWith("g") || parseInt(v) >= 512, "minimum 512m"),
    /** Hosts a build sandbox may reach, e.g. package registries. Acceptance always runs with none. */
    allowlist: z.array(z.string().regex(HOSTNAME)).default([]),
    maxConcurrent: z.number().int().positive(),
  }),
  secrets: z
    .record(
      z.string().regex(/^[A-Z][A-Z0-9_]*$/),
      z.strictObject({
        hosts: z.array(z.string().regex(HOSTNAME)).min(1),
        header: z
          .string()
          .regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/)
          .optional(),
        sandboxes: z
          .array(z.enum(["item", "gates", "tester"]))
          .min(1)
          .default(["item", "gates"]),
      }),
    )
    .default({}),
  /**
   * Where work items come from and where a finished change goes (docs/integrations/tracker.md). A bare name is one of the
   * factory's own adapters (`local`, the default, or `github`); anything else is your command, run from the project.
   */
  tracker: z
    .strictObject({
      command: Command.optional(),
      env: z.record(z.string(), z.string()).default({}),
    })
    .prefault({}),
  /** What the factory runs in a work item's sandbox, in order. */
  commands: z.strictObject({
    /** Files `{changedCode}` expands to, as globs. */
    changedCode: z.array(z.string().min(1)).min(1),
    /** Prepares a fresh worktree (install, codegen). */
    setup: z.array(Command).default([]),
    /** Formatters and fixers run before the checks judge the code. */
    autofix: z.array(Command).default([]),
    /** The coder's `check` tool: the fast checks, also run before the gates. */
    check: z.array(Command).default([]),
    /** Acceptance checks for a round, in order; must include the test suite. */
    gates: z.array(Command).min(1),
    /** Public test configuration for all of the above. Never credentials. */
    env: z.record(z.string(), z.string()).default({}),
    /** Optional: what `flowline preview` runs in the item's sandbox, e.g. a dev server; its `--port` is published. */
    preview: Command.optional(),
  }),
  /** Black-box acceptance of the pushed commit, in a fresh sandbox with no network. */
  acceptance: z
    .strictObject({
      /** Project paths archived from the base branch; the adapter and its fixtures. A task branch cannot change them. */
      inputs: z.array(ProjectPath).min(1).default([".factory/acceptance"]),
      /** Run from the pinned inputs; prints the verdict as JSON on stdout. */
      command: Command.default(["bash", ".factory/acceptance/run.sh"]),
      /** Optional operator-owned directory (images, fixtures) mounted read-only; absolute, or relative to the project. */
      assets: z.string().optional(),
      env: z.record(z.string(), z.string()).default({}),
      /**
       * Each lane's acceptance level: `full` (the adapter and the item's own check, written by the tester),
       * `build` (the adapter: build and run) or `off` (no UAT). An item's `Acceptance mode` overrides.
       */
      fast: AcceptanceLevel.default("build"),
      standard: AcceptanceLevel.default("build"),
      /** Globs: an item changing a matching file runs every merged check, not only those whose `covers` match. */
      runAllWhen: z.array(z.string().min(1)).default([]),
    })
    .prefault({}),
  /** The size of one PR (docs/get-started/config.md). */
  pullRequests: z
    .strictObject({
      /** Added + removed lines one PR should stay within; a build stops past 1.2 times it. */
      maxChangedLines: z.number().int().positive().default(400),
      /** Over the limit at planning: `auto` splits into a stack, `ask` offers the split, `off` builds whole with no size stops. */
      split: z.enum(["auto", "ask", "off"]).default("auto"),
      /**
       * Globs the size count skips. Set, it replaces the defaults (lockfiles and snapshots, SIZE_IGNORED). Files
       * the base branch's `.gitattributes` marks `linguist-generated` are always skipped.
       */
      ignore: z.array(z.string().min(1)).optional(),
    })
    .prefault({}),
  skills: z
    .strictObject({
      /** Skill packs copied into each worktree's .agents/skills: a bare name ships with the factory, a path is yours. */
      packs: z.array(z.string()).min(1).default(["core"]),
      coder: z
        .strictObject({
          /** Given to every coder call. */
          always: z.array(SkillName).default([]),
          /** Parts of the codebase: a coder call touching (or planned to touch) a matching path gets its skills. */
          areas: z
            .record(
              z.string(),
              z.strictObject({
                paths: z.array(z.string()).min(1),
                skills: z.array(SkillName),
              }),
            )
            .default({}),
        })
        .prefault({}),
      /** The standard lane's extra code reviewers, beside the usual one. */
      codeReviewers: z.array(SkillName).default([]),
    })
    .prefault({}),
});

export const HARNESSES = ["pi", "claude-code"] as const;

const Settings = z.strictObject({
  harness: z.enum(HARNESSES).optional(),
  models: Models.prefault({}),
  editor: Command.optional(),
});

const configFile = join(projectRoot, ".factory/config.json");
export const settingsFile = join(stateRoot, "settings.json");

function validate<T extends z.ZodType>(
  schema: T,
  file: string,
  text: string,
): z.infer<T> {
  let json;

  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `Invalid ${file}: not JSON (${(error as Error).message})\nSettings: docs/get-started/config.md`,
    );
  }

  const parsed = schema.safeParse(json);

  if (parsed.success) return parsed.data;

  const problems = parsed.error.issues.map((i) => {
    const at = i.path.join(".");

    return i.code === "unrecognized_keys"
      ? i.keys
          .map((k) => `${at ? `${at}.` : ""}${k}: not a setting`)
          .join("\n  ")
      : `${at || "(top level)"}: ${i.message}`;
  });

  throw new Error(
    `Invalid ${file}:\n  ${problems.join("\n  ")}\nSettings: docs/get-started/config.md`,
  );
}

const raw = validate(Config, configFile, readFileSync(configFile, "utf8"));

export function localSettings() {
  return existsSync(settingsFile)
    ? validate(Settings, settingsFile, readFileSync(settingsFile, "utf8"))
    : Settings.parse({});
}

const teamModels = () =>
  Models.parse(JSON.parse(readFileSync(configFile, "utf8")).models ?? {});

/** Reload only model choices: changing base, tracker or sandbox settings still requires a board restart. */
export function currentModels() {
  return { ...teamModels(), ...localSettings().models };
}

const writeJson = async (file: string, value: unknown) => {
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temp, file);
};

export async function setModel(
  role: ModelRole,
  model: string,
  scope: "team" | "local" = "team",
) {
  Role.parse(role);
  Model.parse(model);

  const kept = (previous: z.infer<typeof ModelChoice> | undefined) =>
    typeof previous === "string" || !previous
      ? model
      : { ...previous, primary: model };

  if (scope === "local") {
    const settings = localSettings();
    await mkdir(stateRoot, { recursive: true });

    return writeJson(settingsFile, {
      ...settings,
      models: { ...settings.models, [role]: kept(currentModels()[role]) },
    });
  }

  const profile = JSON.parse(readFileSync(configFile, "utf8"));
  const models = teamModels();
  profile.models = { ...models, [role]: kept(models[role]) };
  await writeJson(configFile, profile);
}

export async function setLocalEditor(editor: string[]) {
  const settings = Settings.parse({ ...localSettings(), editor });
  await mkdir(stateRoot, { recursive: true });
  await writeJson(settingsFile, settings);
}

export async function setLocalHarness(harness: (typeof HARNESSES)[number]) {
  const settings = Settings.parse({ ...localSettings(), harness });
  await mkdir(stateRoot, { recursive: true });
  await writeJson(settingsFile, settings);
}

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: projectRoot, encoding: "utf8" }).trim();

/** `owner/name` from the `origin` remote, so a GitHub tracker needs no configuration of its own. */
const fromOrigin = () => {
  try {
    return /([^/:]+\/[^/]+?)(?:\.git)?$/.exec(
      git("remote", "get-url", "origin"),
    )?.[1];
  } catch {
    return undefined;
  }
};

const repo = raw.repo ?? fromOrigin() ?? basename(projectRoot);

/** A bare adapter name ships with the factory; anything else is the project's own command. */
function trackerCommand(
  command?: [string, ...string[]],
): [string, ...string[]] {
  const [name, ...rest] = command ?? ["local"];

  if (rest.length || !/^[a-z][a-z0-9-]*$/.test(name)) return command!;

  const builtin = join(installRoot, "trackers", `${name}.mjs`);

  if (!existsSync(builtin))
    throw new Error(
      `No tracker adapter called "${name}" (try local or github)`,
    );

  return ["node", builtin];
}

const at = (path: string) =>
  resolve(projectRoot, path.replaceAll("{repo}", basename(projectRoot)));

export const config = {
  repo,
  base: raw.base,
  /** The project checkout itself: the branch every worktree starts from. */
  checkout: projectRoot,
  /** Ends in `/`, so a prefix check can't match a sibling directory. */
  worktrees: `${raw.worktrees ? at(raw.worktrees) : join(stateRoot, "worktrees")}/`,
  paths: raw.paths,
  sandbox: raw.sandbox,
  secrets: raw.secrets,
  tracker: { ...raw.tracker, command: trackerCommand(raw.tracker.command) },
  commands: raw.commands,
  acceptance: {
    ...raw.acceptance,
    assets: raw.acceptance.assets && at(raw.acceptance.assets),
  },
  skills: {
    ...raw.skills,
    // A bare name is one of the factory's own packs; anything with a separator is the project's.
    packs: raw.skills.packs.map((pack) =>
      /[/.]/.test(pack) ? at(pack) : join(installRoot, "skills", pack),
    ),
  },
  readable: raw.readable.map(at),
  editor: localSettings().editor ?? raw.editor,
  pullRequests: raw.pullRequests,
};
