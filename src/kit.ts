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

export const PI = "@earendil-works/pi-coding-agent@1.8.0";

export const templateTag = (kit: string, setup: string[][], tree: string) => {
  const scripts = setup.flat().map((arg) => normalize(arg));

  const inputs = tree
    .split("\0")
    .filter((entry) => {
      const path = entry.split("\t")[1] ?? "";
      return (
        scripts.includes(path) ||
        /(?:^|\/)(?:[^/]+\.lockb?|[^/]+-lock\.[a-z]+|go\.sum|packages\.lock\.json)$/.test(path)
      );
    });

  return createHash("sha256")
    .update(JSON.stringify([kit, PI, setup, inputs]))
    .digest("hex")
    .slice(0, 16);
};
