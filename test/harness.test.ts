import assert from 'node:assert/strict';
import test from 'node:test';
import './workflow-profile.ts';
import { piHarness } from '../src/harness.ts';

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
