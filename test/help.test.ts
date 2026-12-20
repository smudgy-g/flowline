import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const cli = resolve(import.meta.dirname, '../src/cli.ts');

for (const args of [['--help'], ['-h'], ['help'], ['setup', '--help']])
  test(`flowline ${args.join(' ')} prints the usage and changes nothing`, async t => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'help-')));
    t.after(() => rm(dir, { recursive: true, force: true }));

    const printed = execFileSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

    assert.match(printed, /flowline setup \[--yes\]/);
    assert.deepEqual(await readdir(dir), []);
  });
