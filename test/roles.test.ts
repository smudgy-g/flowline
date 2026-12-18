import assert from 'node:assert/strict';
import test from 'node:test';
import { ROLES, type RoleName } from '../src/roles.ts';

test('the five roles are declared with their fields', () => {
  assert.deepEqual(ROLES.planner, { tools: 'read', check: false, writes: 'nothing', model: 'planner', skills: 'named' });
  assert.deepEqual(ROLES.review,  { tools: 'read', check: false, writes: 'nothing', model: 'review',  skills: 'named' });
  assert.deepEqual(ROLES.coder,   { tools: 'write', check: true,  writes: 'worktree', model: 'coder',   skills: 'coder' });
  assert.deepEqual(ROLES.tester,  { tools: 'write', check: false, writes: 'tests',    model: 'tester',  skills: 'named' });
  assert.deepEqual(ROLES.setup,   { tools: 'write', check: false, writes: 'setup',    model: 'planner', skills: 'named' });
});

test('every role name is a key of ROLES', () => {
  const names: RoleName[] = ['planner', 'review', 'coder', 'tester', 'setup'];
  assert.deepEqual(Object.keys(ROLES).sort(), names.sort());
});

test('only the coder has the check tool', () => {
  for (const [name, role] of Object.entries(ROLES))
    assert.equal(role.check, name === 'coder', `${name}.check`);
});

test('setup borrows the planner model', () => {
  assert.equal(ROLES.setup.model, 'planner');
});

test('only the coder has coder skills', () => {
  for (const [name, role] of Object.entries(ROLES))
    assert.equal(role.skills, name === 'coder' ? 'coder' : 'named', `${name}.skills`);
});
