import assert from 'node:assert/strict';
import test from 'node:test';
import './workflow-profile.ts';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { claudeCodeHarness, claudeModels, harness, piHarness } from '../src/harness.ts';
import { setLocalHarness, settingsFile } from '../src/config.ts';

test('Pi command() returns argv with the master script, its own name, worktree and prompt but no role, and FACTORY_ROLE carries the declaration', async () => {
  const role = { tools: 'write' as const, check: true, writes: 'worktree' as const, model: 'coder' as const, skills: 'coder' as const, paths: [] as string[] };
  const result = await piHarness.command({ worktree: '/work', prompt: 'do it', role, vars: {} });
  assert.equal(result.argv.length, 4);
  assert.match(result.argv[0], /factory\.mjs$/);
  assert.equal(result.argv[1], 'pi');
  assert.equal(result.argv[2], '/work');
  assert.equal(result.argv[3], 'do it');
  assert.deepEqual(JSON.parse(result.env.FACTORY_ROLE), role);
});

test('Pi command() vars override its own variables', async () => {
  const role = { tools: 'read' as const, check: false, writes: 'nothing' as const, model: 'planner' as const, skills: 'named' as const, paths: [] as string[] };
  const vars = { FACTORY_READABLE: '[]', FACTORY_MODEL_POLICY: '{"primary":"x"}' };
  const result = await piHarness.command({ worktree: '/w', prompt: 'p', role, vars });
  assert.equal(result.env.FACTORY_READABLE, '[]');
  assert.equal(result.env.FACTORY_MODEL_POLICY, '{"primary":"x"}');
});

test('Pi command() tester and setup paths are in the declaration', async () => {
  const testerRole = { tools: 'write' as const, check: false, writes: 'tests' as const, model: 'tester' as const, skills: 'named' as const, paths: ['.flowline-check/**'] };
  const result = await piHarness.command({ worktree: '/w', prompt: 'p', role: testerRole, vars: {} });
  assert.deepEqual(JSON.parse(result.env.FACTORY_ROLE).paths, ['.flowline-check/**']);

  const setupRole = { tools: 'write' as const, check: false, writes: 'setup' as const, model: 'planner' as const, skills: 'named' as const, paths: ['.factory/sandbox-setup.sh'] };
  const r2 = await piHarness.command({ worktree: '/w', prompt: 'p', role: setupRole, vars: {} });
  assert.deepEqual(JSON.parse(r2.env.FACTORY_ROLE).paths, ['.factory/sandbox-setup.sh']);
});

test('Claude Code command() names its adapter, and its setup half is the pinned claude kit with Flowline\'s Node mixin, no secrets, nothing after create and no mounts', async () => {
  const role = { tools: 'read' as const, check: false, writes: 'nothing' as const, model: 'review' as const, skills: 'named' as const, paths: [] as string[] };
  const result = await claudeCodeHarness.command({ worktree: '/work', prompt: 'do it', role, vars: { A: 'b' } });
  assert.match(result.argv[0], /factory\.mjs$/);
  assert.deepEqual(result.argv.slice(1), ['claude-code', '/work', 'do it']);
  assert.equal(result.env.A, 'b');
  const { setup } = claudeCodeHarness;
  assert.equal(setup.kit, 'docker.io/sbx/claude:2.1.352');
  assert.equal(setup.mixins.length, 1);
  assert.ok(setup.mixins[0].endsWith('/kits/flowline-node/'));
  assert.ok(existsSync(join(setup.mixins[0], 'flowline-node.yaml')) && existsSync(join(setup.mixins[0], 'flowline-node.dockerfile')));
  assert.deepEqual(setup.secrets('fx-a', undefined), []);
  assert.deepEqual(setup.mounts(), []);
  await setup.after('a', 'fx-a', undefined);
  assert.deepEqual(piHarness.setup.mixins, []);
  assert.deepEqual(piHarness.setup.kitHosts, []);
});

test('harness() is Pi until this machine\'s settings say claude-code, and the status line shows the models that will run', async () => {
  await mkdir(dirname(settingsFile), { recursive: true });
  assert.equal(harness(), piHarness);
  await setLocalHarness('claude-code');
  assert.equal(harness(), claudeCodeHarness);
  await writeFile(settingsFile, JSON.stringify({ harness: 'claude-code', models: { coder: 'openai/gpt-6.1-terra', planner: 'anthropic/claude-sonnet-5-5' } }));
  const models = await claudeModels();
  assert.equal(models.coder.primary, 'claude-sonnet-5-5');
  assert.equal(models.coder.replaced, 'openai/gpt-6.1-terra');
  assert.equal(models.planner.primary, 'claude-sonnet-5-5');
  assert.equal(models.planner.replaced, undefined);
  assert.equal(models.review.primary, 'claude-opus-5-5');
  await writeFile(settingsFile, JSON.stringify({ harness: 'codex' }));
  assert.throws(() => harness(), /harness/);
  await rm(settingsFile);
  assert.equal(harness(), piHarness);
});
