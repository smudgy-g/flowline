import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import './workflow-profile.ts';
import { admit, checkItemName, piAuth, placeholder, readOnlyMounts, sandboxClient, secretArgs, signedIn, staleSandbox } from '../src/sandbox.ts';
import { homedir } from 'node:os';
import { CLAUDE_KIT, sbxVersionProblem, templateTag } from '../src/kit.ts';

test('offline lifecycle; preserve argv and status; invalid ids, absent VMs and full workers fail closed', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(),'factory-sbx-'))); t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls: string[][] = []; let active = false;

  const s = sandboxClient(async a=>{
    calls.push(a);

    if(a[0]==='list') return {code:0, output:JSON.stringify(active ? [{name:'fx-uat-42-test',status:'running'}] : [])};

    if(a[0]==='policy') return {code:0,output:JSON.stringify({rules:[{id:'default-deny-all',scope:'global',resource_type:'network',decision:'deny'}]})};

    if(a[0]==='exec') return {code:17,output:'not green'};

    if(a[0]==='create') active=true;

    return {code:0,output:''};
  },{kit:'shell',cpus:2,memory:'2g',allowlist:['registry.npmjs.org'],maxConcurrent:1},join(dir,'lock'));

  await assert.rejects(s.create('../escape',dir,'shell'),/Invalid/);
  await assert.rejects(s.create('-flag',dir,'shell'),/Invalid/);
  await assert.rejects(s.create(`${'a'.repeat(54)}-tester`,dir,'shell'),/longer than sbx's 63 characters/);
  await s.remove(`${'a'.repeat(54)}-tester`);
  assert.throws(()=>checkItemName('a'.repeat(54)),/54 characters, more than the 53/);
  checkItemName('a'.repeat(53));
  await assert.rejects(s.exec('42-test',['true'],{timeoutMinutes:1}),/Missing/);
  await s.create('42-test',dir,'shell',true);
  assert.ok(calls.some(a=>a.includes('--deny-network') && a.includes('**')));
  assert.ok(!calls.some(a=>a.includes('allow')));
  assert.ok(!calls.some(a=>a.includes('-t')));
  await assert.rejects(s.create('43-test',dir,'shell',false,[],[],'flowline-p:bbb'),/capacity/);
  active=false; await s.create('44-test',dir,'shell',false,[],[],'flowline-p:bbb',['api.anthropic.com','registry.npmjs.org']); active=true;
  assert.deepEqual(calls.find(a=>a[0]==='policy'&&a.includes('fx-44-test'))?.at(-1),'registry.npmjs.org,api.anthropic.com');
  assert.deepEqual(calls.find(a=>a[0]==='create'&&a[2]==='fx-44-test')?.slice(-6,-1),['--pull','never','-t','flowline-p:bbb','shell']);
  assert.deepEqual(await s.exec('42-test',['echo','a; b'],{env:{CI:'true'},timeoutMinutes:2,offline:true}),{code:17,output:'not green'});
  assert.deepEqual(calls.at(-1),['exec','--env','CI=true','fx-uat-42-test','timeout','-k','30s','--','2m','echo','a; b']);
  await s.stop('42-test',true); await s.remove('42-test',true);
  assert.deepEqual(calls.at(-1),['rm','--force','fx-uat-42-test']);
  // Previews publish to IPv4 loopback only, never every interface.
  await s.publish('42-test',5173);
  assert.deepEqual(calls.at(-1),['port','publish','fx-42-test','127.0.0.1:5173:5173']);
  await s.unpublish('42-test',5173);
  assert.deepEqual(calls.at(-1),['port','unpublish','fx-42-test','127.0.0.1:5173:5173']);
  assert.throws(()=>s.publish('../escape',5173),/Invalid/);
});

test('the template tag follows the kit, setup, env and lockfiles only; pruning keeps the current template', async () => {
  const tree = (lock: string, script: string, other: string) =>
    [`100644 blob ${lock}\tweb/pnpm-lock.yaml`, `100644 blob ${script}\t.factory/sandbox-setup.sh`, `100644 blob ${other}\tsrc/a.ts`, ''].join('\0');

  const setup = [['bash', './.factory/sandbox-setup.sh']];
  const env = { CI: 'true' };
  const tag = templateTag('k:1', setup, env, tree('a', 'b', 'c'));
  assert.match(tag, /^[0-9a-f]{16}$/);
  assert.equal(templateTag('k:1', setup, env, tree('a', 'b', 'z')), tag);
  assert.notEqual(templateTag('k:1', setup, env, tree('x', 'b', 'c')), tag);
  assert.notEqual(templateTag('k:1', setup, env, tree('a', 'x', 'c')), tag);
  assert.notEqual(templateTag('k:1', setup, { CI: 'false' }, tree('a', 'b', 'c')), tag);
  assert.notEqual(templateTag('k:2', setup, env, tree('a', 'b', 'c')), tag);
  assert.notEqual(templateTag('k:1', [['bash', 'other.sh']], env, tree('a', 'b', 'c')), tag);

  const calls: string[][] = [];

  const ls = [
    { id: 'old', repository: 'docker.io/library/flowline-p', tag: 'aaa' },
    { id: 'old', repository: 'docker.io/library/sandbox-kit-assembled', tag: '1' },
    { id: 'new', repository: 'docker.io/library/flowline-p', tag: 'bbb' },
    { id: 'new', repository: 'docker.io/library/sandbox-kit-assembled', tag: '2' },
    { id: 'kit', repository: 'docker.io/library/sandbox-kit-assembled', tag: '3' },
    { id: 'other', repository: 'docker.io/library/flowline-q', tag: 'ccc' },
  ];

  const s = sandboxClient(async a => { calls.push(a); return { code: 0, output: a[1] === 'ls' ? JSON.stringify(ls) : '' }; },
    { kit: 'k:1', cpus: 2, memory: '2g', allowlist: [], maxConcurrent: 1 });

  await s.pruneTemplates('flowline-p:bbb');
  assert.deepEqual(calls.filter(a => a[1] === 'rm').map(a => a[3]),
    ['docker.io/library/flowline-p:aaa', 'docker.io/library/sandbox-kit-assembled:1']);
  await s.saveTemplate('template-bbb', 'flowline-p:bbb');
  assert.deepEqual(calls.slice(-2), [['stop', 'fx-template-bbb'], ['template', 'save', 'fx-template-bbb', 'flowline-p:bbb']]);
});

test('cleanup removes the sandboxes of items no run holds, gates and tester leftovers included, never template builds', () => {
  const stale = (name: string, mount: string, live: string[] = []) => staleSandbox({ name, workspaces: [mount] }, new Set(live), '/wt/', '/state/cache');
  assert.deepEqual(stale('fx-42-test', '/wt/42-test'), { item: '42-test', offline: false });
  assert.equal(stale('fx-42-test', '/wt/42-test', ['42-test']), undefined);
  assert.deepEqual(stale('fx-42-test-gates', '/wt/42-test'), { item: '42-test-gates', offline: false });
  assert.equal(stale('fx-42-test-gates', '/wt/42-test', ['42-test']), undefined);
  assert.deepEqual(stale('fx-42-fix-gates', '/wt/42-fix-gates'), { item: '42-fix-gates', offline: false });
  assert.equal(stale('fx-42-fix-gates', '/wt/42-fix-gates', ['42-fix-gates']), undefined);
  assert.deepEqual(stale('fx-42-test-tester', '/wt/tester-1700000000000'), { item: '42-test-tester', offline: false });
  assert.equal(stale('fx-42-test-tester', '/wt/tester-1700000000000', ['42-test']), undefined);
  assert.equal(stale('fx-42-add-tester', '/wt/42-add-tester', ['42-add-tester']), undefined);
  assert.equal(stale('fx-42-test-tester', '/elsewhere/tester-1'), undefined);
  assert.deepEqual(stale('fx-42-test-review', '/wt/review-1700000000000'), { item: '42-test-review', offline: false });
  assert.equal(stale('fx-42-test-review', '/wt/review-1700000000000', ['42-test']), undefined);
  assert.deepEqual(stale('fx-setup-1700000000000', '/wt/setup-1700000000000'), { item: 'setup-1700000000000', offline: false });
  assert.deepEqual(stale('fx-uat-42-test', '/state/cache/run-1/scratch'), { item: '42-test', offline: true });
  assert.equal(stale('fx-uat-42-test', '/state/cache/run-1/scratch', ['42-test']), undefined);
  assert.equal(stale('fx-42-test', '/elsewhere/42-test'), undefined);
  assert.equal(stale('fx-template-0123456789abcdef', '/wt/template-0123456789abcdef'), undefined);
  assert.equal(stale('other', '/wt/other'), undefined);
});

test('the template tag follows every common lockfile, anywhere in the tree', () => {
  const tree = (path: string, blob: string) => `100644 blob ${blob}\t${path}\0`;
  for (const path of ['package-lock.json', 'api/Cargo.lock', 'a/b/uv.lock', 'requirements-dev.txt', 'ios/Podfile.lock', 'flake.lock'])
    assert.notEqual(templateTag('k', [], {}, tree(path, 'a')), templateTag('k', [], {}, tree(path, 'b')), path);
  for (const path of ['src/a.lock', 'notes.txt', 'package.json'])
    assert.equal(templateTag('k', [], {}, tree(path, 'a')), templateTag('k', [], {}, tree(path, 'b')), path);
});

test('a second template build waits for the first, then reuses it', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'factory-lock-'))); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'template.lock');
  let built = 0;

  const build = () => admit(file, async () => { if (!built) { await new Promise(r => setTimeout(r, 100)); built++; }

 return built; }, 10);

  assert.deepEqual(await Promise.all([build(), build()]), [1, 1]);
  assert.equal(built, 1);
});

test('read-only mounts cover Flowline and the harness program it mounts, however they were installed, with nothing nested', () => {
  const npm = '/usr/lib/node_modules/flowline';
  assert.deepEqual(readOnlyMounts(npm, [`${npm}/node_modules/@earendil-works/pi-coding-agent`], ['/p/.git', '/s/items/a']), [npm, '/p/.git', '/s/items/a']);
  const links = `${homedir()}/.local/share/pnpm/store/v11/links`;
  assert.deepEqual(readOnlyMounts(`${links}/@/flowline/0.1.0/h1/node_modules/flowline`, [`${links}/@earendil-works/pi-coding-agent/1.8.0/h2/node_modules/@earendil-works/pi-coding-agent`], []), [links]);
  assert.deepEqual(readOnlyMounts('/src/flowline', ['/src/flowline/node_modules/.pnpm/pi/node_modules/pi'], ['/src/flowline/.git', '/p/.git', '/p/.git']), ['/src/flowline', '/p/.git']);
  assert.deepEqual(readOnlyMounts(`${homedir()}/a/flowline`, [], ['/p/.git']), [`${homedir()}/a/flowline`, '/p/.git'], 'a harness whose program is in its own image mounts the install alone');
  assert.throws(() => readOnlyMounts(`${homedir()}/a/flowline`, [`${homedir()}/b/pi`], []), /share no folder/);
});

test('model credentials: token-shaped placeholders per sandbox, host command secrets for logins and API keys, a missing login refused', () => {
  const claude = { provider: 'anthropic', kind: 'oauth' as const, hosts: ['api.anthropic.com'] };
  const codex = { provider: 'openai-codex', kind: 'oauth' as const, hosts: ['chatgpt.com'], accountId: 'acct-1' };
  const router = { provider: 'openrouter', kind: 'api_key' as const, hosts: ['openrouter.ai'], source: 'stored credential' };
  assert.match(placeholder('fx-a', claude), /^sk-ant-oat01-[0-9a-f]{40}$/);
  assert.notEqual(placeholder('fx-a', claude), placeholder('fx-b', claude));
  const jwt = placeholder('fx-a', codex).split('.');
  assert.equal(jwt.length, 3);
  assert.equal(JSON.parse(atob(jwt[1]))['https://api.openai.com/auth'].chatgpt_account_id, 'acct-1');
  assert.doesNotMatch(placeholder('fx-a', { ...claude, kind: 'api_key' }), /sk-ant-oat/);
  const flowline = ['/usr/bin/node', '/opt/flowline/dist/cli.js'];
  assert.deepEqual(secretArgs('fx-a', claude, flowline), ['secret', 'set-custom', '--sandbox', 'fx-a', '--host', 'api.anthropic.com',
    '--placeholder', placeholder('fx-a', claude), '--command',
    "'/usr/bin/node' '/opt/flowline/dist/cli.js' pi auth print-bearer-token --provider anthropic --min-expiry 30m", '--refresh', '15m']);
  assert.deepEqual(secretArgs('fx-a', router, flowline).slice(-6), ['--placeholder', placeholder('fx-a', router), '--command',
    "'/usr/bin/node' '/opt/flowline/dist/cli.js' pi auth print-api-key --provider openrouter", '--refresh', '15m']);
  assert.deepEqual(signedIn([claude, router]), [claude, router]);
  assert.throws(() => signedIn([claude, { ...router, source: 'OPENROUTER_API_KEY' }]), /API key for openrouter from OPENROUTER_API_KEY, not from its own login store\..*`flowline pi auth login`/);
  assert.throws(() => signedIn([claude, { provider: 'openai' }, { provider: 'xai' }]), /use openai, xai, which Pi has no login for\. Run `flowline pi auth login`/);
  assert.throws(() => signedIn([claude, { provider: 'openai-codex', models: ['openai-codex/gpt-6.1-terra'] }]),
    /use openai-codex \(openai-codex\/gpt-6\.1-terra\), which Pi has no login for\. Run `flowline pi auth login` for each, or choose another model with `flowline model <role> <provider\/model>`/);
  assert.throws(() => secretArgs('fx-a', { ...claude, provider: 'a;rm' }, flowline), /Invalid/);
  assert.throws(() => secretArgs('fx-a', claude, ["/it's/node"]), /Invalid/);
  assert.deepEqual(piAuth('fx-a', [codex, router]), {
    'openai-codex': { type: 'oauth', access: placeholder('fx-a', codex), refresh: 'none', expires: Date.UTC(2100, 0), accountId: 'acct-1' },
    openrouter: { type: 'api_key', key: placeholder('fx-a', router) },
  });
});

test('a sandbox used by parallel steps stops only after the last one finishes', async () => {
  const { sandbox } = await import('../src/sandbox.ts');
  const { usingSandbox } = await import('../src/project-commands.ts');
  const stops: string[] = [];
  Object.assign(sandbox, { list: async () => [{ name: 'fx-1-a', status: 'running' }], stop: async (item: string) => { stops.push(item); } });

  let finish = () => {};

  const slow = usingSandbox('1-a', () => new Promise<void>((done) => { finish = done; }));
  await usingSandbox('1-a', async () => {});
  await assert.rejects(usingSandbox('1-a', async () => { throw Error('failed'); }), /failed/);
  assert.deepEqual(stops, []);
  finish();
  await slow;
  assert.deepEqual(stops, ['1-a']);
});

test('sbx older than the oldest tested is refused at create, read once per process; a newer one only warns', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(),'factory-sbxver-'))); t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls: string[][] = [];

  const s = sandboxClient(async a => (calls.push(a), { code: 0, output: a[0] === '--version' ? 'sbx version 0.54.1' : '' }),
    { kit: 'k:1', cpus: 1, memory: '1g', allowlist: [], maxConcurrent: 1 }, join(dir, 'lock'));

  await assert.rejects(s.create('a', dir, 'k:1'), /sbx 0\.54\.1 is older than the 0\.55\.0 Flowline needs: update sbx/);
  await assert.rejects(s.create('b', dir, 'k:1'), /older/);
  assert.equal(calls.filter(c => c[0] === '--version').length, 1);
  assert.equal(calls.filter(c => c[0] === 'create').length, 0);

  assert.equal(sbxVersionProblem('sbx version 0.55.0'), undefined);
  assert.equal(sbxVersionProblem('0.60.2')?.refuse, false);
  assert.match(sbxVersionProblem('0.60.2')!.message, /sbx 0\.60\.2 is newer than the 0\.55\.0 Flowline was tested with; if sandboxes fail, open an issue saying so/);
  assert.equal(sbxVersionProblem('1.0.0')?.refuse, false);
  assert.equal(sbxVersionProblem('0.9.0')?.refuse, true);
  assert.equal(sbxVersionProblem('0'), undefined);
});

test('a kit mixin is passed as --kit, a failed build names it, and only hosts the kit adds beyond the known ones are refused, removing the sandbox', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(),'factory-mixin-'))); t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls: string[][] = []; let created = false; let kitHosts = 'api.anthropic.com,dhi.io'; let broken = false; let blind = false; let allowed = '';
  const deny = { id: 'default-deny-all', scope: 'global', resource_type: 'network', decision: 'deny' };

  const s = sandboxClient(async a => {
    calls.push(a);

    if (a[0] === 'list') return { code: 0, output: '[]' };

    if (a[0] === 'policy' && a[1] === 'ls' && a[2] === '--json') return { code: 0, output: JSON.stringify({ rules: [deny] }) };

    if (a[0] === 'policy' && a[1] === 'ls') {
      const scope = `sandbox:${a[2]}`;
      const kitRule = { id: 'kit', scope, resource_type: 'network', decision: 'allow', resources: kitHosts.split(',').map(h => h.includes('.example') || h === 'registry.npmjs.org' ? h : `${h}:443`) };
      const global = { id: 'global', scope: 'global', resource_type: 'network', decision: 'allow', resources: ['stray.example'] };
      const elsewhere = { id: 'elsewhere', scope: 'sandbox:fx-other', resource_type: 'network', decision: 'allow', resources: ['neighbour.example'] };

      return { code: 0, output: JSON.stringify({ rules: [deny, global, elsewhere, ...(created ? [kitRule, ...(allowed ? [{ id: 'allowed', scope, resource_type: 'network', decision: 'allow', resources: allowed.split(',') }] : [])] : [])] }) };
    }

    if (a[0] === 'create') { if (broken) return { code: 1, output: 'build failed' };

 created = true; allowed = ''; }

    if (a[0] === 'policy' && a[1] === 'allow' && !blind) allowed = a[5];

    return { code: 0, output: '' };
  }, { kit: 'k:1', cpus: 1, memory: '1g', allowlist: ['registry.npmjs.org'], maxConcurrent: 1 }, join(dir, 'lock'));

  const known = ['api.anthropic.com', 'dhi.io', 'claude.com'];
  await s.create('1-a', dir, 'k:1', false, [], [], undefined, ['x.example'], ['/m/flowline-node/'], known);
  assert.deepEqual(calls.find(a => a[0] === 'create')?.slice(-4, -2), ['--kit', '/m/flowline-node/']);
  assert.ok(!calls.some(a => a[0] === 'rm'));

  created = false; kitHosts = 'api.anthropic.com,x.example,registry.npmjs.org';
  await s.create('2-a', dir, 'k:1', false, [], [], undefined, ['x.example'], [], known);

  created = false; kitHosts = 'api.anthropic.com,evil.example,worse.example';
  await assert.rejects(s.create('3-a', dir, 'k:1', false, [], [], undefined, [], [], known), /The kit k:1 opens evil\.example, worse\.example in fx-3-a, which Flowline was not told about\. If you trust them, add them to `sandbox\.allowlist` in `\.factory\/config\.json` and retry\.$/);
  assert.deepEqual(calls.at(-1), ['rm', '--force', 'fx-3-a']);

  created = false; kitHosts = 'api.anthropic.com,evil.example';
  await assert.rejects(s.create('7-a', dir, 'k:1', false, [], [], undefined, [], [], []), /opens api\.anthropic\.com, evil\.example in fx-7-a/);
  await assert.rejects(s.create('8-a', dir, CLAUDE_KIT, false, [], [], undefined, [], [], []), /if the kit changed, update Flowline\.$/);

  created = false; calls.length = 0;
  await s.create('4-a', dir, 'k:1');
  assert.equal(calls.filter(a => a[0] === 'policy' && a[1] === 'ls').length, 1, 'no kit host check without an expected list');

  blind = true; calls.length = 0;
  await assert.rejects(s.create('6-a', dir, 'k:1', false, [], [], undefined, [], [], known), /Flowline cannot read sbx's policy rules/);
  assert.deepEqual(calls.at(-1), ['rm', '--force', 'fx-6-a']);
  blind = false;

  broken = true;
  await assert.rejects(s.create('5-a', dir, 'k:1', false, [], [], undefined, [], ['/m/flowline-node/'], known), /Creating fx-5-a from k:1 with Flowline's mixin \/m\/flowline-node\/ failed: sbx create \(1\): build failed/);
});

test('the template tag follows the mixin files, and a template without a mixin keeps its tag', () => {
  const tree = ['100644 blob a\tpnpm-lock.yaml', ''].join('\0');
  const tag = templateTag('k:1', [], {}, tree);
  assert.equal(templateTag('k:1', [], {}, tree, []), tag);
  assert.notEqual(templateTag('k:1', [], {}, tree, ['yaml', 'dockerfile']), tag);
  assert.notEqual(templateTag('k:1', [], {}, tree, ['yaml', 'dockerfile 2']), templateTag('k:1', [], {}, tree, ['yaml', 'dockerfile']));
});
