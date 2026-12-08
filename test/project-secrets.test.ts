import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import './workflow-profile.ts';
import { Config } from '../src/config.ts';
import { projectSecretArgs, projectSecrets, secretCommand, secretPlaceholder, secretStatus } from '../src/sandbox.ts';

const helper = resolve(import.meta.dirname, '../scripts/flowline-secret.mjs');

const profile = (secrets: unknown) => ({
  paths: { tests: ['test/**'] },
  sandbox: { kit: 'docker.io/sbx/shell:1.0.3', cpus: 2, memory: '2g', maxConcurrent: 1 },
  commands: { changedCode: ['**/*'], gates: [['true']] },
  secrets,
});

test('a declared secret names its hosts, and goes to the item and gates sandboxes unless it says otherwise', () => {
  const parsed = Config.parse(profile({
    SUPABASE_KEY: { hosts: ['api.supabase.co'] },
    STRIPE_KEY: { hosts: ['api.stripe.com'], header: 'X-Stripe-Key', sandboxes: ['item'] },
  }));

  assert.deepEqual(parsed.secrets.SUPABASE_KEY, { hosts: ['api.supabase.co'], sandboxes: ['item', 'gates'] });
  assert.deepEqual(parsed.secrets.STRIPE_KEY.sandboxes, ['item']);
  assert.deepEqual(Config.parse(profile(undefined)).secrets, {});
  assert.throws(() => Config.parse(profile({ 'lower-case': { hosts: ['api.stripe.com'] } })), /Invalid/);
  assert.throws(() => Config.parse(profile({ KEY: { hosts: ['https://api.stripe.com'] } })), /Invalid/);
  assert.throws(() => Config.parse(profile({ KEY: { hosts: [] } })), /Too small/);
  assert.throws(() => Config.parse(profile({ KEY: { hosts: ['api.stripe.com'], command: ['op', 'read'] } })), /Unrecognized key/);
  assert.throws(() => Config.parse(profile({ KEY: { hosts: ['api.stripe.com'], sandboxes: ['acceptance'] } })), /Invalid option/);
});

test('this machine supplies the value: a recorded lookup command, else the fallback file read by the helper', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'flowline-secrets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  assert.deepEqual(secretCommand('SUPABASE_KEY', dir), [process.execPath, helper, `${dir}/secrets.env`, 'SUPABASE_KEY']);
  await writeFile(`${dir}/secrets.json`, JSON.stringify({ SUPABASE_KEY: ['op', 'read', 'op://Private/supabase/credential'] }));
  assert.deepEqual(secretCommand('SUPABASE_KEY', dir), ['op', 'read', 'op://Private/supabase/credential']);
  assert.deepEqual(secretCommand('STRIPE_KEY', dir), [process.execPath, helper, `${dir}/secrets.env`, 'STRIPE_KEY']);
});

test('the helper prints one value from the fallback file and fails when there is none', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'flowline-secrets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = `${dir}/secrets.env`;
  const read = (name: string) => execFileSync(process.execPath, [helper, file, name], { encoding: 'utf8' });
  await writeFile(file, ['# a comment', '', 'SUPABASE_KEY=sb-secret=with=equals', 'SUPABASE_KEY=later', 'EMPTY='].join('\n'));

  assert.equal(read('SUPABASE_KEY'), 'sb-secret=with=equals');
  assert.equal(read('EMPTY'), '');
  assert.throws(() => read('STRIPE_KEY'), /No value for STRIPE_KEY/);
  assert.throws(() => execFileSync(process.execPath, [helper, `${dir}/absent.env`, 'SUPABASE_KEY'], { encoding: 'utf8' }), /No secret file/);
  assert.throws(() => execFileSync(process.execPath, [helper, file], { encoding: 'utf8' }), /Usage/);
});

test('a declaration and its command become one sandbox-scoped sbx secret', () => {
  const args = projectSecretArgs('fx-42-test', 'SUPABASE_KEY', { hosts: ['api.supabase.co', 'db.supabase.co'] }, ['op', 'read', 'op://Private/supabase/credential']);

  assert.deepEqual(args, [
    'secret', 'set-custom', '--sandbox', 'fx-42-test',
    '--host', 'api.supabase.co', '--host', 'db.supabase.co',
    '--env', 'SUPABASE_KEY',
    '--placeholder', secretPlaceholder('fx-42-test', 'SUPABASE_KEY'),
    '--command', "'op' 'read' 'op://Private/supabase/credential'",
    '--refresh', '15m',
  ]);
  assert.match(secretPlaceholder('fx-42-test', 'SUPABASE_KEY'), /^flowline-[0-9a-f]{40}$/);
  assert.notEqual(secretPlaceholder('fx-42-test-gates', 'SUPABASE_KEY'), secretPlaceholder('fx-42-test', 'SUPABASE_KEY'));
  assert.deepEqual(projectSecretArgs('fx-42-test', 'STRIPE_KEY', { hosts: ['api.stripe.com'], header: 'X-Stripe-Key' }, ['true']).slice(-6),
    ['--header', 'X-Stripe-Key', '--command', "'true'", '--refresh', '15m']);
  assert.ok(!args.includes('--header'));
  assert.throws(() => projectSecretArgs('fx-42-test', 'stripe_key', { hosts: ['api.stripe.com'] }, ['true']), /Invalid project secret/);
  assert.throws(() => projectSecretArgs('fx-42-test', 'STRIPE_KEY', { hosts: ['api.stripe.com'] }, ['sh', "-c 'id'"]), /Invalid project secret/);
  assert.throws(() => projectSecretArgs('fx-42-test', 'STRIPE_KEY', { hosts: ['api.stripe.com'] }, ['sh', '-c "id"']), /Invalid project secret/);
});

test('a secret resolves here when its command succeeds or the fallback file holds it', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'flowline-secrets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(`${dir}/secrets.json`, JSON.stringify({ WORKING_KEY: ['true'], BROKEN_KEY: ['false'] }));
  await writeFile(`${dir}/secrets.env`, 'FILE_KEY=sb-secret\n');

  const status = await secretStatus(['WORKING_KEY', 'BROKEN_KEY', 'FILE_KEY', 'ABSENT_KEY'], undefined, dir);

  assert.deepEqual(status.map(s => [s.name, s.resolved]), [['WORKING_KEY', true], ['BROKEN_KEY', false], ['FILE_KEY', true], ['ABSENT_KEY', false]]);
  assert.deepEqual(status[0].command, ['true']);
  assert.deepEqual(status[2].command, [process.execPath, helper, `${dir}/secrets.env`, 'FILE_KEY']);

  const asked: string[][] = [];
  const faked = await secretStatus(['WORKING_KEY'], async c => { asked.push(c); return true; }, dir);
  assert.deepEqual(asked, [['true']]);
  assert.deepEqual(faked, [{ name: 'WORKING_KEY', command: ['true'], resolved: true }]);
});

test('a sandbox is given the secrets that name it, and an unresolved one stops it with the command to fix it', async () => {
  const { secrets } = Config.parse(profile({
    SUPABASE_KEY: { hosts: ['api.supabase.co'] },
    STRIPE_KEY: { hosts: ['api.stripe.com'], header: 'X-Stripe-Key', sandboxes: ['item', 'tester'] },
  }));

  const asked: string[][] = [];

  const resolves = async (names: string[]) => { asked.push(names); return names.map(name => ({ name, command: ['op', 'read', `op://${name}`], resolved: true })); };

  const gates = await projectSecrets('fx-42-test-gates', 'gates', secrets, resolves);

  assert.deepEqual(gates, [{
    hosts: ['api.supabase.co'],
    placeholder: secretPlaceholder('fx-42-test-gates', 'SUPABASE_KEY'),
    args: projectSecretArgs('fx-42-test-gates', 'SUPABASE_KEY', secrets.SUPABASE_KEY, ['op', 'read', 'op://SUPABASE_KEY']),
  }]);
  assert.deepEqual(asked, [['SUPABASE_KEY']]);
  assert.deepEqual((await projectSecrets('fx-42-test', 'item', secrets, resolves)).map(s => s.placeholder),
    ['SUPABASE_KEY', 'STRIPE_KEY'].map(name => secretPlaceholder('fx-42-test', name)));
  assert.deepEqual((await projectSecrets('fx-42-test-tester', 'tester', secrets, resolves)).map(s => s.hosts), [['api.stripe.com']]);
  assert.deepEqual(await projectSecrets('fx-42-test', 'item', {}, resolves), []);

  const broken = async (names: string[]) => names.map(name => ({ name, command: ['false'], resolved: name !== 'SUPABASE_KEY' }));

  await assert.rejects(projectSecrets('fx-42-test', 'item', secrets, broken),
    /declares the project secret SUPABASE_KEY, which this machine has no value for\. Run `flowline secret set SUPABASE_KEY`/);
  await assert.rejects(projectSecrets('fx-42-test-gates', 'gates', secrets, async names => names.map(name => ({ name, command: ['false'], resolved: false }))),
    /secret SUPABASE_KEY/);
});
