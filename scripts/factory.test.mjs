import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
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

const withFakeClaude = (role, run) => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-claude-'))
  writeFileSync(join(dir, 'claude'), '#!/bin/sh\nnode -e "process.stdout.write(JSON.stringify({ is_error: false, result: require(\'fs\').readFileSync(0, \'utf8\') }))"\n')
  chmodSync(join(dir, 'claude'), 0o755)

  return spawnSync(process.execPath, [join(import.meta.dirname, 'factory.mjs'), 'claude-code', dir, 'the prompt'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FACTORY_ROLE: JSON.stringify({ skills: 'named', tools: 'write', model: 'coder', ...role }) },
  })
}

test('the master adds the role-tools check line for a harness with no check tool of its own, only when the role has check', () => {
  const worktree = (result) => result.stdout.match(/check (\S+) {2}and fix/)?.[1]
  const withCheck = withFakeClaude({ check: true })
  assert.equal(withCheck.status, 0)
  assert.match(withCheck.stdout, /^the prompt\n\nBefore you stop, run: node \S+\/scripts\/role-tools\.mjs check \S+ {2}and fix everything it reports, until it prints Project checks passed\.$/)
  assert.ok(worktree(withCheck))
  assert.equal(withFakeClaude({ check: false }).stdout, 'the prompt')
})

test('Pi has its own check tool, so its prompt gets no line', async () => {
  assert.equal((await import('./harnesses/pi.mjs')).checkTool, true)
  assert.equal((await import('./harnesses/claude-code.mjs')).checkTool, undefined)
})
