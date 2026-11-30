import assert from 'node:assert/strict';
import test from 'node:test';
import './workflow-profile.ts';
import { merge, mergeAcceptance, stage, tryProposal } from '../src/sandbox-setup.ts';

const profile = {
  base: 'main', paths: { tests: ['test/**'] },
  sandbox: { kit: 'shell', cpus: 2, memory: '2g', allowlist: [], maxConcurrent: 1 },
  commands: { changedCode: ['**/*'], setup: [], gates: [['echo', 'placeholder']], env: { CI: 'true' } },
};

const good = { setup: [['bash', '.factory/sandbox-setup.sh']], check: [['lint']], gates: [['test']], env: { PATH: '/home/agent/node/bin:/usr/bin' }, allowlist: ['registry.npmjs.org'], notes: 'pnpm' };

test('a proposal is merged into the config, and a bad one says what is wrong', () => {
  const merged = merge(profile, JSON.stringify(good));
  assert.ok('profile' in merged);
  assert.deepEqual(merged.profile.sandbox.allowlist, ['registry.npmjs.org']);
  assert.deepEqual(merged.profile.commands.gates, [['test']]);
  assert.equal(merged.profile.commands.changedCode[0], '**/*', 'settings the proposal does not name are kept');
  assert.match((merge(profile, '') as { error: string }).error, /not JSON/);
  assert.match((merge(profile, JSON.stringify({ ...good, allowlist: ['https://*.npmjs.org'] })) as { error: string }).error, /sandbox\.allowlist/);
  assert.match((merge(profile, JSON.stringify({ ...good, gates: 'npm test' })) as { error: string }).error, /commands\.gates/);
});

test('a try runs setup, check and gates in order in a fresh sandbox, and reports blocked hosts and stray files', async () => {
  const merged = merge(profile, JSON.stringify(good)) as { profile: Record<string, any> };
  const calls: string[] = [];

  const fake = (fail: string) => ({
    create: async (item: string) => { calls.push(`create ${item}`); },
    remove: async (item: string) => { calls.push(`remove ${item}`); },
    blocked: async () => ['files.pythonhosted.org'],
    exec: async (_: string, argv: string[], o: { env?: Record<string, string> }) => {
      calls.push(`${argv.join(' ')} PATH=${o.env?.PATH}`);
      return { code: argv[0] === fail ? 1 : 0, output: 'curl: 403' };
    },
  });

  const failed = await tryProposal('/w/setup-1', merged.profile, async () => [], fake('lint'));
  assert.match(failed, /`lint` failed \(exit 1\):\ncurl: 403\n\nThe sandbox blocked these hosts: files.pythonhosted.org/);
  assert.deepEqual(calls, ['remove setup-1', 'create setup-1', 'bash .factory/sandbox-setup.sh PATH=/home/agent/node/bin:/usr/bin', 'lint PATH=/home/agent/node/bin:/usr/bin', 'remove setup-1']);

  assert.match(await tryProposal('/w/setup-1', merged.profile, async () => ['.pnpm-store/x'], fake('')), /left files in the repository.*\.pnpm-store\/x/);
  assert.equal(await tryProposal('/w/setup-1', merged.profile, async () => [], fake('')), '');
});

test('acceptance adds its staging hosts to the allowlist and gets an assets directory', () => {
  const withHosts = { ...profile, sandbox: { ...profile.sandbox, allowlist: ['nodejs.org'] } };
  const merged = mergeAcceptance(withHosts, JSON.stringify({ allowlist: ['nodejs.org', 'mcr.microsoft.com'], notes: 'n' }));
  assert.ok('profile' in merged);
  assert.deepEqual(merged.profile.sandbox.allowlist, ['nodejs.org', 'mcr.microsoft.com']);
  assert.equal(merged.profile.acceptance.assets, '.factory/assets');
  const own = mergeAcceptance({ ...withHosts, acceptance: { assets: '/srv/assets' } }, JSON.stringify({ allowlist: [] }));
  assert.equal((own as { profile: Record<string, any> }).profile.acceptance.assets, '/srv/assets', 'an existing assets directory is kept');
  assert.match((mergeAcceptance(profile, JSON.stringify({ allowlist: ['*.mcr.microsoft.com'] })) as { error: string }).error, /sandbox\.allowlist/);
  assert.match((mergeAcceptance(profile, '{}') as { error: string }).error, /allowlist must be a list/);
});

test('staging runs stage.sh with network and the assets directory mounted writable as $ASSETS', async () => {
  const calls: unknown[][] = [];

  const client = {
    create: async (...a: unknown[]) => { calls.push(['create', ...a]); },
    remove: async (item: string) => { calls.push(['remove', item]); },
    blocked: async () => [],
    exec: async (_: string, argv: string[], o: { env?: Record<string, string> }) => { calls.push([argv.join(' '), o.env?.ASSETS]); return { code: 0, output: '' }; },
  };

  assert.equal(await stage('/w/assets-1', '/state/cache/assets-x', profile, client), '');
  assert.deepEqual(calls, [['remove', 'assets-1'], ['create', 'assets-1', '/w/assets-1', false, [], ['/state/cache/assets-x']],
    ['bash .factory/acceptance/stage.sh', '/state/cache/assets-x'], ['remove', 'assets-1']]);
});
