import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const factory = (harness, worktree) => spawnSync(process.execPath, [join(import.meta.dirname, 'factory.mjs'), harness, worktree, 'prompt'], {
  encoding: 'utf8',
  env: { ...process.env, FACTORY_ROLE: JSON.stringify({ skills: 'named' }) },
})

test('the master script refuses a harness name that could leave its folder', () => {
  const result = factory('../evil', tmpdir())
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Invalid harness invocation/)
})

test('the master script refuses a worktree with a .env before loading any harness', () => {
  const worktree = mkdtempSync(join(tmpdir(), 'factory-env-'))
  writeFileSync(join(worktree, '.env'), 'SECRET=1')
  const result = factory('pi', worktree)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Worktree \.env is present/)
})
