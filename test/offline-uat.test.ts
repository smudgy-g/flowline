import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('UAT pins inputs to the base branch and the source to the pushed commit, and removes the offline VM even on mismatch', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'sbx-offline-'))); t.after(() => rm(dir, { recursive: true, force: true }));

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org', ...args], { cwd, encoding: 'utf8' }).trim();

  // One repository: the project. Its base branch owns the acceptance inputs; the task branch owns the code.
  await mkdir(join(dir, '.factory'), { recursive: true });
  await mkdir(join(dir, 'kit'));
  await writeFile(join(dir, '.factory/config.json'), JSON.stringify({
    repo: 'example/target', base: 'main',
    paths: { tests: ['t/**'] },
    sandbox: { kit: 'docker.io/sbx/shell:1.0.3', cpus: 2, memory: '2g', maxConcurrent: 1 },
    commands: { changedCode: ['**/*'], gates: [['true']] },
    acceptance: { assets: 'kit', inputs: ['probe'], command: ['probe'] },
  }));
  git(dir, 'init', '-qb', 'main');
  await writeFile(join(dir, 'probe'), 'pinned');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'inputs');
  const pinned = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'remote', 'add', 'origin', dir);

  git(dir, 'checkout', '-qb', '41-test');
  await writeFile(join(dir, 'hello'), 'approved');
  git(dir, 'add', 'hello'); git(dir, 'commit', '-qm', 'the change');
  const commit = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'checkout', '-q', 'main');
  await writeFile(join(dir, 'probe'), 'not pinned'); // the working tree is never what acceptance runs

  const file = join(dir, 'sbx'); await writeFile(file, `#!/bin/bash
set -eu
cd "${dir}"; shift
case "$1" in
list) if test -e created; then echo '[{"name":"'"$(<created)"'","status":"running"}]'; else echo '[]'; fi;;
policy) echo '{"rules":[{"id":"default-deny-all","decision":"deny","scope":"global","resource_type":"network"}]}' ;;
create) [[ " $* " == *' --deny-network ** '* ]]; if test -e create-fails; then exit 7; fi; echo "$3" > created;;
rm) rm created;;
exec) for arg; do case "$arg" in INPUTS=*|PROJECT_ARCHIVE=*|COMMIT=*|REF=*|CHECKS=*) export "$arg";; esac; done
if test -e want-all; then [[ $(ls "$CHECKS") == 10-old && -x "$CHECKS/10-old/run" && $REF == origin/main ]]; printf '{"commit":"%s","pass":true,"detail":"all ran","checks":{"10-old":"pass"}}' "$COMMIT"; exit; fi
[[ $(<"$INPUTS/probe") == pinned && $(tar -xOf "$PROJECT_ARCHIVE" hello) == approved && -d "$CHECKS" ]]
if test -e want-check; then [[ -x "$CHECKS/41-test/run" && $("$CHECKS/41-test/run") == checked ]]; else [[ -z $(ls "$CHECKS") ]]; fi
if test -e wrong; then COMMIT=stale; fi; printf '{"commit":"%s","pass":false,"detail":"build failed"}' "$COMMIT";;
esac\n`, { mode: 0o755 });

  const path = process.env.PATH;
  process.env.PATH = `${dir}:${path}`;
  process.env.FACTORY_PROJECT = dir;
  process.env.FACTORY_STATE = join(dir, 'state');
  t.after(() => { process.env.PATH = path; delete process.env.FACTORY_PROJECT; delete process.env.FACTORY_STATE; });

  const { realOps } = await import('../src/ops.ts');
  const result = await realOps.runUat('41-test', pinned);
  assert.deepEqual(result.report, { ref: '41-test', commit, pass: false, detail: 'build failed' });
  assert.equal(JSON.parse(await readFile(join(result.run, 'report.json'), 'utf8')).pass, false);
  await assert.rejects(readFile(join(dir, 'created')), { code: 'ENOENT' });

  const cache = join(dir, 'state/cache');
  let before = await readdir(cache);
  await writeFile(join(dir, 'wrong'), '');
  await assert.rejects(realOps.runUat('41-test', pinned), /commit/);
  await assert.rejects(readFile(join(dir, 'created')), { code: 'ENOENT' });
  assert.deepEqual(await readdir(cache), before, 'failed verdicts leave no temporary archives');

  // The item's approved check, stored outside the worktree, reaches the adapter as $CHECKS/<item>/run; a changed one never.
  const { checkHash } = await import('../src/rules.ts');
  const check = { run: '#!/bin/sh\necho checked' };
  await realOps.saveCheck('41-test', check);
  await writeFile(join(dir, 'want-check'), '');
  await rm(join(dir, 'wrong'));
  assert.equal((await realOps.runUat('41-test', pinned, checkHash(check))).report.pass, false);
  await assert.rejects(realOps.runUat('41-test', pinned, checkHash({ run: 'other' })), /check changed since it was approved/);
  await rm(join(dir, 'want-check'));
  await writeFile(join(dir, 'wrong'), '');
  before = await readdir(cache); // a run that reached a verdict keeps its report

  await rm(join(dir, 'wrong'));
  await writeFile(join(dir, 'create-fails'), '');
  await assert.rejects(realOps.runUat('41-test', pinned), /sbx create/);
  assert.deepEqual(await readdir(cache), before, 'sandbox creation failures leave no temporary archives');

  // `flowline acceptance --all`: every merged check on the base branch's tip, keeping nothing.
  await rm(join(dir, 'create-fails'));
  await mkdir(join(dir, '.factory/acceptance/checks/10-old'), { recursive: true });
  await writeFile(join(dir, '.factory/acceptance/checks/10-old/run'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await writeFile(join(dir, '.factory/acceptance/checks/10-old/covers'), 'web/**\n');
  git(dir, 'add', '.factory/acceptance'); git(dir, 'commit', '-qm', 'a merged check');
  await writeFile(join(dir, 'want-all'), '');
  const { acceptanceAll } = await import('../src/ops.ts');
  const all = await acceptanceAll();
  assert.deepEqual(all.checks, ['10-old']);
  assert.deepEqual([all.report.pass, all.report.commit, all.report.checks], [true, git(dir, 'rev-parse', 'HEAD'), { '10-old': 'pass' }]);
  assert.deepEqual(await readdir(cache), before, 'it keeps no run');
});
