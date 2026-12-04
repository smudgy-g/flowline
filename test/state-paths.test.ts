import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const config = resolve(import.meta.dirname, '../src/config.ts');

test('state and task worktrees live under flowline state unless worktrees is set', async t => {
  const home = await mkdtemp(join(tmpdir(), 'flowline-trees-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const project = join(home, 'project');
  await mkdir(join(project, '.factory'), { recursive: true });
  const profile = { paths: { tests: ['test/**'] }, sandbox: { kit: 'docker.io/sbx/shell:1.0.3', cpus: 2, memory: '2g', maxConcurrent: 1 }, commands: { changedCode: ['**/*'], gates: [['true']] } };
  await writeFile(join(project, '.factory/config.json'), JSON.stringify(profile));
  const env: NodeJS.ProcessEnv = { ...process.env, FACTORY_PROJECT: project, XDG_STATE_HOME: home };
  delete env.FACTORY_STATE;
  const paths = () => execFileSync(process.execPath, ['--input-type=module', '-e', `import { config, stateRoot } from ${JSON.stringify(config)}; console.log(stateRoot + '\\n' + config.worktrees)`], { env, encoding: 'utf8' }).trim().split('\n');
  execFileSync('git', ['init', '-qb', 'main'], { cwd: project });
  const [state, trees] = paths();
  assert.match(state, /\/flowline\/project-[a-f0-9]{8}$/);
  assert.equal(trees, `${state}/worktrees/`);
  await writeFile(join(project, '.factory/config.json'), JSON.stringify({ ...profile, worktrees: '../custom' }));
  assert.equal(paths()[1], `${join(home, 'custom')}/`);
});
