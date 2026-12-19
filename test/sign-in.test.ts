import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';

const cli = resolve(import.meta.dirname, '../src/cli.ts');
const signInModule = resolve(import.meta.dirname, '../src/sign-in.ts');

const team = {
  base: 'main',
  paths: { tests: ['test/**'] },
  sandbox: { kit: 'docker.io/sbx/shell:1.0.3', cpus: 2, memory: '2g', maxConcurrent: 1 },
  commands: { changedCode: ['**/*'], setup: [['bash', 'tools/setup.sh']], gates: [['true']] },
};

const SIGNED_IN = [{ provider: 'anthropic', kind: 'oauth', hosts: ['api.anthropic.com'], source: 'stored credential' }];

const MODEL_TABLE = [
  'provider      model              context  max-out  thinking  images',
  'anthropic     claude-opus-5-5    200K     64K      yes       yes',
  'anthropic     claude-sonnet-5    200K     64K      no        yes',
  '',
].join('\n');

/** A project every other setup step calls done, and a stand-in for Pi so no real login is ever read or spent. */
async function project(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'flowline-sign-in-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const state = join(root, 'state');
  const pi = join(root, 'pi');

  for (const dir of ['.factory/acceptance', '.factory/docs', 'tools', 'state', 'bin', 'pi'])
    await mkdir(join(root, dir), { recursive: true });

  await writeFile(join(root, '.factory/config.json'), JSON.stringify(team, null, 2));
  await writeFile(join(root, '.factory/.gitignore'), 'assets/\nclaims/\n');
  await writeFile(join(root, '.factory/acceptance/run.sh'), '');
  await writeFile(join(root, '.factory/docs/primitives.yaml'), 'version: 1\n');
  await writeFile(join(root, 'tools/setup.sh'), '');
  await writeFile(join(root, 'bin/sbx'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 0; else echo \'{"rules":[{"id":"default-deny-all","decision":"deny"}]}\'; fi\n');
  await chmod(join(root, 'bin/sbx'), 0o755);
  await writeFile(join(pi, 'pi'), [
    '#!/bin/sh',
    'd=$(dirname "$0")',
    'echo "$@" >>"$d/calls"',
    'case "$1" in',
    '  access) cat "$d/access.json" ;;',
    '  role-models) cat "$d/role-models.json" ;;',
    '  --list-models) cat "$d/models.txt" ;;',
    '  *) echo "a test must never run flowline pi $*" >&2; exit 1 ;;',
    'esac',
    '',
  ].join('\n'));
  await chmod(join(pi, 'pi'), 0o755);
  await writeFile(join(pi, 'access.json'), JSON.stringify(SIGNED_IN));
  await writeFile(join(pi, 'role-models.json'), JSON.stringify({ planner: ['anthropic/claude-opus-5-5'] }));
  await writeFile(join(pi, 'models.txt'), MODEL_TABLE);

  const env = {
    ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`,
    FACTORY_PROJECT: root, FACTORY_STATE: state, FACTORY_PI: join(pi, 'pi'),
  };

  return {
    root,
    settings: join(state, 'settings.json'),
    /** What Pi is told about logins: entries with a `kind` are signed in, the rest are not. */
    access: (logins: unknown[]) => writeFile(join(pi, 'access.json'), JSON.stringify(logins)),
    roleModels: (models: Record<string, string[]>) => writeFile(join(pi, 'role-models.json'), JSON.stringify(models)),
    calls: () => readFile(join(pi, 'calls'), 'utf8').catch(() => ''),
    run: (args: string[]) => execFileSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: 'utf8' }),
    inProcess: (script: string) => execFileSync(
      process.execPath,
      ['--input-type=module', '-e', `import { chooseModels, parseModelTable, rolesWithoutLogin } from ${JSON.stringify(signInModule)};\n${script}`],
      { cwd: root, env, encoding: 'utf8' },
    ),
    teamConfig: async () => JSON.parse(await readFile(join(root, '.factory/config.json'), 'utf8')),
    localSettings: async () => JSON.parse(await readFile(join(state, 'settings.json'), 'utf8')),
  };
}

test('the step is done when every provider the models use is signed in, and not when one has no login', async t => {
  const p = await project(t);
  assert.equal(p.run(['status']).trim(), 'Board: not running (flowline server start)', 'nothing is left to set up');

  await p.access([...SIGNED_IN, { provider: 'openai-codex', models: ['openai-codex/gpt-6.1-terra'] }]);
  assert.match(p.run(['status']), /\nSetup: flowline setup models\n/, 'a provider with no login leaves the step to do');

  const step = p.run(['setup', 'models']);
  assert.match(step, /anthropic: signed in/);
  assert.match(step, /openai-codex: no login for openai-codex\/gpt-6\.1-terra/);
  assert.match(step, /openai-codex needs a login: run `flowline pi auth login openai-codex`/);
  assert.match(step, /which Pi has no login for/, 'the step ends with why it is not done');
  assert.doesNotMatch(await p.calls(), /auth login/, 'no login is ever run without a terminal');
});

test('the team-or-local question writes the file its answer names, for the roles whose provider has no login', async t => {
  const p = await project(t);

  const answer = (scope: string) => `
    const roles = rolesWithoutLogin({ planner: ['openai-codex/gpt-6.1-terra'], coder: ['anthropic/claude-opus-5-5'] }, ['openai-codex']);
    await chooseModels(roles, parseModelTable(${JSON.stringify(MODEL_TABLE)}), {
      model: async (role, choices) => { console.log(JSON.stringify([role, choices])); return choices[1]; },
      scope: async () => ${JSON.stringify(scope)},
    });
  `;

  assert.equal(p.inProcess(answer('local')).split('\n')[0],
    JSON.stringify(['planner', ['anthropic/claude-opus-5-5', 'anthropic/claude-sonnet-5']]),
    'only the role whose provider has no login is asked, from the models Pi lists');
  assert.equal((await p.localSettings()).models.planner, 'anthropic/claude-sonnet-5', 'this machine was the answer');
  assert.equal((await p.teamConfig()).models?.planner, undefined, 'the team config is left alone');

  p.inProcess(answer('team'));
  assert.equal((await p.teamConfig()).models.planner, 'anthropic/claude-sonnet-5', 'the team was the answer this time');
});

test('the model table Pi prints becomes provider/model choices, and its no-models message none', async t => {
  const p = await project(t);
  const table = JSON.stringify(MODEL_TABLE);

  assert.deepEqual(JSON.parse(p.inProcess(`console.log(JSON.stringify(parseModelTable(${table})))`)),
    ['anthropic/claude-opus-5-5', 'anthropic/claude-sonnet-5']);
  assert.deepEqual(JSON.parse(p.inProcess('console.log(JSON.stringify(parseModelTable("No models available. Sign in with pi auth login <provider>.")))')), []);
});

test('under Claude Code the models step checks sbx\'s Claude login, says which models Claude Code replaces, never touches Pi, and flowline login needs a terminal', async t => {
  const p = await project(t);
  const sbx = join(p.root, 'bin/sbx');
  const stub = (secrets: string) => `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 0.55.0; elif [ "$2" = secret ]; then echo "${secrets}"; else echo '{"rules":[{"id":"default-deny-all","decision":"deny"}]}'; fi\n`;
  const signedOut = stub('no secrets');
  const signedIn = stub('anthropic          (oauth configured)');
  await writeFile(p.settings, JSON.stringify({ harness: 'claude-code', models: { planner: 'openai-codex/gpt-6.1-terra', coder: 'anthropic/claude-opus-5-5' } }));

  await writeFile(sbx, signedOut);
  const out = p.run(['setup', 'models']);
  assert.match(out, /✗ Claude Code has no Claude login in sbx\. Run `flowline login`, then retry\./);
  assert.match(p.run(['status']), /\nSetup: flowline setup models\n/);

  await writeFile(sbx, signedIn);
  const done = p.run(['setup', 'models']);
  assert.match(done, /✓ Claude Code: signed in to Claude/);
  assert.match(done, /! planner: openai-codex\/gpt-6\.1-terra is not an Anthropic model; Claude Code uses claude-opus-5-5\./);
  assert.match(done, /✓ planner: claude-opus-5-5\n.*✓ coder: claude-opus-5-5\n.*✓ review: claude-opus-5-5\n.*✓ tester: claude-sonnet-5-5/);
  assert.match(done, /Claude Code will use the models above\./);
  assert.equal(await p.calls(), '', 'Pi is never asked');
  assert.doesNotMatch(p.run(['status']), /Setup:/);

  assert.throws(() => p.run(['login']), /Signing in to Claude Code needs a terminal: run `flowline login` in one\./);
});

test('flowline harness shows where the harness comes from, switches it in this machine\'s settings, checks the new harness\'s logins and refuses anything else', async t => {
  const p = await project(t);
  assert.equal(p.run(['harness']).trim(), 'pi (default)');

  const toClaude = p.run(['harness', 'claude-code']);
  assert.equal((await p.localSettings()).harness, 'claude-code');
  assert.match(toClaude, /Claude Code has no Claude login in sbx\. Run `flowline login`, then retry\./);
  assert.match(toClaude, /Claude Code: planner claude-opus-5-5, coder claude-sonnet-5-5, review claude-opus-5-5, tester claude-sonnet-5-5/);
  assert.match(toClaude, /Takes effect from each item's next step\./);
  assert.equal(p.run(['harness']).trim(), `claude-code (${p.settings})`);

  const toPi = p.run(['harness', 'pi']);
  assert.equal((await p.localSettings()).harness, 'pi');
  assert.match(toPi, /\nSigned in\.\n/);
  assert.doesNotMatch(toPi, /Claude Code:/);

  for (const args of [['harness', 'codex'], ['harness', 'pi', 'claude-code']])
    assert.throws(() => p.run(args), /Usage: flowline harness \[pi\|claude-code\]/, args.join(' '));

  assert.equal((await p.localSettings()).harness, 'pi', 'a bad argument writes nothing');
});
