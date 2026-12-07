// Kept apart from config.ts, which loads the project's config when imported: setup needs these before there is one.
import { createHash } from "node:crypto";
import { normalize } from "node:path";

/**
 * The plain shell kit, pinned to the version Flowline was last tested with. A kit name like `shell` resolves to the
 * newest kit, and a new one can break `sbx create` (docker.io/sbx/shell 1.1.0 on 2026-12-04 did, on sbx 0.55.0).
 */
export const SHELL_KIT = "docker.io/sbx/shell:1.0.3";

/** A kit reference with a version: a tag other than `latest`, or a digest. */
export const pinned = (kit: string) =>
  /@sha256:[0-9a-f]{64}$/.test(kit) ||
  /:(?!latest$)[\w][\w.-]*$/.test(kit.split("/").pop() ?? "");

const LOCKFILES = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "Cargo.lock",
  "go.sum",
  "Gemfile.lock",
  "poetry.lock",
  "uv.lock",
  "Pipfile.lock",
  "pdm.lock",
  "composer.lock",
  "mix.lock",
  "pubspec.lock",
  "Podfile.lock",
  "Package.resolved",
  "packages.lock.json",
  "gradle.lockfile",
  "flake.lock",
];

const lockfile = (path: string) => {
  const name = path.split("/").pop() ?? "";
  return LOCKFILES.includes(name) || /^requirements.*\.txt$/.test(name);
};

export const templateTag = (
  kit: string,
  setup: string[][],
  env: Record<string, string>,
  tree: string,
) => {
  const scripts = setup.flat().map((arg) => normalize(arg));

  const inputs = tree.split("\0").filter((entry) => {
    const path = entry.split("\t")[1] ?? "";
    return scripts.includes(path) || lockfile(path);
  });

  return createHash("sha256")
    .update(JSON.stringify([kit, setup, env, inputs]))
    .digest("hex")
    .slice(0, 16);
};
