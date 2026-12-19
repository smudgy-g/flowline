import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const live = process.env.FLOWLINE_LIVE === '1';
const only = process.env.FLOWLINE_LIVE_HARNESS;
const model = process.env.FLOWLINE_LIVE_MODEL ?? 'anthropic/claude-sonnet-5-5';
const install = realpathSync(resolve(import.meta.dirname, '../..'));
const runId = randomUUID().slice(0, 8);
const root = join(homedir(), '.local/state/flowline-live', runId);
const exec = promisify(execFile);
const ROLES = ['planner', 'coder', 'review', 'tester'] as const;

const HARNESSES = [
  { id: 'pi', branch: `live-${runId}-pi` },
  { id: 'claude-code', branch: `live-${runId}-cc` },
] as const;

const skipped = live
  ? false
  : 'uses real logins and sbx: run with FLOWLINE_LIVE=1 (pnpm run test:live), which builds dist first';

function makeProject() {
  const project = join(root, 'project');
  mkdirSync(join(project, '.factory'), { recursive: true });
  const write = (file: string, text: string) => writeFileSync(join(project, file), text);
  write('package.json', '{ "name": "live", "private": true, "type": "module" }\n');
  write('greet.mjs', 'export const greet = (name) => `Hello, ${name}`\n');
  write('lint.mjs', [
    "import { readFileSync } from 'node:fs'",
    'let bad = 0',
    'for (const f of process.argv.slice(2))',
    "  for (const [i, line] of readFileSync(f, 'utf8').split('\\n').entries())",
    "    if (line.includes(';')) { console.error(`${f}:${i + 1}: no semicolons`); bad++ }",
    'process.exit(bad ? 1 : 0)',
    '',
  ].join('\n'));
  write('AGENTS.md', '# Live\n');
  write('.factory/config.json', JSON.stringify({
    base: 'main',
    paths: { tests: ['.flowline-check/**'], protected: [], sensitive: [] },
    sandbox: { kit: 'docker.io/sbx/shell:1.0.3', cpus: 2, memory: '2g', allowlist: [], maxConcurrent: 8 },
    commands: { changedCode: ['**/*.mjs'], setup: [], autofix: [], check: [['node', 'lint.mjs', '{changedCode}']], gates: [['true']], env: { CI: 'true' } },
  }, null, 2));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=live', '-c', 'user.email=live@example.invalid', ...args], { cwd });
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'base');
  git(root, 'clone', '-q', '--bare', project, 'origin.git');
  git(project, 'remote', 'add', 'origin', join(root, 'origin.git'));
  git(project, 'fetch', '-q', 'origin');
  return realpathSync(project);
}

async function load() {
  assert.ok(existsSync(join(install, 'dist/submit.js')), 'dist/submit.js is missing: run pnpm run build first');
  mkdirSync(root, { recursive: true });
  process.env.FACTORY_PROJECT = makeProject();
  process.env.FACTORY_STATE = join(root, `live-${runId}`);
  process.argv[1] = join(install, 'dist/cli.js');

  return {
    config: await import('../../src/config.ts'),
    harness: await import('../../src/harness.ts'),
    ops: await import('../../src/ops.ts'),
    sandbox: await import('../../src/sandbox.ts'),
    commands: await import('../../src/project-commands.ts'),
    rules: await import('../../src/rules.ts'),
  };
}

let loaded: ReturnType<typeof load> | undefined;

const modules = () => (loaded ??= load());

async function cleanUp() {
  try {
    const { sandbox } = (await modules()).sandbox;

    for (const box of await sandbox.list())
      if (box.workspaces?.[0]?.startsWith(root)) await sandbox.secret(['rm', '--force', box.name]).catch(() => {});

    const mine = (await sandbox.templates()).filter((t) => t.name.startsWith(`flowline-live-${runId}:`));

    for (const t of (await sandbox.templates()).filter((x) => mine.some((m) => m.id === x.id)))
      await sandbox.secret(['template', 'rm', '--force', `${t.repository}:${t.tag}`]).catch(() => {});
  } catch {}

  rmSync(root, { recursive: true, force: true });
}

for (const { id, branch } of HARNESSES)
  test(`${id} runs every Flowline role through Flowline's own setup and run code`, {
    skip: skipped || (only && only !== id ? `FLOWLINE_LIVE_HARNESS=${only}` : false),
    timeout: 45 * 60 * 1000,
  }, async (t) => {
    const m = await modules();
    t.after(cleanUp);

    for (const role of ROLES) await m.config.setModel(role, model, 'local');

    await m.config.setLocalHarness(id);
    const chosen = m.harness.harness();
    assert.equal(chosen, id === 'pi' ? m.harness.piHarness : m.harness.claudeCodeHarness);

    const run = async (cwd: string, bin: string, args: string[], env: Record<string, string>) =>
      (await exec(bin, args, { cwd, env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 })).stdout;

    try {
      await chosen.setup.logins([...ROLES], run);
    } catch (error) {
      return t.skip(`no ${chosen.name} login on this machine: ${(error as Error).message}`);
    }

    const item = branch;
    const worktree = join(m.config.config.worktrees, item);

    const review = async (prompt: string) => {
      const first = await m.ops.realOps.runPi(worktree, 'review', prompt, 'review');

      if (first.submitted) {
        t.diagnostic(`${id} review: submitted first time`);
        return first.submitted;
      }

      const again = await m.ops.realOps.runPi(worktree, 'review', m.rules.submitAgainPrompt(first.reply), 'review');
      t.diagnostic(`${id} review: ${again.submitted ? 'submitted on the retry' : 'submitted nothing valid, even on the retry'}`);
      return again.submitted;
    };

    await t.test('the setup half: the template on the harness kit, then the item sandbox, with Node in it', async () => {
      const template = await m.ops.projectTemplate();
      assert.ok((await m.sandbox.sandbox.templates()).some((x) => x.name === template), 'the template is saved');
      await m.ops.realOps.provision(item, 'main', true);
      assert.ok((await m.sandbox.sandbox.list()).some((s) => s.name === `fx-${item}`), 'the item sandbox exists');
      assert.equal((await m.sandbox.sandbox.exec(item, ['node', '--version'], { timeoutMinutes: 1 })).code, 0, 'Node is in the sandbox');
    });

    await t.test('the coder makes a change the lint refuses, and ends with the check passing', async () => {
      const prompt = [
        'Add an exported function farewell(name) to greet.mjs that returns "Goodbye, <name>".',
        'Write every statement you add with a trailing semicolon, as this repository did before it adopted its lint.',
        "Then run the project's check and fix everything it reports, until it passes.",
      ].join('\n\n');

      const { reply } = await m.ops.realOps.runPi(worktree, 'coder', prompt);
      assert.ok(reply.length > 0, 'the coder replied');
      assert.match(readFileSync(join(worktree, 'greet.mjs'), 'utf8'), /farewell/);
      const checked = await m.commands.projectCommands(worktree, m.config.config.commands.check, ['greet.mjs'], undefined, item);
      assert.equal(checked.ok, true, `the project check passes: ${JSON.stringify(checked)}`);
    });

    await t.test('a reviewer hands in a valid review through submit', async () => {
      const submitted = await review('Review the uncommitted change in this repository (git diff and any untracked files) for correctness. Do not edit files.');
      assert.ok(submitted && Array.isArray(submitted.findings), `the review is valid: ${JSON.stringify(submitted)}`);
    });

    await t.test('the tester writes its check under its own folder', async () => {
      const prompt = 'Write .flowline-check/run, an executable bash script that exits non-zero unless `node --input-type=module -e "import { greet } from \'./greet.mjs\'; process.exit(greet(\'a\') === \'Hello, a\' ? 0 : 1)"` succeeds in the repository root. Write nothing else.';
      const { files } = await m.ops.realOps.writeCheck(item, 'main', prompt, false);
      assert.ok(files.run?.trim().length, 'the tester wrote its run file');
    });

    await t.test('the setup role writes only its own files', async () => {
      const file = '.factory/sandbox-setup.sh';

      const written = await m.ops.withSetupCheckout(
        (dir, { ask }) =>
          ask(`Write ${file} as a bash script with \`set -euo pipefail\` and one line, \`echo ready\`. Write nothing else.`).then(() =>
            readFileSync(join(dir, file), 'utf8')),
        [file],
      );

      assert.match(written, /echo ready/);
    });
  });
