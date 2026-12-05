// `flowline skills install`: Flowline's skill for the developer's own agent, copied into the project. Only to
// .claude/skills (Claude Code's project skills): Flowline's own agents load every task worktree's .agents/skills,
// and this skill is not for them.
import { cp, rm } from "node:fs/promises";
import { join } from "node:path";
import { installRoot } from "./config.ts";

export const WORK_ITEM_SKILL = ".claude/skills/flowline-work-item";

/** Writes the skill into `project`, replacing Flowline's earlier copy (the folder is Flowline's). Returns its path. */
export async function installSkills(project: string): Promise<string> {
  const to = join(project, WORK_ITEM_SKILL);

  await rm(to, { recursive: true, force: true });
  await cp(join(installRoot, "skills/setup/flowline-work-item"), to, { recursive: true });

  return WORK_ITEM_SKILL;
}
