import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';

const cli = resolve(import.meta.dirname, '../src/cli.ts');
const configModule = resolve(import.meta.dirname, '../src/config.ts');

const team = {
  base: 'main',
  models: { planner: 'team/planner', coder: { primary: 'team/coder', fallbacks: ['team/spare'] } },
  editor: ['code', '--disable-extensions'],
  paths: { tests: ['test/**'] },
  sandbox: { kit: 'docker.io/sbx/shell:1.0.3', cpus: 2, memory: '2g', maxConcurrent: 1 },
  commands: { changedCode: ['**/*'], gates: [['true']] },
};

async function project(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'flowline-local-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.factory'), { recursive: true });
  await writeFile(join(root, '.factory/config.json'), JSON.stringify(team, null, 2));
  execFileSync('git', ['init', '-qb', 'main'], { cwd: root });
  const state = join(root, 'state');
  await mkdir(state, { recursive: true });
  const env = { ...process.env, FACTORY_PROJECT: root, FACTORY_STATE: state };

  return {
    root,
    settings: join(state, 'settings.json'),
    env,
    run: (args: string[]) => execFileSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: 'utf8' }),
    inProcess: (script: string) => execFileSync(
      process.execPath,
      ['--input-type=module', '-e', `import { config, currentModels, settingsFile } from ${JSON.stringify(configModule)};\n${script}`],
      { env, encoding: 'utf8' },
    ).trim(),
    teamConfig: async () => JSON.parse(await readFile(join(root, '.factory/config.json'), 'utf8')),
    localSettings: async () => JSON.parse(await readFile(join(state, 'settings.json'), 'utf8')),
  };
}

test('this machine\'s settings win per role and for the editor, and are re-read at every call', async t => {
  const p = await project(t);
  await writeFile(p.settings, JSON.stringify({ models: { planner: 'local/planner' }, editor: ['zed'] }));

  const [before, after, editor] = JSON.parse(p.inProcess(`
    import { writeFileSync } from 'node:fs';
    const out = [currentModels()];
    writeFileSync(settingsFile, JSON.stringify({ models: { planner: 'local/second' } }));
    out.push(currentModels(), config.editor);
    console.log(JSON.stringify(out));
  `));

  assert.equal(before.planner, 'local/planner', 'the local role wins over the team\'s');
  assert.deepEqual(before.coder, { primary: 'team/coder', fallbacks: ['team/spare'], on: ['usage-limit', 'rate-limit', 'unavailable'] }, 'a role the local settings leave out stays the team\'s');
  assert.equal(after.planner, 'local/second', 'a change is picked up without a restart');
  assert.deepEqual(editor, ['zed'], 'the editor set here wins over the team\'s');

  await writeFile(p.settings, JSON.stringify({ models: {} }));
  assert.equal(p.inProcess('console.log(JSON.stringify(config.editor))'), JSON.stringify(team.editor), 'an editor in the team config still works');
  await rm(p.settings);
  assert.equal(p.inProcess('console.log(JSON.stringify([currentModels(), config.editor]))'), JSON.stringify([{ planner: 'team/planner', coder: { primary: 'team/coder', fallbacks: ['team/spare'], on: ['usage-limit', 'rate-limit', 'unavailable'] } }, team.editor]), 'no settings file is no override');
});

test('settings this machine cannot use are refused by name, as the project config is', async t => {
  const p = await project(t);
  const fails = () => assert.throws(() => p.inProcess('console.log(config.base)'), /settings\.json/);

  await writeFile(p.settings, '{ "models": ');
  assert.throws(() => p.inProcess('console.log(config.base)'), /settings\.json: not JSON/);

  await writeFile(p.settings, JSON.stringify({ base: 'other' }));
  fails();

  await writeFile(p.settings, JSON.stringify({ models: { planner: '' } }));
  fails();

  await writeFile(p.settings, JSON.stringify({ editor: [] }));
  fails();
});

test('flowline model writes the scope it is given, and says when a local override keeps winning', async t => {
  const p = await project(t);
  await writeFile(p.settings, JSON.stringify({ models: { planner: 'local/planner', coder: { primary: 'local/coder', fallbacks: ['local/spare'] } } }));

  const team = p.run(['model', 'planner', 'provider/new']);
  assert.match(team, /planner is now provider\/new in \.factory\/config\.json/);
  assert.doesNotMatch(team, /will use provider\/new on its next call/, 'the local override is what it will use');
  assert.match(team, /your local local\/planner for planner in .*settings\.json keeps winning on this machine/);
  assert.equal((await p.teamConfig()).models.planner, 'provider/new');
  assert.equal((await p.localSettings()).models.planner, 'local/planner', 'the team write leaves this machine alone');

  const local = p.run(['model', 'coder', 'provider/local', '--local']);
  assert.match(local, /coder will use provider\/local on its next call, from .*settings\.json/);
  assert.doesNotMatch(local, /keeps winning/);
  assert.deepEqual((await p.localSettings()).models.coder, { primary: 'provider/local', fallbacks: ['local/spare'], on: ['usage-limit', 'rate-limit', 'unavailable'] }, 'the local fallbacks are kept');
  assert.deepEqual((await p.teamConfig()).models.coder, { primary: 'team/coder', fallbacks: ['team/spare'], on: ['usage-limit', 'rate-limit', 'unavailable'] }, 'the team config keeps its own coder');

  const explicit = p.run(['model', 'review', 'provider/review', '--team']);
  assert.match(explicit, /from \.factory\/config\.json/);
  assert.doesNotMatch(explicit, /keeps winning/, 'no local override for review');
  assert.equal((await p.teamConfig()).models.review, 'provider/review');

  assert.throws(() => p.run(['model', 'tester', 'provider/x', '--team', '--local']), /Usage: flowline model/);
});
