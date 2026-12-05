import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

const exec = promisify(execFile);
const cli = resolve(import.meta.dirname, '../src/cli.ts');

const project = async () => {
  const root = await mkdtemp(join(tmpdir(), 'factory-board-'));
  await mkdir(join(root, '.factory'), { recursive: true });
  await writeFile(join(root, '.factory/config.json'), JSON.stringify({
    base: 'main', paths: { tests: ['**/*.test.ts'] },
    sandbox: { kit: 'docker.io/sbx/shell:1.0.3', cpus: 1, memory: '2g', maxConcurrent: 1 },
    commands: { changedCode: ['**/*.ts'], gates: [['node', '--test']] },
  }));
  return root;
};

test('bare `flowline server` prints its usage and fails', async () => {
  const root = await project();
  const error = await exec(process.execPath, [cli, 'server'], { cwd: root, env: { ...process.env, FACTORY_PROJECT: root, FACTORY_STATE: join(root, 'state') } }).catch(e => e);
  await rm(root, { recursive: true, force: true });
  assert.equal(error.code, 1);
  assert.match(error.stderr, /Usage: flowline server start \[--attach\] \| flowline server stop/);
});

test('an attached server records its port like a background one, and forgets it on Ctrl-C', async t => {
  const root = await project();
  const record = join(root, 'state/board.json');
  const child = spawn(process.execPath, [cli, 'server', 'start', '-a'], { cwd: root, env: { ...process.env, FACTORY_PROJECT: root, FACTORY_STATE: join(root, 'state') } });
  t.after(async () => { child.kill('SIGKILL'); await rm(root, { recursive: true, force: true }); });
  let out = '';

  const port = await new Promise<number>((resolve, reject) => {
    child.stdout.on('data', chunk => { out += chunk; const m = out.match(/localhost:(\d+)\//);

 if (m) resolve(Number(m[1])); });
    child.once('exit', () => reject(new Error(out)));
  });

  const saved = JSON.parse(await readFile(record, 'utf8'));
  assert.equal(saved.port, port);
  assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/board/_identity`)).json(), { identity: saved.identity, pid: child.pid });
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGINT');
  await exited;
  assert.ok(!existsSync(record));
});

test('background boards are per-project; stopping one never stops another or an unowned PID', async t => {
  const roots: string[] = [];

  const create = async () => {
    const root = await project();
    roots.push(root);
    return root;
  };

  const a = await create();
  const b = await create();

  const run = async (cwd: string, action: string) =>
    (await exec(process.execPath, [cli, 'server', action], { cwd, env: { ...process.env, FACTORY_PROJECT: cwd, FACTORY_STATE: join(cwd, 'state') }, timeout: 45000 })).stdout;

  t.after(async () => {
    for (const root of roots) {
      await run(root, 'stop').catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
  const first = await run(a, 'start');
  const second = await run(b, 'start');
  const firstPort = Number(first.match(/localhost:(\d+)\//)?.[1]);
  const secondPort = Number(second.match(/localhost:(\d+)\//)?.[1]);
  assert.ok(firstPort && secondPort && firstPort !== secondPort, `${first}\n${second}`);
  const board = `http://127.0.0.1:${firstPort}/board`;
  const html = await (await fetch(`http://127.0.0.1:${firstPort}/`)).text();
  const old = await fetch(`${board}?peers=w2:4112`, { redirect: 'manual' });
  assert.equal(old.headers.get('location'), '/?peers=w2:4112');
  assert.match(html, /href="\/board\/style\.css"/);
  assert.match(html, /src="\/board\/app\.js"/);
  const css = await fetch(`${board}/style.css`);
  assert.match(css.headers.get('content-type') ?? '', /^text\/css/);
  assert.match(await css.text(), /--bg:/);
  const js = await fetch(`${board}/app.js`);
  assert.match(js.headers.get('content-type') ?? '', /^application\/javascript/);
  const script = await js.text();
  assert.ok(script.includes(`data.repo === "${a.split('/').at(-1)}"`));
  assert.ok(!script.includes('{{repo}}') && !script.includes('{{base}}') && !script.includes('{{templates}}'));
  const diffPage = await fetch(`${board}/diff/1/page`);
  assert.match(diffPage.headers.get('content-type') ?? '', /^text\/html/);
  assert.match(await diffPage.text(), /fetch\(source\)/);
  assert.match(await (await fetch(`http://127.0.0.1:${secondPort}/board/app.js`)).text(),
    new RegExp(`data.repo === "${b.split('/').at(-1)}"`));
  assert.match(await run(a, 'start'), /Already running/);
  await run(a, 'stop');
  assert.equal((await fetch(`http://127.0.0.1:${secondPort}/board/_identity`)).status, 200);
  // A stale/forged record cannot signal a PID it doesn't own.
  const record = join(a, 'state/board.json');
  const owner = JSON.parse(await readFile(join(b, 'state/board.json'), 'utf8'));
  await writeFile(record, JSON.stringify({ ...owner, identity: 'not-the-board-token' }));
  assert.match(await run(a, 'stop'), /No server running/);
  assert.equal((await fetch(`http://127.0.0.1:${secondPort}/board/_identity`)).status, 200);
});
