import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const projectRoot = resolve(import.meta.dirname, '../src/project-root.ts');
const cli = resolve(import.meta.dirname, '../src/cli.ts');

const findRoot = (cwd: string, env: NodeJS.ProcessEnv = {}) =>
  execFileSync(process.execPath, ['--input-type=module', '-e', `import { findProjectRoot } from ${JSON.stringify(projectRoot)}; console.log(findProjectRoot() ?? '')`], { cwd, encoding: 'utf8', env: { ...process.env, ...env } }).trim();

test('a linked worktree resolves to its main checkout', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'project-root-wt-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const main = join(dir, 'main');
  const linked = join(dir, 'task');
  await mkdir(join(main, '.factory'), { recursive: true });
  await writeFile(join(main, '.factory/config.json'), '{}');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  git(main, 'init', '-qb', 'main');
  git(main, 'add', '.');
  git(main, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  git(main, 'worktree', 'add', '-qb', 'task', linked);
  assert.equal(findRoot(linked), main);
});

test('an ordinary checkout is unchanged', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'project-root-ord-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, '.factory'), { recursive: true });
  await writeFile(join(dir, '.factory/config.json'), '{}');
  execFileSync('git', ['init', '-qb', 'main'], { cwd: dir });
  assert.equal(findRoot(dir), dir);
});

test('FACTORY_PROJECT wins over worktree resolution', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'project-root-env-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const main = join(dir, 'main');
  const linked = join(dir, 'task');
  const override = join(dir, 'other');
  await mkdir(join(main, '.factory'), { recursive: true });
  await writeFile(join(main, '.factory/config.json'), '{}');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  git(main, 'init', '-qb', 'main');
  git(main, 'add', '.');
  git(main, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  git(main, 'worktree', 'add', '-qb', 'task', linked);
  assert.equal(findRoot(linked, { FACTORY_PROJECT: override }), override);
});

test('a non-git directory with .factory/config.json still works', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'project-root-nogit-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, '.factory'), { recursive: true });
  await writeFile(join(dir, '.factory/config.json'), '{}');
  assert.equal(findRoot(dir), dir);
});

test('a separate-git-dir checkout resolves to itself', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'project-root-sep-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const gitdir = join(dir, 'gitdir');
  const checkout = join(dir, 'checkout');
  await mkdir(gitdir);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  git(dir, 'clone', '-q', `--separate-git-dir=${join(gitdir, '.git')}`, 'file://' + process.cwd(), checkout);
  await mkdir(join(checkout, '.factory'), { recursive: true });
  await writeFile(join(checkout, '.factory/config.json'), '{}');
  assert.equal(findRoot(checkout), checkout);
});

test('flowline setup inside a linked worktree refuses', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'project-root-setup-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const main = join(dir, 'main');
  const linked = join(dir, 'task');
  await mkdir(join(main, '.factory'), { recursive: true });
  const profile = { paths: { tests: ['test/**'] }, sandbox: { kit: 'docker.io/sbx/shell:1.0.3', cpus: 2, memory: '2g', maxConcurrent: 1 }, commands: { changedCode: ['**/*'], gates: [['true']] } };
  await writeFile(join(main, '.factory/config.json'), JSON.stringify(profile));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  git(main, 'init', '-qb', 'main');
  git(main, 'add', '.');
  git(main, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  git(main, 'worktree', 'add', '-qb', 'task', linked);
  const bin = join(dir, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'sbx'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  await writeFile(join(bin, 'pi'), '#!/bin/sh\necho \'[]\'\n', { mode: 0o755 });
  const run = () => execFileSync(process.execPath, [cli, 'setup'], { cwd: linked, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FACTORY_PI: join(bin, 'pi') } });
  assert.throws(run, new RegExp(`This is ${linked}, but Flowline's project is ${main}`));
});
