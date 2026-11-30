// `flowline setup sandbox`: an agent reads the repository (CI, version files, lockfiles, Dockerfiles) and proposes how
// its sandbox gets a toolchain. Flowline tries the proposal in a real sandbox on the base branch, gives the agent what
// failed, and writes the script and settings into .factory/ only when you say so.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Config, installRoot, projectRoot, stateRoot } from "./config.ts";
import { sandboxClient } from "./sandbox.ts";
import { withSetupCheckout } from "./ops.ts";

// ponytail: fixed number of rounds; make it a flag if real projects need more.
const ATTEMPTS = 3;
const SCRIPT = ".factory/sandbox-setup.sh";
const PROPOSAL = ".factory/sandbox-proposal.json";

type Profile = Record<string, any>;
type Sandbox = Pick<ReturnType<typeof sandboxClient>, "create" | "exec" | "remove" | "blocked">;

/** The project's config with the proposal's commands, env and allowlist in it, or what is wrong with the proposal. */
export function merge(profile: Profile, text: string): { profile: Profile; notes: string } | { error: string } {
  let p: Profile;

  try { p = JSON.parse(text); } catch { return { error: `${PROPOSAL} is missing or not JSON` }; }

  const merged = {
    ...profile,
    sandbox: { ...profile.sandbox, allowlist: p.allowlist },
    commands: { ...profile.commands, setup: p.setup, check: p.check, gates: p.gates, env: p.env },
  };

  const parsed = Config.safeParse(merged);

  if (!parsed.success) return { error: `${PROPOSAL} is invalid:\n${parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("\n")}` };

  return { profile: merged, notes: typeof p.notes === "string" ? p.notes : "" };
}

/** Runs setup, check and gates in a fresh sandbox of `dir`; returns what failed, or "" when everything passed. */
export async function tryProposal(dir: string, profile: Profile, untracked: () => Promise<string[]>,
  client: Sandbox = sandboxClient(undefined, Config.parse(profile).sandbox)) {
  const item = basename(dir);
  const { setup, check, gates, env } = Config.parse(profile).commands;
  await client.remove(item);
  await client.create(item, dir);

  try {
    for (const argv of [...setup, ...check, ...gates]) {
      console.log(`    $ ${argv.join(" ")}`);
      const r = await client.exec(item, argv, { env, timeoutMinutes: 40 });

      if (r.code) {
        const hosts = await client.blocked(item);
        return `\`${argv.join(" ")}\` failed (exit ${r.code}):\n${r.output.slice(-6000)}` +
          (hosts.length ? `\n\nThe sandbox blocked these hosts: ${hosts.join(", ")}` : "");
      }
    }

    const left = await untracked();

    return left.length ? `Everything passed, but setup left files in the repository (keep caches outside it): ${left.slice(0, 20).join(", ")}` : "";
  } finally { await client.remove(item); }
}

export async function setupSandbox() {
  const configFile = join(projectRoot, ".factory/config.json");
  const profile: Profile = JSON.parse(await readFile(configFile, "utf8"));
  const skill = await readFile(join(installRoot, "skills/setup/sandbox-setup/SKILL.md"), "utf8");
  const saved = join(stateRoot, "sandbox-setup");

  const outcome = await withSetupCheckout(async (dir, { ask, untracked }) => {
    let failure = "", proposal: { profile: Profile; notes: string } | undefined;

    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      console.log(attempt === 1 ? "Reading the repository and writing a proposal…" : `Try ${attempt} of ${ATTEMPTS}: fixing…`);
      await ask(`${skill}\n\nThe repository is the current directory, a checkout of origin/${profile.base}. The sandbox kit is \`${profile.sandbox?.kit}\`.\n\n` +
        (failure ? `Your last proposal failed:\n\n${failure}\n\nRead ${SCRIPT} and ${PROPOSAL}, fix them and write them again.` : `Write ${SCRIPT} and ${PROPOSAL}.`));

      const merged = merge(profile, await readFile(join(dir, PROPOSAL), "utf8").catch(() => ""));

      if ("error" in merged) { failure = merged.error; console.log(`  ✗ ${failure.split("\n")[0]}`); continue; }

      proposal = merged;
      console.log("  Trying it in a sandbox on the base branch:");
      failure = await tryProposal(dir, merged.profile, untracked);
      console.log(failure ? `  ✗ ${failure.split("\n")[0]}` : "  ✓ setup, check and gates passed");

      if (!failure) break;
    }

    // Kept after the checkout is removed, so a failed proposal can still be read and finished by hand.
    await mkdir(saved, { recursive: true });
    const script = await readFile(join(dir, SCRIPT), "utf8").catch(() => "");
    await writeFile(join(saved, "sandbox-setup.sh"), script);
    await writeFile(join(saved, "sandbox-proposal.json"), await readFile(join(dir, PROPOSAL), "utf8").catch(() => ""));

    return { failure, proposal, script };
  });

  const { failure, proposal, script } = outcome;

  if (failure || !proposal) {
    console.log(`\nNo working proposal after ${ATTEMPTS} tries. Last failure:\n${failure}\n\nThe last script and proposal are in ${saved}/.`);
    process.exitCode = 1;
    return;
  }

  const { commands, sandbox } = proposal.profile;
  console.log(`\n--- ${SCRIPT}\n${script}\n--- .factory/config.json changes\n${JSON.stringify({
    sandbox: { allowlist: sandbox.allowlist },
    commands: { setup: commands.setup, check: commands.check, gates: commands.gates, env: commands.env },
  }, null, 2)}${proposal.notes ? `\n\nNotes: ${proposal.notes}` : ""}\n`);

  if (!process.stdin.isTTY) return console.log(`Run this in a terminal to write it, or copy it from ${saved}/.`);

  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question(`Write ${SCRIPT} and update .factory/config.json? [y/N] `);
  prompt.close();

  if (answer.trim().toLowerCase() !== "y") return console.log(`Not written. The proposal is in ${saved}/.`);

  await writeFile(join(projectRoot, SCRIPT), script);
  await writeFile(configFile, `${JSON.stringify(proposal.profile, null, 2)}\n`);
  console.log(`Written. Commit ${SCRIPT} and .factory/config.json to ${profile.base} and push; worktrees start from origin/${profile.base}.`);
}
