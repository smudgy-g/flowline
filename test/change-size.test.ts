import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { changeSize, numstatLines, SIZE_IGNORED } from '../src/rules.ts';

test('the size count skips the default globs, or only the project\'s list when it sets one, and generated files', () => {
  const files = [
    { file: 'src/a.ts', lines: 300 },
    { file: 'pnpm-lock.yaml', lines: 5000 },
    { file: 'web/__snapshots__/a.snap', lines: 80 },
    { file: 'gen/api.ts', lines: 900 },
    { file: 'b.ts', lines: 20 },
  ];

  assert.deepEqual(changeSize(files, SIZE_IGNORED, ['gen/api.ts']), {
    lines: 320,
    files: [{ file: 'src/a.ts', lines: 300 }, { file: 'b.ts', lines: 20 }],
  });

  // A project's list replaces the defaults: the lockfile counts now.
  assert.equal(changeSize(files, ['**/*.snap'], []).lines, 300 + 5000 + 900 + 20);
  assert.deepEqual(numstatLines('2\t1\tx\0-\t-\tbin\0'), [{ file: 'x', lines: 3 }, { file: 'bin', lines: 0 }]);
});

test('the build counts a branch\'s added and removed lines against its base, untracked files too, without what the base\'s .gitattributes marks generated', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'size-')); t.after(() => rm(dir, { recursive: true, force: true }));

  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org', ...args], { cwd: dir, encoding: 'utf8' }).trim();

  await mkdir(join(dir, '.factory'), { recursive: true });
  await writeFile(join(dir, '.factory/config.json'), JSON.stringify({
    repo: 'example/target', base: 'main',
    paths: { tests: ['t/**'] },
    sandbox: { kit: 'docker.io/sbx/shell:1.0.3', cpus: 2, memory: '2g', maxConcurrent: 1 },
    commands: { changedCode: ['**/*'], gates: [['true']] },
  }));
  await writeFile(join(dir, 'a.ts'), 'one\ntwo\n');
  await writeFile(join(dir, '.gitattributes'), '*.gen.ts linguist-generated\n');
  git('init', '-qb', 'main');
  git('add', '-A'); git('commit', '-qm', 'base');
  git('remote', 'add', 'origin', dir);
  git('fetch', '-q', 'origin');
  git('checkout', '-qb', 'task');

  await writeFile(join(dir, 'a.ts'), 'one\n2\nthree\n'); // 2 added, 1 removed
  await writeFile(join(dir, 'b.ts'), 'x\ny\nz'); // untracked: 3
  await writeFile(join(dir, 'pnpm-lock.yaml'), 'lock\n'.repeat(50)); // default-ignored
  await writeFile(join(dir, 'img.bin'), Buffer.from([0, 1, 2])); // binary: 0
  await writeFile(join(dir, 'api.gen.ts'), 'g\n'.repeat(40));
  await writeFile(join(dir, '.gitattributes'), '*.gen.ts linguist-generated\nb.ts linguist-generated\n'); // 1; the change can't mark its own files generated
  git('add', 'a.ts', '.gitattributes'); git('commit', '-qm', 'work');

  process.env.FACTORY_PROJECT = dir;
  process.env.FACTORY_STATE = join(dir, 'state');
  t.after(() => { delete process.env.FACTORY_PROJECT; delete process.env.FACTORY_STATE; });

  const { realOps } = await import('../src/ops.ts');
  const size = await realOps.changeSize(dir);
  assert.equal(size.lines, 3 + 3 + 1);
  assert.deepEqual(size.files.map((f) => f.file), ['a.ts', 'b.ts', '.gitattributes', 'img.bin']);
});
