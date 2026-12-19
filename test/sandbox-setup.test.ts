import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import './workflow-profile.ts';
import { projectRoot, stateRoot } from '../src/config.ts';
import { overlayFactory } from '../src/ops.ts';
import { addSection, blockedHosts, changesSummary, docsSummary, excerpt, FLOWLINE_SECTION, instructionsFile, merge, mergeAcceptance, reportTemplate, setupDocs, setupFreshness, setupSandbox, stage, tryProposal, trySetup, withSection } from '../src/sandbox-setup.ts';
import { MissingSecrets } from '../src/sandbox.ts';
import { runSteps, type Step } from '../src/setup.ts';

const profile = {
  base: 'main', paths: { tests: ['test/**'] },
  sandbox: { kit: 'docker.io/sbx/shell:1.0.3', cpus: 2, memory: '2g', allowlist: [], maxConcurrent: 1 },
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
  assert.deepEqual(calls, [['remove', 'assets-1'], ['create', 'assets-1', '/w/assets-1', 'docker.io/sbx/shell:1.0.3', false, [], ['/state/cache/assets-x'], undefined, [], [], []],
    ['bash .factory/acceptance/stage.sh', '/state/cache/assets-x'], ['remove', 'assets-1']]);
});

const catalog = 'version: 1\ngroups:\n  - id: net\n    name: Networking\nprimitives:\n  - id: http-client\n    group: net\n    name: http client\n    summary: every outbound call\n    code: [src/lib/http/]\n    adrs: []\n';

const glossary = 'version: 1\nterms:\n  - id: basket\n    term: Basket\n    meaning: an order\n    adrs: []\n';

// A fake setup checkout (holding `existing`): each agent call writes its catalog reply, a glossary (the next of
// `glossaries`, else a valid one), a stray file and, when its scope allows, AGENTS.md; `untracked` lists the files named
// in `left`.
function docsCheckout(t: any, replies: string[], existing: Record<string, string> = {}, left: string[] = [], glossaries: string[] = []) {
  const seen = { prompts: [] as string[], scopes: [] as string[][], dirs: [] as string[] };

  const checkout = (async (work: any) => {
    const dir = await mkdtemp(join(tmpdir(), 'docs-setup-'));
    seen.dirs.push(dir);
    t.after(() => rm(dir, { recursive: true, force: true }));
    await mkdir(join(dir, '.factory/docs'), { recursive: true });

    for (const [file, text] of Object.entries(existing)) await writeFile(join(dir, file), text);

    return work(dir, {
      ask: async (prompt: string, scope: string[]) => {
        seen.prompts.push(prompt);
        seen.scopes.push(scope);
        await writeFile(join(dir, '.factory/docs/primitives.yaml'), replies.shift()!);
        await writeFile(join(dir, '.factory/docs/context.yaml'), glossaries.shift() ?? glossary);
        await writeFile(join(dir, 'stray.ts'), 'never copied');

        if (scope.includes('AGENTS.md')) await writeFile(join(dir, 'AGENTS.md'), '# Example\n');

        return '';
      },
      untracked: async () => left,
      archive: async () => '',
    });
  }) as any;

  return { checkout, seen };
}

test('setup docs: the agent may write only the docs and a general AGENTS.md, a bad catalog is retried, and nothing is written until you agree', async (t) => {
  const config = await readFile(join(projectRoot, '.factory/config.json'), 'utf8');
  const { checkout, seen } = docsCheckout(t, ['- name: no use\n', catalog, catalog]);
  const { scopes, prompts } = seen;
  const logs: string[] = [];
  t.mock.method(console, 'log', (line: string) => logs.push(line));

  await setupDocs({ checkout, confirm: async () => false });
  assert.deepEqual(scopes[0], ['.factory/docs/primitives.yaml', '.factory/docs/context.yaml', 'AGENTS.md'], 'the agent may write only these');
  assert.match(prompts[0], /no agent instructions file: also write a general root AGENTS\.md/);
  assert.ok(logs.some(l => /writes \.factory\/docs\/primitives\.yaml, \.factory\/docs\/context\.yaml, AGENTS\.md/.test(l)), 'the summary names AGENTS.md');
  assert.match(prompts[1], /Your last proposal failed:[\s\S]*primitives\.yaml is invalid/);
  assert.ok(!existsSync(join(projectRoot, '.factory/docs')), 'declined: nothing written');
  assert.equal(await readFile(join(stateRoot, 'docs-setup/.factory/docs/primitives.yaml'), 'utf8'), catalog, 'kept under the state dir');

  await setupDocs({ checkout, confirm: async () => true });
  t.after(() => rm(join(projectRoot, 'AGENTS.md'), { force: true }));
  assert.equal(await readFile(join(projectRoot, '.factory/docs/primitives.yaml'), 'utf8'), catalog);
  assert.equal(await readFile(join(projectRoot, '.factory/docs/context.yaml'), 'utf8'), glossary);
  assert.equal(await readFile(join(projectRoot, 'AGENTS.md'), 'utf8'), `# Example\n\n${FLOWLINE_SECTION}\n`, 'Flowline adds its section to the proposed AGENTS.md');
  assert.ok(logs.some(l => /AGENTS\.md ends with the Flowline section/.test(l)), 'the summary says so');
  assert.ok(!existsSync(join(projectRoot, 'stray.ts')));
  assert.equal(await readFile(join(projectRoot, '.factory/config.json'), 'utf8'), config, 'config.json untouched');
  assert.ok(logs.some(l => /Commit .*AGENTS\.md/.test(l)), 'AGENTS.md is in the files to commit');
});

test("setup docs builds on the project's own instructions and never writes AGENTS.md beside them", async (t) => {
  const logs: string[] = [];
  t.mock.method(console, 'log', (line: string) => logs.push(line));
  const { checkout, seen } = docsCheckout(t, [catalog], { 'CLAUDE.md': '# Ours\n' });

  await setupDocs({ checkout, confirm: async () => false });
  assert.deepEqual(seen.scopes[0], ['.factory/docs/primitives.yaml', '.factory/docs/context.yaml'], 'AGENTS.md is not allowed');
  assert.match(seen.prompts[0], /instructions are in CLAUDE\.md: build on them/);
  assert.ok(logs.includes("Using the project's CLAUDE.md (Flowline asks before adding its section)"));
  assert.ok(!logs.some(l => /writes .*AGENTS\.md/.test(l)), 'AGENTS.md is not proposed');
  assert.ok(!existsSync(join(seen.dirs[0]!, 'AGENTS.md')), 'no AGENTS.md is created beside CLAUDE.md');

  // An AGENTS.md left beside the project's own file is refused as a stray, on every try.
  const stray = docsCheckout(t, [catalog, catalog, catalog], { 'CLAUDE.md': '# Ours\n' }, ['AGENTS.md']);
  await setupDocs({ checkout: stray.checkout, confirm: async () => true });
  assert.match(stray.seen.prompts[1]!, /Docs setup writes only .*; it also left: AGENTS\.md/);
  assert.equal(process.exitCode, 1);
  process.exitCode = 0;
  assert.ok(!existsSync(join(projectRoot, 'AGENTS.md')));

  // A glossary that does not parse is retried too.
  const bad = docsCheckout(t, [catalog, catalog], { 'CLAUDE.md': '# Ours\n' }, [], ['- basket: an order\n']);
  await setupDocs({ checkout: bad.checkout, confirm: async () => false });
  assert.match(bad.seen.prompts[1]!, /Your last proposal failed:[\s\S]*context\.yaml is invalid/);
});

test("setup docs adds Flowline's section to the project's own instructions only on a yes, after the docs are written", async (t) => {
  const logs: string[] = [];
  t.mock.method(console, 'log', (line: string) => logs.push(line));
  await writeFile(join(projectRoot, 'CLAUDE.md'), '# Ours\n');
  t.after(() => rm(join(projectRoot, 'CLAUDE.md'), { force: true }));
  t.after(() => rm(join(projectRoot, '.factory/docs'), { recursive: true, force: true }));
  const questions: string[] = [];
  const ask = (answer: boolean) => async (q: string) => (questions.push(q), answer);

  await setupDocs({ checkout: docsCheckout(t, [catalog], { 'CLAUDE.md': '# Ours\n' }).checkout, confirm: async () => true, ask: ask(false) });
  assert.deepEqual(questions, ['Add this Flowline section to the end of CLAUDE.md?']);
  assert.equal(await readFile(join(projectRoot, 'CLAUDE.md'), 'utf8'), '# Ours\n', 'no: not changed');

  await setupDocs({ checkout: docsCheckout(t, [catalog], { 'CLAUDE.md': '# Ours\n' }).checkout, confirm: async () => true, ask: ask(true) });
  assert.equal(await readFile(join(projectRoot, 'CLAUDE.md'), 'utf8'), `# Ours\n\n${FLOWLINE_SECTION}\n`);
  assert.ok(logs.some(l => /Commit .*CLAUDE\.md/.test(l)), 'CLAUDE.md is in the files to commit');

  await setupDocs({ checkout: docsCheckout(t, [catalog], { 'CLAUDE.md': '# Ours\n' }).checkout, confirm: async () => true, ask: ask(true) });
  assert.equal(questions.length, 2, 'already there: not asked again');
  assert.ok(logs.some(l => /CLAUDE\.md already has the Flowline section/.test(l)));
});

test("Flowline's section is appended, replaced only between its markers, and refused when a marker is missing", () => {
  assert.equal(withSection('# Ours\n'), `# Ours\n\n${FLOWLINE_SECTION}\n`);
  assert.equal(withSection('# Ours'), `# Ours\n\n${FLOWLINE_SECTION}\n`);
  assert.equal(withSection(''), `${FLOWLINE_SECTION}\n`);

  const old = '# Ours\n\n<!-- flowline:start -->\nold text\n<!-- flowline:end -->\n\n## After\nkept\n';
  assert.equal(withSection(old), `# Ours\n\n${FLOWLINE_SECTION}\n\n## After\nkept\n`);

  const current = `# Ours\n\n${FLOWLINE_SECTION}\n`;
  assert.equal(withSection(current), current, 'identical: no change');

  assert.match((withSection('# Ours\n<!-- flowline:start -->\n') as { error: string }).error, /damaged/);
  assert.match((withSection('<!-- flowline:end -->\n<!-- flowline:start -->\n') as { error: string }).error, /damaged/);
});

test('setup update compares the kit pin, the adapter, the docs and the Flowline section with what this version writes', () => {
  const catalog = 'version: 1\ngroups:\n  - id: core\n    name: Core\nprimitives: []\n';

  const current = {
    '.factory/acceptance/run.sh': 'for check in "$CHECKS"/*/run; do "$check"; done\n',
    '.factory/docs/primitives.yaml': catalog,
    '.factory/docs/context.yaml': 'version: 1\nterms: []\n',
    'AGENTS.md': `# Ours\n\n${FLOWLINE_SECTION}\n`,
  } as Record<string, string>;

  const states = (kit: string, files: Record<string, string>, instructions?: string) =>
    setupFreshness(kit, f => files[f], instructions).map(r => `${r.name}: ${r.state}`);

  assert.deepEqual(states('docker.io/sbx/shell:1.0.3', current, 'AGENTS.md'),
    ['sandbox kit: up to date', 'acceptance adapter: up to date', 'docs: up to date', 'Flowline section: up to date']);

  const old = {
    ...current,
    '.factory/acceptance/run.sh': 'echo \'{"pass": true}\'\n',
    'AGENTS.md': '# Ours\n\n<!-- flowline:start -->\nold text\n<!-- flowline:end -->\n',
  };

  delete (old as Record<string, string>)['.factory/docs/context.yaml'];
  const stale = setupFreshness('docker.io/sbx/shell:1.0.2', f => old[f as keyof typeof old], 'AGENTS.md');
  assert.deepEqual(stale.map(r => r.state), ['out of date', 'out of date', 'out of date', 'out of date']);
  assert.match(stale[0]!.why, /this version pins docker\.io\/sbx\/shell:1\.0\.3/);
  assert.match(stale[2]!.why, /no \.factory\/docs\/context\.yaml/);

  assert.deepEqual(states('ghcr.io/acme/node:24', { 'AGENTS.md': '# Ours\n' }, 'AGENTS.md'),
    ['sandbox kit: up to date', 'acceptance adapter: not set up', 'docs: not set up', 'Flowline section: not set up'], "a project's own kit is not compared");
  assert.equal(states('docker.io/sbx/shell:1.0.3', current)[3], 'Flowline section: not set up');
});

test("Flowline's section is written through a symlinked instructions file to its target, once, and a damaged one is left alone", async (t) => {
  t.mock.method(console, 'log', () => {});
  await writeFile(join(projectRoot, 'AGENTS.md'), '# Shared\n');
  await symlink('AGENTS.md', join(projectRoot, 'CLAUDE.md'));
  t.after(() => rm(join(projectRoot, 'CLAUDE.md'), { force: true }));
  t.after(() => rm(join(projectRoot, 'AGENTS.md'), { force: true }));

  assert.deepEqual(await addSection('CLAUDE.md', async () => true), ['CLAUDE.md']);
  assert.ok((await lstat(join(projectRoot, 'CLAUDE.md'))).isSymbolicLink(), 'still a link');
  assert.equal(await readFile(join(projectRoot, 'AGENTS.md'), 'utf8'), `# Shared\n\n${FLOWLINE_SECTION}\n`);
  assert.equal(await addSection('AGENTS.md', async () => assert.fail('not asked')), undefined, 'already there');

  await writeFile(join(projectRoot, 'AGENTS.md'), '# Shared\n<!-- flowline:start -->\n');
  assert.equal(await addSection('AGENTS.md', async () => assert.fail('not asked')), undefined);
  assert.equal(await readFile(join(projectRoot, 'AGENTS.md'), 'utf8'), '# Shared\n<!-- flowline:start -->\n', 'damaged: untouched');
});

test("a gitignored AGENTS.md in the project checkout is the project's instructions in the setup checkout", async (t) => {
  await writeFile(join(projectRoot, 'AGENTS.md'), '# Local\n');
  t.after(() => rm(join(projectRoot, 'AGENTS.md'), { force: true }));
  const dir = await mkdtemp(join(tmpdir(), 'docs-setup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(await instructionsFile(dir), 'AGENTS.md');
  assert.equal(await readFile(join(dir, 'AGENTS.md'), 'utf8'), '# Local\n');
});

test("try_setup tries this checkout's setup commands in a sandbox of the base branch, and writes nothing", async t => {
  t.mock.method(console, 'log', () => {});
  const ran: string[] = [];

  const client = (failing: string) => ({
    create: async () => {}, remove: async () => {},
    blocked: async () => ['proxy.golang.org'],
    exec: async (_: string, argv: string[]) => {
      ran.push(argv.join(' '));
      return { code: argv[1] === failing ? 1 : 0, output: 'go: module lookup disabled\nconnection refused' };
    },
  });

  const checkout = (left: string[] = []) => (async (work: any) =>
    work('/w/setup-try', { ask: async () => assert.fail('no agent runs'), untracked: async () => left, archive: async () => '' })) as any;

  assert.equal(await trySetup('sandbox', { checkout: checkout(), client: client('') }), 'setup, check and gates passed');
  assert.deepEqual(ran, ['go mod download', 'go vet ./...', 'go test ./...'], "the project checkout's own commands");

  const failed = await trySetup('sandbox', { checkout: checkout(), client: client('mod') });
  assert.equal(failed.split('\n')[0], '`go mod download` failed (exit 1):');
  assert.match(failed, /\n {2}… connection refused\n {2}… The sandbox blocked these hosts: proxy\.golang\.org$/);

  assert.match(await trySetup('sandbox', { checkout: checkout(['.cache/go/x']), client: client('') }), /left files in the repository.*\.cache\/go\/x/);
  assert.ok(!existsSync(join(projectRoot, '.factory/sandbox-proposal.json')), 'nothing is written to the project');
});

test("try_setup's acceptance kind stages in the sandbox it is given, and leaves no staging directory behind", async t => {
  t.mock.method(console, 'log', () => {});
  const mounted: string[] = [];

  const client = {
    create: async (_item: string, _dir: string, _kit: string, _offline?: boolean, _readOnly?: string[], writable: string[] = []) => { mounted.push(...writable); },
    remove: async () => {},
    blocked: async () => ['registry.npmjs.org'],
    exec: async (_item: string, argv: string[]) => ({ code: 1, output: `npm ERR! 403 ${argv.join(' ')}` }),
  };

  const checkout = (async (work: any) =>
    work('/w/setup-try', { ask: async () => assert.fail('no agent runs'), untracked: async () => [], archive: async () => assert.fail('the adapter does not run') })) as any;

  const failed = await trySetup('acceptance', { checkout, client });
  assert.equal(failed.split('\n')[0], '`bash .factory/acceptance/stage.sh` failed (exit 1):');
  assert.match(failed, /\n {2}… npm ERR! 403 bash \.factory\/acceptance\/stage\.sh\n {2}… The sandbox blocked these hosts: registry\.npmjs\.org$/);
  assert.match(mounted[0] ?? '', /try-acceptance-/, 'the staging directory is mounted writable');
  assert.ok(!existsSync(mounted[0]), 'the staging directory is gone');
});

test('a docs proposal is shown as catalog names, ids, groups and code, and each glossary term with its id', () => {
  const catalog = 'version: 1\ngroups:\n  - id: net\n    name: Networking\n  - id: data\n    name: Data\nprimitives:\n  - id: http-client\n    group: net\n    name: http client\n    summary: every outbound call\n    code: [src/lib/http/]\n    adrs: []\n  - id: db\n    group: data\n    name: db\n    summary: queries\n    code: [src/db/, migrations/]\n    adrs: []\n';
  const context = `${glossary}  - id: order\n    term: Order\n    meaning: a paid basket\n    adrs: []\n`;
  assert.equal(docsSummary(catalog, context), [
    '.factory/docs/primitives.yaml: 2 entries',
    '  http client (http-client)  Networking → src/lib/http/',
    '  db (db)                    Data → src/db/, migrations/',
    '.factory/docs/context.yaml: 2 terms',
    '  Basket (basket)',
    '  Order (order)',
  ].join('\n'));
  assert.equal(docsSummary('', glossary), '.factory/docs/primitives.yaml: 0 entries\n.factory/docs/context.yaml: 1 term\n  Basket (basket)');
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

test('with setup secrets declined, setup sandbox says the template waits for the secret rather than stopping setup', async (t) => {
  const logs: string[] = [];
  t.mock.method(console, 'log', (line: string) => logs.push(line));

  let written = false;

  const steps: Step[] = [
    {
      name: 'secrets', command: 'flowline setup secrets', doneWhen: 'every secret the config declares has a value on this machine', offered: true,
      done: () => false, run: async () => {},
    },
    {
      name: 'sandbox', command: 'flowline setup sandbox', doneWhen: 'commands.setup is set, and every script it names is there', needs: 'secrets', offered: true,
      done: () => written,
      run: async () => {
        written = true;
        await reportTemplate(async () => { throw new MissingSecrets(['SUPABASE_KEY']); });
      },
    },
  ];

  await runSteps(steps, async (question) => !question.includes('secrets'));

  assert.match(logs.join('\n'), /Skipped setup secrets\./);
  assert.match(logs.join('\n'), /No sandbox template yet: this machine has no value for SUPABASE_KEY\. Run `flowline setup secrets`, then `flowline setup sandbox` again\./);

  const pending: string[] = [];
  for (const step of steps) if (!(await step.done())) pending.push(step.command);
  assert.deepEqual(pending, ['flowline setup secrets'], 'setup reaches its Next list, which still names the step');

  logs.length = 0;
  await reportTemplate(async () => { throw Error('sbx is not running'); });
  assert.deepEqual(logs, ['No sandbox template yet: sbx is not running'], 'any other failure is reported too');
});
