import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import './workflow-profile.ts';
import { refusedChanges } from '../src/rules.ts';

const snap = (entries: Record<string, string>) => new Map(Object.entries(entries));

test('after an agent step: read-only roles change nothing, the tester only its check, setup only its files, nobody the records', () => {
  const before = snap({ 'a.ts': '1', '.agents/artefacts/stack/design.md': 'd' });
  const after = snap({ 'a.ts': '2', 'b.ts': '1', '.flowline-check/run': 'r', '.factory/sandbox-setup.sh': 's', '.agents/artefacts/stack/design.md': 'e' });
  const all = ['.agents/artefacts/stack/design.md', '.factory/sandbox-setup.sh', '.flowline-check/run', 'a.ts', 'b.ts'];
  assert.deepEqual(refusedChanges('planner', before, after), all);
  assert.deepEqual(refusedChanges('review', before, after), all);
  assert.deepEqual(refusedChanges('coder', before, after), ['.agents/artefacts/stack/design.md']);
  assert.deepEqual(refusedChanges('tester', before, after, ['.flowline-check/**']), all.filter((f) => f !== '.flowline-check/run'));
  assert.deepEqual(refusedChanges('setup', before, after, ['.factory/sandbox-setup.sh']), all.filter((f) => f !== '.factory/sandbox-setup.sh'));
  assert.deepEqual(refusedChanges('coder', after, snap({ ...Object.fromEntries(after), 'a.ts': '1' })), []);
  assert.deepEqual(refusedChanges('review', after, new Map(after)), []);
  assert.deepEqual(refusedChanges('coder', snap({ '.agents/artefacts/factory/x': '1' }), snap({})), ['.agents/artefacts/factory/x']);
});

test('a step snapshot covers changed and untracked files and the records copy, and refuses a new symlink', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'step-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], { cwd: dir });
  await writeFile(join(dir, 'a.ts'), 'one\n');
  await writeFile(join(dir, '.gitignore'), '.agents/\n');
  git('init', '-qb', 'main');
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('remote', 'add', 'origin', dir);
  git('fetch', '-q', 'origin');
  git('checkout', '-qb', 'task');

  const { snapshot } = await import('../src/ops.ts');
  await mkdir(join(dir, '.agents/artefacts/stack'), { recursive: true });
  await writeFile(join(dir, '.agents/artefacts/stack/design.md'), 'd');
  const before = await snapshot(dir);
  await writeFile(join(dir, 'a.ts'), 'two\n');
  await writeFile(join(dir, 'b.ts'), 'b\n');
  await writeFile(join(dir, '.agents/artefacts/stack/design.md'), 'e');
  await symlink('/etc/passwd', join(dir, '.agents/artefacts/stack/link'));
  assert.deepEqual(refusedChanges('review', before, await snapshot(dir)), ['.agents/artefacts/stack/design.md', '.agents/artefacts/stack/link', 'a.ts', 'b.ts']);
  await symlink('/etc', join(dir, 'escape'));
  await assert.rejects(snapshot(dir), /Unsafe task path: escape/);
});

test('a refused step keeps failing on retry until its change is undone', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'retry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], { cwd: dir });
  await writeFile(join(dir, 'a.ts'), 'one\n');
  git('init', '-qb', 'main');
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('remote', 'add', 'origin', dir);
  git('fetch', '-q', 'origin');
  git('checkout', '-qb', 'task');

  const { guarded } = await import('../src/ops.ts');
  const baselines = join(await mkdtemp(join(tmpdir(), 'steps-')), 'steps');

  const breach = async () => { await writeFile(join(dir, 'a.ts'), 'two\n'); return 'done'; };

  const idle = async () => 'done';

  await assert.rejects(guarded(dir, 'review', breach, [], baselines), /review step changed .*: a\.ts/);
  await assert.rejects(guarded(dir, 'review', idle, [], baselines), /review step changed .*: a\.ts/);
  await assert.rejects(guarded(dir, 'coder', idle, [], baselines), /review step changed .*: a\.ts/);
  await writeFile(join(dir, 'a.ts'), 'one\n');
  assert.equal(await guarded(dir, 'review', idle, [], baselines), 'done');
  assert.deepEqual(await readdir(baselines), []);
  await Promise.all([guarded(dir, 'review', idle, [], baselines), guarded(dir, 'review', idle, [], baselines)]);
  assert.equal(await guarded(dir, 'tester', breach, ['a.ts'], baselines), 'done');
  assert.equal(await guarded(dir, 'review', idle, [], baselines), 'done');
});
