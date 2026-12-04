// Kept apart from config.ts, which loads the project's config when imported: setup needs these before there is one.

/**
 * The plain shell kit, pinned to the version Flowline was last tested with. A kit name like `shell` resolves to the
 * newest kit, and a new one can break `sbx create` (docker.io/sbx/shell 1.1.0 on 2026-12-04 did, on sbx 0.55.0).
 */
export const SHELL_KIT = "docker.io/sbx/shell:1.0.3";

/** A kit reference with a version: a tag other than `latest`, or a digest. */
export const pinned = (kit: string) =>
  /@sha256:[0-9a-f]{64}$/.test(kit) ||
  /:(?!latest$)[\w][\w.-]*$/.test(kit.split("/").pop() ?? "");
