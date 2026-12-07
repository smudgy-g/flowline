import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import './workflow-profile.ts';
import { trackerClient } from '../src/tracker.ts';

test('the client rejects a reply the lane could not trust', async () => {
  const t = (out: string) => trackerClient(async () => out);
  await assert.rejects(t('not json').list(), /unusable/);
  await assert.rejects(t('{"id":"../escape","title":"x","body":"","url":"","author":"a"}').read('7'), /unusable/);
  await assert.rejects(t('{"ok":false}').claim('7', 'factory'), /unusable/);
  await assert.rejects(t('{"state":"merged"}').delivered('u'), /unusable/);
  assert.deepEqual(await t('{"state":"accepted"}').delivered('u'), { state: 'accepted' });
});

test('an item type is optional and only feature, bug or chore', async () => {
  const t = (out: string) => trackerClient(async () => out);
  const item = '"id":"7","title":"x","body":"","url":"","author":"a"';
  assert.equal((await t(`{${item},"type":"bug"}`).read('7')).type, 'bug');
  assert.equal((await t(`{${item}}`).read('7')).type, undefined);
  await assert.rejects(t(`{${item},"type":"epic"}`).read('7'), /unusable/);
  assert.equal((await t('[{"id":"7","title":"x","url":"","type":"chore"}]').list())[0].type, 'chore');
  assert.deepEqual(await t('[{"id":"7","type":"bug"}]').types(), [{ id: '7', type: 'bug' }]);
  await assert.rejects(t('[{"id":"7"}]').types(), /unusable/);
});

test('GitHub types are labels: bug wins, then feature, and create adds the label', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tracker-github-type-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fake = join(root, 'gh');
  await writeFile(fake, `#!/usr/bin/env node
const fs = require('node:fs');
const [verb, action] = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(root, 'calls'))}, process.argv.slice(2).join(' ') + '\\n');
const labels = [{name:'enhancement'},{name:'bug'},{name:'factory'}];
if (verb === 'issue' && action === 'create') console.log('https://github.com/team/repo/issues/42');
else if (verb === 'issue' && action === 'list' && process.argv.includes('--search')) console.log(JSON.stringify([{number:42,labels},{number:43,labels:[{name:'chore'},{name:'enhancement'}]},{number:44,labels:[{name:'chore'}]},{number:45,labels:[]}]));
else if (verb === 'issue' && action === 'list') console.log(JSON.stringify(process.argv.includes('factory-stack') ? [] : [{number:42,title:'Theme',url:'u',labels}]));
else if (verb === 'issue' && action === 'view') console.log(JSON.stringify({number:42,title:'Theme',body:'b',url:'u',state:'OPEN',author:{login:'tester'},comments:[],labels:[{name:'enhancement'}]}));
else if (verb === 'api' && action === 'user') console.log('tester');
else if (verb === 'label' && action === 'list') console.log(fs.existsSync(${JSON.stringify(join(root, 'labels'))}) ? fs.readFileSync(${JSON.stringify(join(root, 'labels'))}, 'utf8') : '[]');
else if (verb === 'label' && action === 'create') {}
else process.exit(1);
`);
  await chmod(fake, 0o755);
  const adapter = join(import.meta.dirname, '../trackers/github.mjs');

  const github = trackerClient(async (argv, stdin) => execFileSync('node', [adapter, ...argv], {
    input: stdin, encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, FACTORY_REPO: 'team/repo', FACTORY_BASE: 'main' },
  }));

  assert.equal((await github.list())[0].type, 'bug');
  assert.equal((await github.read('42')).type, 'feature');
  await writeFile(join(root, 'calls'), '');
  assert.deepEqual(await github.types(), [{ id: '42', type: 'bug' }, { id: '43', type: 'feature' }, { id: '44', type: 'chore' }]);
  assert.equal(await readFile(join(root, 'calls'), 'utf8'),
    'issue list --repo team/repo --state open --search label:bug,enhancement,chore --limit 1000 --json number,labels\n', 'types is one gh call');
  await github.create('task', { title: 'Tidy', body: 'b', type: 'chore' });
  let calls = await readFile(join(root, 'calls'), 'utf8');
  assert.match(calls, /^label create chore --repo team\/repo --color c5def5 --description .*behaviour$/m);
  assert.match(calls, /^issue create .*--label factory --label chore$/m);

  await writeFile(join(root, 'labels'), '[{"name":"Chore"}]');
  await github.create('task', { title: 'Tidy', body: 'b', type: 'chore' });
  calls = await readFile(join(root, 'calls'), 'utf8');
  assert.equal(calls.match(/^label create/gm)?.length, 1, 'an existing chore label is left alone');
  assert.equal(calls.match(/^issue create .*--label chore$/gm)?.length, 2);
});

test('GitHub issue numbers cross the tracker boundary as string ids', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tracker-github-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fake = join(root, 'gh');
  await writeFile(fake, `#!/usr/bin/env node
const [verb, action] = process.argv.slice(2);
if (verb === 'issue' && action === 'create') console.log('https://github.com/team/repo/issues/42');
else if (verb === 'issue' && action === 'list') console.log(JSON.stringify(process.argv.includes('factory-stack') ? [] : [{number:42,title:'Theme',url:'https://github.com/team/repo/issues/42',labels:[]}]));
else if (verb === 'issue' && action === 'view') console.log(JSON.stringify({number:42,title:'Theme',body:'Theme follows system',url:'https://github.com/team/repo/issues/42',state:'OPEN',author:{login:'tester'},comments:[],labels:[]}));
else if (verb === 'api' && action === 'user') console.log('tester');
else process.exit(1);
`);
  await chmod(fake, 0o755);
  const adapter = join(import.meta.dirname, '../trackers/github.mjs');

  const github = trackerClient(async (argv, stdin) => execFileSync('node', [adapter, ...argv], {
    input: stdin, encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, FACTORY_REPO: 'team/repo', FACTORY_BASE: 'main' },
  }));

  assert.deepEqual(await github.create('task', { title: 'Theme', body: 'Theme follows system' }), { id: '42' });
  assert.deepEqual((await github.list()).map(i => i.id), ['42']);
  assert.equal((await github.read('42')).id, '42');
});

test('the local adapter keeps items in the repo, claims exclusively and accepts on merge', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tracker-local-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main');
  git('commit', '-qm', 'base', '--allow-empty');
  await mkdir(join(root, '.factory/items'), { recursive: true });
  await writeFile(join(root, '.factory/items/health.md'), '# Add a health endpoint\n\n### Outcome\n\nIt answers 200.\n\n### Lane\n\nfast lane\n');
  const adapter = join(import.meta.dirname, '../trackers/local.mjs');

  const local = trackerClient(async (argv, stdin) =>
    execFileSync('node', [adapter, ...argv], { input: stdin, encoding: 'utf8', env: { ...process.env, FACTORY_CHECKOUT: root, FACTORY_BASE: 'main' } }));

  assert.deepEqual(await local.list(), [{ id: 'health', title: 'Add a health endpoint', url: `file://${root}/.factory/items/health.md`, stack: false }]);
  await local.comment('health', 'Use /healthz.');
  const item = await local.read('health');
  assert.match(item.body, /It answers 200\.[\s\S]*---[\s\S]*Use \/healthz\./);
  assert.deepEqual(item.comments, ['Use /healthz.']);

  assert.deepEqual(await local.claim('health', 'factory'), { ok: true });
  assert.deepEqual(await local.claim('health', 'factory'), { ok: true }, 'claiming twice is safe');
  await assert.rejects(local.claim('health', 'other'), /already running on factory/);
  assert.deepEqual(await local.list(), [], 'a claimed item is nobody else\'s to start');
  await local.release('health');
  assert.equal((await local.list()).length, 1);

  await local.section('health', 'Lane', 'standard');
  assert.match(await readFile(join(root, '.factory/items/health.md'), 'utf8'), /### Lane\n\nstandard\n/);
  await local.retitle('health', 'Add /healthz');
  assert.equal((await local.read('health')).title, 'Add /healthz');

  const child = await local.create('child', { title: 'Member one', body: 'First PR.', parent: 'health' });
  assert.equal(child.id, 'member-one');
  assert.deepEqual((await local.list()).map(i => i.id), ['health'], 'a stack member is not startable on its own');

  const typed = await local.create('task', { title: 'Fix the footer', body: '### Why\n\nIt overlaps.', type: 'bug' });
  assert.match(await readFile(join(root, `.factory/items/${typed.id}.md`), 'utf8'), /### Why\n\nIt overlaps\.\n\n### Type\n\nBug\n$/);
  assert.equal((await local.list()).find(i => i.id === typed.id)?.type, 'bug');
  await local.section(typed.id, 'Type', 'Chore');
  assert.equal((await local.read(typed.id)).type, 'chore', 'a changed type is read live');
  assert.equal((await local.read('health')).type, undefined);
  await local.create('task', { title: 'Old chore', body: 'Done.', type: 'chore' });
  await local.close('old-chore', 'Done.');
  assert.deepEqual(await local.types(), [{ id: typed.id, type: 'chore' }], 'closed and untyped items are left out');

  const { url } = await local.deliver('health-endpoint', 'main', 'Add /healthz', 'The change.');
  assert.deepEqual(await local.delivered(url), { state: 'open' });
  git('checkout', '-qb', 'health-endpoint');
  git('commit', '-qm', 'work', '--allow-empty');
  git('checkout', '-q', 'main');
  assert.deepEqual(await local.delivered(url), { state: 'open' }, 'unmerged work is not accepted');
  git('merge', '-q', 'health-endpoint');
  assert.deepEqual(await local.delivered(url), { state: 'accepted' });

  assert.deepEqual(await local.state('health'), { open: true });
  await local.close('health', 'Merged.');
  assert.deepEqual(await local.state('health'), { open: false });
  assert.equal(existsSync(join(root, '.factory/claims/health')), false, 'closing releases the claim');
  await assert.rejects(local.read('health'), /closed/);
  await assert.rejects(local.read('nope'), /No work item nope/);
});

test('local delivery recognises a GitHub squash merge without changing local main, but not another head or base', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tracker-squash-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main');
  git('commit', '-qm', 'base', '--allow-empty');
  git('remote', 'add', 'origin', 'git@github.com-personal:smudgy-g/cv-exe.git');
  git('checkout', '-qb', 'footer');
  git('commit', '-qm', 'task', '--allow-empty');
  const head = git('rev-parse', 'HEAD');
  const bin = join(root, 'bin');
  await mkdir(bin);
  const fake = join(bin, 'gh');
  await writeFile(fake, '#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify([{state:"MERGED",headRefOid:process.env.FAKE_HEAD,baseRefName:process.env.FAKE_BASE}]))\n');
  await chmod(fake, 0o755);
  const adapter = join(import.meta.dirname, '../trackers/local.mjs');

  const local = (fakeHead: string, fakeBase: string) => trackerClient(async (argv, stdin) =>
    execFileSync('node', [adapter, ...argv], { input: stdin, encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FACTORY_CHECKOUT: root, FACTORY_BASE: 'main',
        FAKE_HEAD: fakeHead, FAKE_BASE: fakeBase } }));

  const { url } = await local(head, 'main').deliver('footer', 'main', 'Footer', 'Tested');
  assert.deepEqual(await local(head, 'main').delivered(url), { state: 'accepted' });
  assert.deepEqual(await local('0'.repeat(40), 'main').delivered(url), { state: 'open' });
  assert.deepEqual(await local(head, 'staging').delivered(url), { state: 'open' });
  assert.equal(git('rev-parse', 'main') === head, false, 'local main was not advanced');
});

test('state belongs to one repo and one tracker', async t => {
  // config is a module singleton, so this checks the real checkout's owner file and puts it back.
  const { stateRoot, config } = await import('../src/config.ts');
  const { checkOwner } = await import('../src/runs.ts');
  const file = join(stateRoot, 'owner.json');
  const before = await readFile(file, 'utf8').catch(() => null);
  t.after(async () => { before === null ? await rm(file, { force: true }) : await writeFile(file, before); });

  await rm(file, { force: true });
  await checkOwner();
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { repo: config.repo, tracker: config.tracker.command.join(' ') });
  await checkOwner();

  await writeFile(file, JSON.stringify({ repo: 'other/repo', tracker: 'node trackers/github.mjs' }));
  await assert.rejects(checkOwner(), /belongs to other\/repo via node trackers\/github\.mjs/);
});

test('model switches are read from the project at each call without restarting the board', async t => {
  const { projectRoot, config, currentModels, setModel } = await import('../src/config.ts');
  const file = join(projectRoot, '.factory/config.json');
  const original = await readFile(file, 'utf8');
  t.after(() => writeFile(file, original));
  assert.equal(currentModels().planner, undefined);
  await setModel('planner', 'anthropic/claude-sonnet-5-5');
  assert.equal(currentModels().planner, 'anthropic/claude-sonnet-5-5');
  assert.equal(config.base, 'main', 'other settings remain pinned for the board lifetime');
  await writeFile(file, JSON.stringify({ ...JSON.parse(original), models: { planner: 'openai-codex/gpt-6.2-sol' } }));
  assert.equal(currentModels().planner, 'openai-codex/gpt-6.2-sol');
  await writeFile(file, JSON.stringify({ ...JSON.parse(original), models: {
    coder: { primary: 'provider/first', fallbacks: ['other/second'] },
  } }));
  assert.deepEqual(currentModels().coder, {
    primary: 'provider/first', fallbacks: ['other/second'], on: ['usage-limit', 'rate-limit', 'unavailable'],
  });
  await setModel('coder', 'provider/third');
  assert.deepEqual(currentModels().coder, {
    primary: 'provider/third', fallbacks: ['other/second'], on: ['usage-limit', 'rate-limit', 'unavailable'],
  });
  await assert.rejects(setModel('other' as 'planner', 'x'));
});

test('only "all" and item run ids can be paused', async () => {
  const { setPaused, paused } = await import('../src/ops.ts');
  const { runIdFor } = await import('../src/runs.ts');
  const id = runIdFor('basket-discount');
  await setPaused(id, true);
  assert.equal(await paused(id), true);
  await setPaused(id, false);
  assert.equal(await paused(id), false);
  await assert.rejects(setPaused('../escape', true), /Can't pause/);
});
