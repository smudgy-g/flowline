import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import './workflow-profile.ts';
import { sandboxClient } from '../src/sandbox.ts';
import { templateTag } from '../src/kit.ts';

test('offline lifecycle; preserve argv and status; invalid ids, absent VMs and full workers fail closed', async t => {
  const dir = await mkdtemp(join(tmpdir(),'factory-sbx-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls: string[][] = []; let active = false;

  const s = sandboxClient(async a=>{
    calls.push(a);

    if(a[0]==='list') return {code:0, output:JSON.stringify(active ? [{name:'fx-uat-42-test',status:'running'}] : [])};

    if(a[0]==='policy') return {code:0,output:JSON.stringify({rules:[{id:'default-deny-all',scope:'global',resource_type:'network',decision:'deny'}]})};

    if(a[0]==='exec') return {code:17,output:'not green'};

    if(a[0]==='create') active=true;

    return {code:0,output:''};
  },{kit:'shell',cpus:2,memory:'2g',allowlist:['registry.npmjs.org'],maxConcurrent:1},join(dir,'lock'));

  await assert.rejects(s.create('../escape',dir),/Invalid/);
  await assert.rejects(s.create('-flag',dir),/Invalid/);
  await assert.rejects(s.exec('42-test',['true'],{timeoutMinutes:1}),/Missing/);
  await s.create('42-test',dir,true);
  assert.ok(calls.some(a=>a.includes('--deny-network') && a.includes('**')));
  assert.ok(!calls.some(a=>a.includes('allow')));
  assert.ok(!calls.some(a=>a.includes('-t')));
  await assert.rejects(s.create('43-test',dir,false,[],[],'flowline-p:bbb'),/capacity/);
  active=false; await s.create('44-test',dir,false,[],[],'flowline-p:bbb'); active=true;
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

test('the template tag follows the kit, Pi, setup and lockfiles only; pruning keeps the current template', async () => {
  const tree = (lock: string, script: string, other: string) =>
    [`100644 blob ${lock}\tweb/pnpm-lock.yaml`, `100644 blob ${script}\t.factory/sandbox-setup.sh`, `100644 blob ${other}\tsrc/a.ts`, ''].join('\0');

  const setup = [['bash', './.factory/sandbox-setup.sh']];
  const tag = templateTag('k:1', setup, tree('a', 'b', 'c'));
  assert.match(tag, /^[0-9a-f]{16}$/);
  assert.equal(templateTag('k:1', setup, tree('a', 'b', 'z')), tag);
  assert.notEqual(templateTag('k:1', setup, tree('x', 'b', 'c')), tag);
  assert.notEqual(templateTag('k:1', setup, tree('a', 'x', 'c')), tag);
  assert.notEqual(templateTag('k:2', setup, tree('a', 'b', 'c')), tag);
  assert.notEqual(templateTag('k:1', [['bash', 'other.sh']], tree('a', 'b', 'c')), tag);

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
