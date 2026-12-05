import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('with the default acceptance command, a base branch without .factory/acceptance/run.sh says how to get one', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'no-adapter-')); t.after(() => rm(dir, { recursive: true, force: true }));

  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org', ...args], { cwd: dir, encoding: 'utf8' }).trim();

  await mkdir(join(dir, '.factory/acceptance'), { recursive: true });
  await writeFile(join(dir, '.factory/config.json'), JSON.stringify({
    repo: 'example/target', base: 'main',
    paths: { tests: ['t/**'] },
    sandbox: { kit: 'docker.io/sbx/shell:1.0.3', cpus: 2, memory: '2g', maxConcurrent: 1 },
    commands: { changedCode: ['**/*'], gates: [['true']] },
  }));
  await writeFile(join(dir, '.factory/acceptance/stage.sh'), 'true\n'); // the folder is there, the adapter is not
  git('init', '-qb', 'main');
  git('add', '-A'); git('commit', '-qm', 'no adapter');
  git('remote', 'add', 'origin', dir);
  git('fetch', '-q', 'origin');

  process.env.FACTORY_PROJECT = dir;
  process.env.FACTORY_STATE = join(dir, 'state');
  t.after(() => { delete process.env.FACTORY_PROJECT; delete process.env.FACTORY_STATE; });

  const { realOps } = await import('../src/ops.ts');
  await assert.rejects(realOps.uatBaseline(), {
    message: 'No acceptance adapter on main: run `flowline setup acceptance`, commit and push .factory/acceptance/, then Retry.',
  });

  // Acceptance `off` pins the commit without needing an adapter.
  assert.equal(await realOps.uatBaseline(undefined, undefined, false), git('rev-parse', 'HEAD'));

  await writeFile(join(dir, '.factory/acceptance/run.sh'), 'true\n');
  git('add', '-A'); git('commit', '-qm', 'adapter');
  git('fetch', '-q', 'origin');
  assert.equal(await realOps.uatBaseline(), git('rev-parse', 'HEAD'));
});
