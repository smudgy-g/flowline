import "./workflow-profile.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { PONYTAIL_SKILLS } from "../src/config.ts";
import { installSkills } from "../src/skills.ts";

test("skills install writes the work-item skill to .claude/skills, and a re-run replaces Flowline's copy", async () => {
  const project = await mkdtemp(join(tmpdir(), "skills-"));
  const skill = join(project, ".claude/skills/flowline-work-item/SKILL.md");

  try {
    assert.equal(await installSkills(project), ".claude/skills/flowline-work-item");
    assert.match(await readFile(skill, "utf8"), /^---\nname: flowline-work-item\n/);

    await writeFile(skill, "edited");
    await writeFile(join(project, ".claude/skills/flowline-work-item/stale.md"), "old");
    await installSkills(project);

    assert.match(await readFile(skill, "utf8"), /name: flowline-work-item/);
    await assert.rejects(readFile(join(project, ".claude/skills/flowline-work-item/stale.md")));
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("upstream ponytail's two skills resolve from the installed package", async () => {
  for (const skill of PONYTAIL_SKILLS)
    assert.match(await readFile(join(skill, "SKILL.md"), "utf8"), new RegExp(`^---\\nname: ${basename(skill)}\\n`));
});
