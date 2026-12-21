import { pinned } from '../src/kit.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { editorCommand, runSteps, type Step } from '../src/setup.ts';
import { assumeYes } from '../src/ui.ts';

const cli = resolve(import.meta.dirname, '../src/cli.ts');

test('setup ignores only local assets and claims, without overwriting existing ignore rules', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'factory-setup-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main');
  await writeFile(join(root, '.gitignore'), '# project rules\n');
  const bin = join(root, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'sbx'), '#!/bin/sh\nexit 1\n');
  await chmod(join(bin, 'sbx'), 0o755);
  // A stand-in for Pi: no provider is signed in, and no real login is read.
  await writeFile(join(bin, 'pi'), '#!/bin/sh\necho \'[{"provider":"anthropic","models":["anthropic/claude-opus-5-5"]}]\'\n');
  await chmod(join(bin, 'pi'), 0o755);

  const setup = (env: Record<string, string> = {}) => execFileSync(process.execPath, [cli, 'setup'], {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', HOME: root, PATH: `${bin}:${process.env.PATH}`, FACTORY_PI: join(bin, 'pi'), ...env },
  });

  const output = setup();
  assert.match(output, /✗ sbx is installed[^]*✗ sbx has a deny-all network policy[^]*✓ \.factory\/config\.json \(base branch "main"\)/, 'the machine step reports, then the project step writes');
  assert.match(output, /✗ origin\/main is reachable without a prompt\nfatal: 'origin' does not appear/);
  assert.match(output, /Not offering setup sandbox, acceptance and docs/, 'only the steps that need a checkout of origin are held back');
  assert.match(output, /Skipped setup models\./, 'the sign-in step needs no origin, so it is still offered');
  assert.match(output, /✓ setup secrets: already done/, 'a project that declares no secrets has nothing to store');
  assert.match(output, /\nNext\nCommit and push to main \(runs read origin\/main\):\n  \.factory\/\.gitignore\n  \.factory\/config\.json\nflowline setup models\nflowline setup sandbox\nflowline setup acceptance\nflowline setup docs\nflowline server start\n/);
  assert.match(output, /Guide: https:\/\/github\.com\/smudgy-g\/flowline\/blob\/main\/docs\/get-started\/config\.md/);
  assert.match(output, /Installed guide: .*docs\/get-started\/config\.md/);
  assert.deepEqual(JSON.parse(await readFile(join(root, '.factory/config.json'), 'utf8')).tracker, { command: ['local'] });
  const ignore = join(root, '.factory/.gitignore');
  const original = await readFile(ignore, 'utf8');
  assert.match(original, /^assets\/$/m);
  assert.match(original, /^claims\/$/m);

  const ignored = (path: string) => {
    try { git('check-ignore', '-q', '--no-index', path); return true; } catch { return false; }
  };

  for (const path of ['.factory/assets/archive.tar.gz', '.factory/claims/item'])
    assert.equal(ignored(path), true, `${path} should be ignored`);
  for (const path of ['.factory/config.json', '.factory/acceptance/run.sh', '.factory/delivered/note.md', '.factory/items/item.closed'])
    assert.equal(ignored(path), false, `${path} should be versioned`);
  assert.equal(await readFile(join(root, '.gitignore'), 'utf8'), '# project rules\n');
  await writeFile(ignore, '# custom rules\nassets/\nclaims/\n');
  assert.match(setup(), /leaving it alone/);
  assert.equal(await readFile(ignore, 'utf8'), '# custom rules\nassets/\nclaims/\n');

  // A key that needs a passphrase: ssh in batch mode is refused, and setup says why.
  git('remote', 'add', 'origin', 'git@github.com-personal:owner/repo.git');
  await writeFile(join(bin, 'ssh'), '#!/bin/sh\necho "git@ssh.github.com: Permission denied (publickey)." >&2\nexit 255\n');
  await chmod(join(bin, 'ssh'), 0o755);
  const denied = setup({ GIT_SSH_COMMAND: join(bin, 'ssh') });
  assert.match(denied, /✗ origin\/main is reachable without a prompt\ngit@ssh\.github\.com: Permission denied \(publickey\)\.\nFlowline runs git without a terminal, so it cannot ask for an SSH key's passphrase\. Load the key into your ssh-agent \(`ssh-add ~\/\.ssh\/<key>`\), then retry\./);
  assert.match(denied, /Not offering setup sandbox/);

  const elsewhere = await realpath(await mkdtemp(join(tmpdir(), 'factory-other-')));
  t.after(() => rm(elsewhere, { recursive: true, force: true }));
  await mkdir(join(elsewhere, '.factory'), { recursive: true });
  await writeFile(join(elsewhere, '.factory/config.json'), await readFile(join(root, '.factory/config.json'), 'utf8'));
  assert.throws(() => setup({ FACTORY_PROJECT: elsewhere }), new RegExp(`This is ${root}, but Flowline's project is ${elsewhere}`), 'setup refuses rather than write into another project');
});

test('setup offers each step not done, in order, skips the steps that need one still not done, and --yes asks nothing', async () => {
  const calls: string[] = [];
  const done = new Set(['acceptance']);

  const step = (name: string, works = true): Step => ({
    name, command: `flowline setup ${name}`, doneWhen: `${name} is set up`, needs: name === 'acceptance' ? 'sandbox' : undefined, done: () => done.has(name),
    run: async () => { calls.push(`run ${name}`);

 if (works) done.add(name); },
  });

  const ask = (answers: boolean[]) => async (question: string) => { calls.push(question); return answers.shift()!; };

  await runSteps([step('sandbox'), step('acceptance'), step('docs')], ask([false, true]));
  assert.deepEqual(calls, ['Run `flowline setup sandbox` now?', 'Run `flowline setup docs` now?', 'run docs'], 'done is skipped, no is skipped');

  calls.length = 0;
  done.clear();
  await runSteps([step('sandbox', false), step('acceptance'), step('docs')], ask([true, true]));
  assert.deepEqual(calls, ['Run `flowline setup sandbox` now?', 'run sandbox', 'Run `flowline setup docs` now?', 'run docs'], 'acceptance needs the sandbox; docs does not');

  calls.length = 0;
  done.clear();
  await runSteps([step('sandbox'), step('acceptance', false), step('docs')], ask([true, true, true]));
  assert.deepEqual(calls, ['Run `flowline setup sandbox` now?', 'run sandbox', 'Run `flowline setup acceptance` now?', 'run acceptance', 'Run `flowline setup docs` now?', 'run docs'], 'docs is offered after acceptance fails');

  calls.length = 0;
  done.clear();
  assumeYes();
  await runSteps([step('sandbox'), step('acceptance'), step('docs')]);
  assert.deepEqual(calls, ['run sandbox', 'run acceptance', 'run docs']);
});

test('the secrets step is to do until every declared secret resolves on this machine', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'factory-secrets-step-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const state = join(root, 'state');
  await mkdir(join(root, '.factory'), { recursive: true });
  await mkdir(state, { recursive: true });
  await writeFile(join(root, '.factory/config.json'), JSON.stringify({
    base: 'main',
    paths: { tests: ['test/**'] },
    sandbox: { kit: 'docker.io/sbx/shell:1.0.3', cpus: 2, memory: '2g', maxConcurrent: 1 },
    commands: { changedCode: ['**/*'], gates: [['true']] },
    secrets: { SUPABASE_KEY: { hosts: ['api.supabase.co'] } },
  }));

  const env = { ...process.env, FACTORY_PROJECT: root, FACTORY_STATE: state };
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', env });

  assert.match(run('setup', 'secrets'), /✗ SUPABASE_KEY[^]*Still without a value on this machine: SUPABASE_KEY\./, 'without a terminal it asks nothing and names what is missing');
  assert.match(run('status'), /flowline setup secrets/);

  await writeFile(join(state, 'secrets.env'), 'SUPABASE_KEY=sb-value\n');
  assert.match(run('setup', 'secrets'), /✓ SUPABASE_KEY[^]*Every declared secret has a value on this machine\./);
  assert.doesNotMatch(run('status'), /flowline setup secrets/, 'the step drops off the list once it resolves');
});

test('the Next list keeps the leading dot of a path git reported first', async () => {
  const { porcelainPath } = await import('../src/setup.ts');
  assert.deepEqual(
    ['M .factory/config.json', ' M .factory/config.json', '?? .factory/sandbox-setup.sh', 'MM .factory/x'].map(porcelainPath),
    ['.factory/config.json', '.factory/config.json', '.factory/sandbox-setup.sh', '.factory/x'],
  );
});

test('the editor setup offers opens the worktree without plugins, Neovim in the terminal there is', () => {
  assert.deepEqual(editorCommand('code'), ['code', '--disable-extensions']);
  assert.deepEqual(editorCommand('nvim', '/usr/bin/xdg-terminal-exec'), ['/usr/bin/xdg-terminal-exec', 'nvim', '--clean']);
  assert.deepEqual(editorCommand('nvim', 'ghostty'), ['ghostty', '-e', 'nvim', '--clean']);
  assert.equal(editorCommand('nvim', ''), undefined);
});

test('a sandbox kit must name its version', () => {
  assert.ok(pinned('docker.io/sbx/shell:1.0.3'));
  assert.ok(pinned(`myorg/kit@sha256:${'a'.repeat(64)}`));
  assert.ok(!pinned('shell'));
  assert.ok(!pinned('docker.io/sbx/shell:latest'));
  assert.ok(!pinned('localhost:5000/kit'));
});

test('setup says the project\'s own kit is not used when this machine runs Claude Code, and says nothing for Pi or the default kit', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'factory-setup-claude-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-qb', 'main'], { cwd: root });
  await mkdir(join(root, '.factory'), { recursive: true });
  await mkdir(join(root, 'state'), { recursive: true });
  const config = { base: 'main', paths: { tests: ['test/**'] }, sandbox: { kit: 'ghcr.io/team/kit:1', cpus: 2, memory: '2g', maxConcurrent: 1 }, commands: { changedCode: ['**/*'], gates: [['true']] } };
  await writeFile(join(root, '.factory/config.json'), JSON.stringify(config));
  const bin = join(root, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'sbx'), '#!/bin/sh\nexit 1\n');
  await chmod(join(bin, 'sbx'), 0o755);
  const settings = join(root, 'state/settings.json');

  const setup = () => execFileSync(process.execPath, [cli, 'setup'], {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', HOME: root, PATH: `${bin}:${process.env.PATH}`, FACTORY_STATE: join(root, 'state') },
  });

  const warning = /sandbox\.kit \(ghcr\.io\/team\/kit:1\) is not used under Claude Code: the project's setup script runs on the claude image \(docker\.io\/sbx\/claude:2\.1\.352\)\./;
  assert.doesNotMatch(setup(), warning);
  await writeFile(settings, JSON.stringify({ harness: 'claude-code' }));
  assert.match(setup(), warning);
  config.sandbox.kit = 'docker.io/sbx/shell:1.0.3';
  await writeFile(join(root, '.factory/config.json'), JSON.stringify(config));
  assert.doesNotMatch(setup(), /is not used under Claude Code/);
});
