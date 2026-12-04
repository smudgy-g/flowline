import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import './workflow-profile.ts';
import { projectRoot, stateRoot } from '../src/config.ts';
import { overlayFactory } from '../src/ops.ts';
import { blockedHosts, changesSummary, docsSummary, excerpt, merge, mergeAcceptance, setupDocs, setupSandbox, stage, tryProposal } from '../src/sandbox-setup.ts';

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

test('setup docs: the agent may write only the two docs, a bad catalog is retried, and nothing is written until you agree', async (t) => {
  const catalog = '- name: http client\n  path: src/lib/http.ts\n  use: every outbound call\n';
  const config = await readFile(join(projectRoot, '.factory/config.json'), 'utf8');
  const prompts: string[] = [];
  const scopes: string[][] = [];
  let replies: string[] = [];

  // A fake setup checkout: each agent call writes its catalog reply, context.md and a stray file.
  const checkout = (async (work: any, files: string[] = []) => {
    scopes.push(files);
    const dir = await mkdtemp(join(tmpdir(), 'docs-setup-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await mkdir(join(dir, '.factory/docs'), { recursive: true });

    return work(dir, {
      ask: async (prompt: string) => {
        prompts.push(prompt);
        await writeFile(join(dir, '.factory/docs/primitives.yaml'), replies.shift()!);
        await writeFile(join(dir, '.factory/docs/context.md'), '- basket: an order\n');
        await writeFile(join(dir, 'stray.ts'), 'never copied');
        return '';
      },
      untracked: async () => [],
      archive: async () => '',
    });
  }) as any;

  replies = ['- name: no use\n', catalog];
  await setupDocs({ checkout, confirm: async () => false });
  assert.deepEqual(scopes[0], ['.factory/docs/primitives.yaml', '.factory/docs/context.md'], 'the agent may write only these');
  assert.match(prompts[1], /Your last proposal failed:[\s\S]*primitives\.yaml is invalid/);
  assert.ok(!existsSync(join(projectRoot, '.factory/docs')), 'declined: nothing written');
  assert.equal(await readFile(join(stateRoot, 'docs-setup/.factory/docs/primitives.yaml'), 'utf8'), catalog, 'kept under the state dir');

  replies = [catalog];
  await setupDocs({ checkout, confirm: async () => true });
  assert.equal(await readFile(join(projectRoot, '.factory/docs/primitives.yaml'), 'utf8'), catalog);
  assert.equal(await readFile(join(projectRoot, '.factory/docs/context.md'), 'utf8'), '- basket: an order\n');
  assert.ok(!existsSync(join(projectRoot, 'stray.ts')));
  assert.equal(await readFile(join(projectRoot, '.factory/config.json'), 'utf8'), config, 'config.json untouched');
});

test('a docs proposal is shown as catalog names and paths, and context.md headings with their terms', () => {
  const catalog = '- name: http client\n  path: src/lib/http.ts\n  use: every outbound call\n- name: db\n  path: src/db/index.ts\n  use: queries\n';
  const context = '# Terms\n\n## Orders\n\n- basket: an order before checkout\n- order: a paid basket\n\n## Payments\n\n- capture: taking the money\n';
  assert.equal(docsSummary(catalog, context), [
    '.factory/docs/primitives.yaml: 2 entries',
    '  http client  → src/lib/http.ts',
    '  db           → src/db/index.ts',
    '.factory/docs/context.md: 3 terms',
    '  Orders    2 terms',
    '  Payments  1 term',
  ].join('\n'));
  assert.equal(docsSummary('', '- basket: an order\n'), '.factory/docs/primitives.yaml: 0 entries\n.factory/docs/context.md: 1 term');
});

test('a sandbox proposal is shown as its commands, PATH, hosts and files, not the script', () => {
  assert.equal(changesSummary({ sandbox: { allowlist: good.allowlist }, commands: good }, ['.factory/sandbox-setup.sh'], 'pnpm'), [
    'setup      bash .factory/sandbox-setup.sh',
    'check      lint',
    'gates      test',
    'PATH       /home/agent/node/bin:/usr/bin',
    'allowlist  registry.npmjs.org',
    'writes     .factory/sandbox-setup.sh, .factory/config.json',
    '',
    'pnpm',
  ].join('\n'));
});

test("a setup checkout gets this checkout's unpushed .factory/ setup, committed so only the agent's files are untracked", async t => {
  const root = await mkdtemp(join(tmpdir(), 'factory-overlay-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [local, dir] = [join(root, 'local'), join(root, 'setup')];
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf8' });
  await mkdir(join(dir, '.factory'), { recursive: true });
  git('init', '-qb', 'main');
  await writeFile(join(dir, '.factory/config.json'), '{}\n');
  git('add', '-A');
  git('commit', '-qm', 'base');

  for (const f of ['acceptance/stage.sh', 'assets/node.tar', 'claims/7', 'items/7.md'])
    await mkdir(join(local, '.factory', f, '..'), { recursive: true });
  await writeFile(join(local, '.factory/config.json'), JSON.stringify({ commands: { setup: [['bash', '.factory/sandbox-setup.sh'], ['bash', '.factory/assets/x.sh']] } }));
  for (const f of ['sandbox-setup.sh', 'acceptance/stage.sh', 'assets/node.tar', 'assets/x.sh', 'claims/7', 'items/7.md'])
    await writeFile(join(local, '.factory', f), 'node 24.14\n');

  assert.deepEqual((await overlayFactory(local, dir)).sort(), ['acceptance/stage.sh', 'config.json', 'sandbox-setup.sh']);
  assert.equal(await readFile(join(dir, '.factory/sandbox-setup.sh'), 'utf8'), 'node 24.14\n');
  for (const d of ['assets', 'claims', 'items']) assert.ok(!existsSync(join(dir, '.factory', d)), `${d} is not copied`);
  assert.deepEqual(await overlayFactory(local, dir), [], 'nothing to say when nothing differs');

  await writeFile(join(dir, '.factory/acceptance/run.sh'), 'agent\n');
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), '?? .factory/acceptance/run.sh\n', 'only what the agent wrote is untracked');
});

test('a failure is summarised by its error lines, not the Node version a crash ends on', () => {
  const crash = [
    'node:internal/modules/cjs/loader:1228', '  throw err;', '  ^', '',
    "Error: Cannot find module '/home/agent/work/node_modules/pnpm/bin/pnpm.cjs'",
    '    at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)', '    at node:internal/main/run_main_module:28:49 {',
    "  code: 'MODULE_NOT_FOUND',", '  requireStack: []', '}', '', 'Node.js v24.14.0',
  ].join('\n');

  assert.deepEqual(excerpt(crash), ["Error: Cannot find module '/home/agent/work/node_modules/pnpm/bin/pnpm.cjs'"]);
  assert.deepEqual(excerpt('a\nb\nc\nd\ne\n\nNode.js v24.14.0\n'), ['b', 'c', 'd', 'e'], 'no error lines: the last few');
  assert.deepEqual(excerpt('[30:30:1204/102220.084491:ERROR:dbus/object_proxy.cc:573] Failed to call method\nrm: cannot remove \'x\': Permission denied\n'), ["rm: cannot remove 'x': Permission denied"], 'Chromium log lines are dropped');
});

test('only bare hostnames not yet allowed are taken from a blocked-host failure', () => {
  const failure = '`pull` failed (exit 1):\nx\n\nThe sandbox blocked these hosts: westeurope.data.mcr.microsoft.com, 10.0.0.1, nodejs.org';
  assert.deepEqual(blockedHosts(failure, { sandbox: { allowlist: ['nodejs.org'] } }), ['westeurope.data.mcr.microsoft.com']);
  assert.deepEqual(blockedHosts('`x` failed (exit 1):\nno', {}), []);
});

test('setup sandbox allows blocked hosts itself and tries again without the agent, at most three times', async (t) => {
  let asks = 0;
  let execs = 0;
  let full = '';

  const checkout = (async (work: any) => {
    const dir = await mkdtemp(join(tmpdir(), 'sandbox-setup-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await mkdir(join(dir, '.factory'), { recursive: true });

    return work(dir, {
      ask: async () => {
        asks++;
        await writeFile(join(dir, '.factory/sandbox-setup.sh'), 'true\n');
        await writeFile(join(dir, '.factory/sandbox-proposal.json'), JSON.stringify(good));
        return '';
      },
      untracked: async () => [],
      archive: async () => '',
    });
  }) as any;

  // The first command fails while `failing` says so; each failure is blocked from `hosts(n)`.
  const client = (failing: () => boolean, hosts: (n: number) => string[]) => ({
    create: async () => {}, remove: async () => {},
    blocked: async () => hosts(execs),
    exec: async () => { execs++;

 return { code: failing() ? 1 : 0, output: 'curl: (6) Could not resolve host' }; },
  });

  const confirm = async (_: string, text: string) => { full = text; return false; };

  await setupSandbox({ checkout, confirm, client: client(() => execs === 1, () => ['westeurope.data.mcr.microsoft.com', '10.0.0.1']) });
  assert.equal(asks, 1, 'the agent was not asked again');
  assert.match(full, /"allowlist": \[\n\s+"registry\.npmjs\.org",\n\s+"westeurope\.data\.mcr\.microsoft\.com"\n/, 'shown for approval');
  assert.ok(!full.includes('10.0.0.1'));

  asks = execs = 0;
  full = '';
  await setupSandbox({ checkout, confirm, client: client(() => true, (n) => [`h${n}.example.com`]) });
  process.exitCode = 0;
  assert.equal(asks, 3, 'after three hosts, tries count again');
  assert.equal(execs, 6);
  assert.equal(full, '', 'nothing offered');
  assert.deepEqual(JSON.parse(await readFile(join(stateRoot, 'sandbox-setup/.factory/sandbox-proposal.json'), 'utf8')).allowlist, ['registry.npmjs.org']);
});
