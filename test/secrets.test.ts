import './workflow-profile.ts';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { stateRoot } from '../src/config.ts';
import type { Run } from '../src/credential-store.ts';
import { secretCommand, secretStatus } from '../src/sandbox.ts';
import { listSecrets, readSecret, removeSecret, setSecret, setupSecrets } from '../src/secrets.ts';

const declared = { hosts: ['api.supabase.co'], sandboxes: ['item' as const] };
const service = `flowline-${basename(stateRoot)}`;
const settings = join(stateRoot, 'secrets.json');
const fallback = join(stateRoot, 'secrets.env');
const mode = async (file: string) => (await stat(file)).mode & 0o777;
const recorded = async () => JSON.parse(await readFile(settings, 'utf8'));

function capture(t: { after(fn: () => void): void }) {
  const said: string[] = [];
  const log = console.log;
  console.log = (...parts: unknown[]) => said.push(parts.join(' '));
  t.after(() => { console.log = log; });

  return said;
}

test('set puts the typed value in the store found here and records its lookup command; rm takes both back', async t => {
  const kept = new Map<string, string>();
  const ran: string[][] = [];

  const libsecret: Run = async (command, input) => {
    ran.push(command);

    if (command[0] !== 'secret-tool') return { ok: false, stdout: '' };

    const account = command.at(-1)!;

    if (command[1] === 'search') return { ok: true, stdout: '' };

    if (command[1] === 'store') {
      kept.set(account, input!);

      return { ok: true, stdout: '' };
    }

    if (command[1] === 'clear') return { ok: kept.delete(account), stdout: '' };

    const value = kept.get(account);

    return { ok: value !== undefined, stdout: value === undefined ? '' : `${value}\n` };
  };

  const said = capture(t);
  await setSecret('SUPABASE_KEY', declared, async () => 'sb-typed-value', libsecret);

  assert.equal(kept.get('SUPABASE_KEY'), 'sb-typed-value');
  assert.deepEqual(await recorded(), { SUPABASE_KEY: ['secret-tool', 'lookup', 'service', service, 'account', 'SUPABASE_KEY'] });
  assert.deepEqual(secretCommand('SUPABASE_KEY'), ['secret-tool', 'lookup', 'service', service, 'account', 'SUPABASE_KEY']);
  assert.equal(await mode(settings), 0o600);
  assert.ok(!ran.some(command => command.some(part => part.includes('sb-typed-value'))), 'the value is never an argument');
  assert.match(said.join('\n'), /✓ SUPABASE_KEY: stored in libsecret, looked up with `secret-tool lookup/);
  assert.ok(ran.some(command => command[1] === 'lookup'), 'what was stored is read back before it is recorded');

  const listed = capture(t);
  const status = async (names: string[]) => names.map(name => ({ name, command: secretCommand(name), resolved: name === 'SUPABASE_KEY' }));

  assert.deepEqual(await listSecrets({ SUPABASE_KEY: declared, STRIPE_KEY: declared }, status), ['STRIPE_KEY'], 'the ✗ names are what a caller has to ask about');
  assert.deepEqual(listed, [
    `  ✓ SUPABASE_KEY: secret-tool lookup service ${service} account SUPABASE_KEY`,
    `  ✗ STRIPE_KEY: ${fallback}`,
    'Run `flowline secret set <NAME>` for each ✗; until then its sandboxes refuse to start.',
  ]);

  await removeSecret('SUPABASE_KEY', declared, libsecret);
  assert.equal(kept.has('SUPABASE_KEY'), false);
  assert.deepEqual(await recorded(), {});
});

test('the setup step on a project that declares no secrets asks nothing and says so', async t => {
  const said = capture(t);
  await setupSecrets();

  assert.deepEqual(said, [
    'flowline setup secrets',
    'No project secrets declared: add them under "secrets" in .factory/config.json.',
    'This project declares no secrets, so there is nothing to store.',
  ]);
});

test('a secret the setup step stores leaves nothing outstanding, and a store that refuses keeps its name', async t => {
  const said = capture(t);
  const secrets = { SUPABASE_KEY: declared };
  const outstanding = async () => ['SUPABASE_KEY'];

  assert.deepEqual(await setupSecrets(secrets, outstanding, async () => {}, async () => true), []);
  assert.equal(said.at(-1), 'Every declared secret has a value on this machine.');

  const refuses = async () => { throw Error('1Password would not store SUPABASE_KEY; nothing was recorded.'); };

  assert.deepEqual(await setupSecrets(secrets, outstanding, refuses, async () => true), ['SUPABASE_KEY']);
  assert.equal(said.at(-1), 'Still without a value on this machine: SUPABASE_KEY. `flowline setup secrets` asks again.');

  assert.deepEqual(await setupSecrets(secrets, outstanding, async () => assert.fail('nothing is stored without a yes'), async () => false), ['SUPABASE_KEY']);
});

test('a store that gives back something other than what was stored keeps nothing', async t => {
  capture(t);
  const ran: string[][] = [];

  const mangling: Run = async command => {
    ran.push(command);

    return { ok: command[0] === 'secret-tool', stdout: command[1] === 'lookup' ? 'mangled\n' : '' };
  };

  await assert.rejects(setSecret('MANGLED_KEY', declared, async () => 'typed-value', mangling), /libsecret did not give MANGLED_KEY back as it was stored/);
  assert.deepEqual(ran.at(-1), ['secret-tool', 'clear', 'service', service, 'account', 'MANGLED_KEY'], 'the entry is removed again');
  assert.equal('MANGLED_KEY' in (await recorded()), false);
});

test('with no credential store the value goes to the gitignored file, which the helper reads back', async t => {
  const said = capture(t);
  const nothing: Run = async () => ({ ok: false, stdout: '' });

  await setSecret('FALLBACK_KEY', declared, async () => 'file-value', nothing);

  assert.equal(await readFile(fallback, 'utf8'), 'FALLBACK_KEY=file-value\n');
  assert.equal(await mode(fallback), 0o600);
  assert.match(said.join('\n'), /! No credential store here: tried 1Password, pass, libsecret/);
  assert.match(said.join('\n'), new RegExp(`✓ FALLBACK_KEY: written to ${fallback}`));
  assert.deepEqual(await secretStatus(['FALLBACK_KEY']), [{ name: 'FALLBACK_KEY', command: secretCommand('FALLBACK_KEY'), resolved: true }]);

  await setSecret('FALLBACK_KEY', declared, async () => 'second-value', nothing);
  assert.equal(await readFile(fallback, 'utf8'), 'FALLBACK_KEY=second-value\n', 'one entry per secret, not a growing file');

  await removeSecret('FALLBACK_KEY', declared, nothing);
  assert.equal(await readFile(fallback, 'utf8'), '\n');
  assert.deepEqual((await secretStatus(['FALLBACK_KEY']))[0].resolved, false);
});

test('an undeclared name is stored, with a warning that no sandbox will be given it', async t => {
  const said = capture(t);
  await setSecret('UNDECLARED_KEY', undefined, async () => 'value', async () => ({ ok: false, stdout: '' }));

  assert.match(said.join('\n'), /! UNDECLARED_KEY is not declared in \.factory\/config\.json/);
  await removeSecret('UNDECLARED_KEY', undefined, async () => ({ ok: false, stdout: '' }));
});

test('the value is typed, never shown, and nothing is stored when nothing is typed', async t => {
  capture(t);
  const input = new PassThrough();
  const shown: string[] = [];
  const output = new PassThrough();
  output.on('data', chunk => shown.push(String(chunk)));

  const typed = readSecret('Value for SUPABASE_KEY (not shown): ', input, output);
  input.write('  sb-typed-value  \n');

  assert.equal(await typed, 'sb-typed-value');
  assert.ok(shown.join('').includes('Value for SUPABASE_KEY (not shown): '), 'the prompt is shown');
  assert.ok(!shown.join('').includes('sb-typed-value'), 'what is typed is never echoed');
  await assert.rejects(setSecret('EMPTY_KEY', declared, async () => '', async () => ({ ok: false, stdout: '' })), /Nothing typed/);
  assert.equal('EMPTY_KEY' in (await recorded()), false);
});
