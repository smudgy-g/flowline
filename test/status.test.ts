import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { promisify } from 'node:util';

const cli = resolve(import.meta.dirname, '../src/cli.ts');
const exec = promisify(execFile);

const config = {
  base: 'main',
  paths: { tests: ['test/**'] },
  sandbox: { kit: 'docker.io/sbx/shell:1.0.3', cpus: 2, memory: '2g', maxConcurrent: 1 },
  commands: { changedCode: ['**/*'], setup: [['bash', 'tools/setup.sh']], gates: [['true']] },
};

/** A project every setup step calls done: a machine with sbx and its deny-all policy, and the files each later step writes. */
async function setUpProject(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'flowline-status-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const state = join(root, 'state');
  const bin = join(root, 'bin');

  for (const dir of ['.factory/acceptance', '.factory/docs', 'tools', 'state', 'bin'])
    await mkdir(join(root, dir), { recursive: true });

  await writeFile(join(root, '.factory/config.json'), JSON.stringify(config));
  await writeFile(join(root, '.factory/.gitignore'), 'assets/\nclaims/\n');
  await writeFile(join(root, '.factory/acceptance/run.sh'), '');
  await writeFile(join(root, '.factory/docs/primitives.yaml'), 'version: 1\n');
  await writeFile(join(root, 'tools/setup.sh'), '');
  await writeFile(join(bin, 'sbx'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 0; else echo \'{"rules":[{"id":"default-deny-all","decision":"deny"}]}\'; fi\n');
  await chmod(join(bin, 'sbx'), 0o755);
  // A stand-in for Pi: every provider the models use is signed in, without reading a real login.
  await writeFile(join(bin, 'pi'), '#!/bin/sh\necho \'[{"provider":"anthropic","kind":"oauth","hosts":["api.anthropic.com"],"source":"stored credential"}]\'\n');
  await chmod(join(bin, 'pi'), 0o755);

  const options = {
    cwd: root, encoding: 'utf8' as const,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FACTORY_PROJECT: root, FACTORY_STATE: state, FACTORY_PI: join(bin, 'pi') },
  };

  const request = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'setup_status', arguments: {} } });

  return {
    root,
    state,
    status: (args: string[] = ['status']) =>
      execFileSync(process.execPath, [cli, ...args], { ...options, stdio: ['ignore', 'pipe', 'ignore'] }).trim(),
    setupStatus: () => JSON.parse(execFileSync(process.execPath, [cli, 'mcp'], {
      ...options, input: `${request}\n`, stdio: ['pipe', 'pipe', 'ignore'],
    })).result.content[0].text as string,
    /** The run that answers while this process keeps serving the board's identity. */
    statusWhileServing: async (args: string[] = ['status']) => (await exec(process.execPath, [cli, ...args], options)).stdout.trim(),
  };
}

test('a set-up project with no overrides and no board shows the board line alone', async t => {
  const p = await setUpProject(t);
  assert.equal(p.status(), 'Board: not running (flowline server start)');
  assert.equal(p.status(['status', '--json']), '[]', '--json stays the runs alone');
});

test('the header names each setup step still to do as the command that runs it', async t => {
  const p = await setUpProject(t);
  await rm(join(p.root, '.factory/acceptance/run.sh'));
  await rm(join(p.root, '.factory/docs/primitives.yaml'));
  assert.equal(p.status(), 'Board: not running (flowline server start)\nSetup: flowline setup acceptance, flowline setup docs');

  // No sbx on PATH: the machine step is not done, and `flowline setup` is what runs it.
  const bare = execFileSync(process.execPath, [cli, 'status'], {
    cwd: p.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, PATH: '/nonexistent', FACTORY_PROJECT: p.root, FACTORY_STATE: p.state, FACTORY_PI: join(p.root, 'bin/pi') },
  });

  assert.match(bare, /\nSetup: flowline setup, flowline setup acceptance, flowline setup docs\n/);
});

test('the header says which roles have a local model and whether the editor is local', async t => {
  const p = await setUpProject(t);
  const settings = join(p.state, 'settings.json');
  await writeFile(settings, JSON.stringify({ models: { planner: 'a/b', coder: 'c/d' }, editor: ['zed'] }));
  assert.equal(p.status(), `Board: not running (flowline server start)\nLocal: planner and coder models, the editor (${settings})`);

  await writeFile(settings, JSON.stringify({ editor: ['zed'] }));
  assert.equal(p.status(), `Board: not running (flowline server start)\nLocal: the editor (${settings})`);

  await writeFile(settings, JSON.stringify({ models: { planner: 'a/b' } }));
  assert.equal(p.status(), `Board: not running (flowline server start)\nLocal: planner model (${settings})`);
});

test('setup_status over MCP lists every step with what makes it done, and names the server once they all are', async t => {
  const p = await setUpProject(t);
  assert.deepEqual(p.setupStatus().split('\n'), [
    `# Setup of ${p.root}`,
    '✓ machine: sbx is installed, with a deny-all network policy',
    '✓ project: .factory/config.json and .factory/.gitignore are written',
    '✓ models: every provider the models in effect use has a login',
    '✓ secrets: every secret the config declares has a value on this machine',
    '✓ sandbox: commands.setup is set, and every script it names is there',
    '✓ acceptance: .factory/acceptance/run.sh is written',
    '✓ docs: .factory/docs/primitives.yaml is written',
    'Every step is done:',
    'flowline server start',
  ]);

  await rm(join(p.root, '.factory/acceptance/run.sh'));
  const left = p.setupStatus();
  assert.match(left, /\n✗ acceptance: \.factory\/acceptance\/run\.sh is written \(flowline setup acceptance\)\n/);
  assert.match(left, /\nThe developer runs the steps still to do: no setup step runs over MCP\.$/);
  assert.doesNotMatch(left, /flowline server start/, 'the server line waits until the project is set up');
});

test('the board line is this project\'s running board, and `flowline server status` prints it alone', async t => {
  const p = await setUpProject(t);
  const identity = 'test-identity';
  const server = createServer((_, response) => response.end(JSON.stringify({ identity, pid: process.pid })));
  t.after(() => server.close());
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await writeFile(join(p.state, 'board.json'), JSON.stringify({ pid: process.pid, port, identity }));
  assert.equal(await p.statusWhileServing(), `Board: http://localhost:${port}/`);
  assert.equal(await p.statusWhileServing(['server', 'status']), `Board: http://localhost:${port}/`);
});

test('a repository with no config is told to run flowline setup, not shown a config error', async t => {
  const root = await mkdtemp(join(tmpdir(), 'flowline-unset-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const status = execFileSync(process.execPath, [cli, 'status'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, FACTORY_PROJECT: root, FACTORY_STATE: join(root, 'state') },
  });

  assert.match(status, /No \.factory\/config\.json here or above: run `flowline setup` to set this repository up\./);
});

test('under Claude Code the header says the models that will run, marking one replaced, and a signed-out sbx leaves the models step to do', async t => {
  const p = await setUpProject(t);
  const settings = join(p.state, 'settings.json');
  await writeFile(settings, JSON.stringify({ harness: 'claude-code', models: { coder: 'openai/gpt-6.1-terra', planner: 'anthropic/claude-sonnet-5-5' } }));

  assert.equal(p.status(), [
    'Board: not running (flowline server start)',
    'Claude Code: planner claude-sonnet-5-5, coder claude-sonnet-5-5 (replaces openai/gpt-6.1-terra), review claude-opus-5-5, tester claude-sonnet-5-5',
    'Setup: flowline setup models',
    `Local: the harness, planner and coder models (${settings})`,
  ].join('\n'));

  await writeFile(join(p.root, 'bin/sbx'), '#!/bin/sh\nif [ "$2" = secret ]; then echo "anthropic   (oauth configured)"; else echo \'{"rules":[{"id":"default-deny-all","decision":"deny"}]}\'; fi\n');
  assert.doesNotMatch(p.status(), /Setup:/);
});

test('a newer sbx than the tested one is one line in the header, an older one fails the machine step', async t => {
  const p = await setUpProject(t);
  const sbx = (version: string) => writeFile(join(p.root, 'bin/sbx'), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "sbx version ${version}"; else echo '{"rules":[{"id":"default-deny-all","decision":"deny"}]}'; fi\n`);

  await sbx('0.99.0');
  assert.equal(p.status(), 'Board: not running (flowline server start)\nsbx 0.99.0 is newer than the 0.55.0 Flowline was tested with; if sandboxes fail, open an issue saying so.');

  await sbx('0.54.1');
  assert.equal(p.status(), 'Board: not running (flowline server start)\nSetup: flowline setup');
});
