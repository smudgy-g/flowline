import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { credentialStores, detectStore, type Run } from '../src/credential-store.ts';

const stores = (name = 'SUPABASE_KEY', hosts = ['api.supabase.co'], vault?: string) =>
  credentialStores('flowline-shop-ab12cd34', name, hosts, vault);

const refuse: Run = async () => ({ ok: false, stdout: '' });

test('the stores are tried in one order, and the GitHub CLI only for a secret that is a GitHub token', () => {
  assert.deepEqual(stores().map(s => s.id), ['1Password', 'pass', 'libsecret', 'macOS keychain', 'PowerShell SecretManagement']);
  assert.deepEqual(stores('GH_TOKEN', ['api.github.com', 'github.com']).map(s => s.id),
    ['1Password', 'pass', 'GitHub CLI', 'libsecret', 'macOS keychain', 'PowerShell SecretManagement']);
  assert.deepEqual(stores('GH_TOKEN', ['api.github.com', 'api.stripe.com']).map(s => s.id), stores().map(s => s.id), 'one host off GitHub, and gh cannot be the source');
  assert.deepEqual(stores('GH_TOKEN', []).map(s => s.id), stores().map(s => s.id));
  assert.throws(() => stores('lower'), /upper case, digits and underscores/);
  assert.throws(() => credentialStores('flowline shop', 'KEY', []), /Invalid credential-store namespace/);
  assert.throws(() => stores('KEY', [], "Priv'ate"), /Invalid 1Password vault/);
});

test('each store has a lookup command that prints the value and nothing else, with no quote for sbx to mangle', () => {
  assert.deepEqual(stores().map(s => s.lookup), [
    ['op', 'read', '--no-newline', 'op://Private/flowline-shop-ab12cd34-SUPABASE_KEY/password'],
    ['pass', 'show', 'flowline-shop-ab12cd34/SUPABASE_KEY'],
    ['secret-tool', 'lookup', 'service', 'flowline-shop-ab12cd34', 'account', 'SUPABASE_KEY'],
    ['security', 'find-generic-password', '-w', '-s', 'flowline-shop-ab12cd34', '-a', 'SUPABASE_KEY'],
    ['pwsh', '-NoProfile', '-NonInteractive', '-Command', '[Console]::Out.Write((Get-Secret -Name flowline-shop-ab12cd34-SUPABASE_KEY -AsPlainText -ErrorAction Stop))'],
  ]);
  assert.deepEqual(stores('GH_TOKEN', ['github.com'])[2].lookup, ['gh', 'auth', 'token']);
  assert.deepEqual(stores('KEY', [], 'Team Vault')[0].lookup.at(-1), 'op://Team Vault/flowline-shop-ab12cd34-KEY/password');

  for (const store of [...stores(), ...stores('GH_TOKEN', ['github.com'])])
    for (const part of [...store.lookup, ...(store.forget ?? [])])
      assert.ok(!/['"]/.test(part), `${store.id}: ${part} would be refused by projectSecretArgs`);
});

test('the first store that answers its probe wins, and no answer means the gitignored file', async () => {
  const tried: string[][] = [];

  const record = (ok: (command: string[]) => boolean): Run => async command => {
    tried.push(command);

    return { ok: ok(command), stdout: '' };
  };

  assert.equal((await detectStore(stores(), record(() => true)))?.id, '1Password', 'tried first, so it wins');
  assert.deepEqual(tried, [['op', 'whoami']]);

  tried.length = 0;
  assert.equal((await detectStore(stores(), record(c => c[0] !== 'op')))?.id, 'pass');
  assert.equal((await detectStore(stores(), record(c => c[0] === 'secret-tool')))?.id, 'libsecret');
  assert.equal((await detectStore(stores('GH_TOKEN', ['github.com']), record(c => c[0] === 'gh' || c[0] === 'secret-tool')))?.id, 'GitHub CLI');
  assert.equal((await detectStore(stores(), record(c => c[0] === 'pwsh')))?.id, 'PowerShell SecretManagement');

  tried.length = 0;
  assert.equal(await detectStore(stores(), record(() => false)), undefined, 'nothing found: the caller falls back to secrets.env');
  assert.deepEqual(tried, stores().map(s => s.probe), 'every candidate is tried, in order');
});

test('a value is handed to its store without ever being an argument', async () => {
  const given: { command: string[]; input?: string }[] = [];

  const capture: Run = async (command, input) => {
    given.push({ command, input });

    return { ok: true, stdout: '' };
  };

  for (const store of stores().filter(s => s.id !== '1Password')) await store.save!('pa$$ "w\\ord', capture);

  assert.deepEqual(given.map(g => g.command), [
    ['pass', 'insert', '--multiline', '--force', 'flowline-shop-ab12cd34/SUPABASE_KEY'],
    ['secret-tool', 'store', '--label=flowline-shop-ab12cd34-SUPABASE_KEY', 'service', 'flowline-shop-ab12cd34', 'account', 'SUPABASE_KEY'],
    ['security', '-i'],
    ['pwsh', '-NoProfile', '-NonInteractive', '-Command', 'Set-Secret -Name flowline-shop-ab12cd34-SUPABASE_KEY -Secret ([Console]::In.ReadToEnd())'],
  ]);
  assert.deepEqual(given.map(g => g.input), [
    'pa$$ "w\\ord',
    'pa$$ "w\\ord',
    'add-generic-password -U -s flowline-shop-ab12cd34 -a SUPABASE_KEY -w "pa$$ \\"w\\\\ord"\n',
    'pa$$ "w\\ord',
  ], 'the keychain line quotes the value; the rest take it raw');

  for (const { command, input } of given)
    assert.ok(!command.some(part => part.includes('pa$$')), `${command[0]} took the value on stdin`);

  await assert.rejects(stores()[3].save!('two\nlines', capture), /newline/);

  let written = '';
  let template = '';

  const op: Run = async command => {
    given.push({ command });
    template = command[4].replace('--template=', '');
    written = await readFile(template, 'utf8');

    return { ok: true, stdout: '' };
  };

  assert.equal(await stores()[0].save!('op-value', op), true);
  assert.deepEqual(given.at(-1)!.command.slice(0, 4), ['op', 'item', 'create', '--vault=Private']);
  assert.match(given.at(-1)!.command[4], /^--template=.*item\.json$/);
  assert.ok(!existsSync(template), 'the template holding the value is removed again');
  assert.deepEqual(JSON.parse(written), {
    title: 'flowline-shop-ab12cd34-SUPABASE_KEY',
    category: 'PASSWORD',
    fields: [{ id: 'password', type: 'CONCEALED', value: 'op-value' }],
  });
});
