import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { answerFrom, DEFAULT_MODELS, failureReason, resolveModels, run } from './claude-code.mjs'

const fakeClaude = (reply, { delay = 0 } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-code-'))
  writeFileSync(join(dir, 'reply.json'), JSON.stringify(reply))
  writeFileSync(join(dir, 'claude'), `#!/bin/sh\necho "$@" >"${dir}/args"\ncat >"${dir}/stdin"\necho "$DISABLE_AUTOUPDATER $MARKER" >"${dir}/env"\n[ ${delay} -gt 0 ] && sleep ${delay}\ncat "${dir}/reply.json"\n`)
  chmodSync(join(dir, 'claude'), 0o755)
  return { dir, read: file => readFileSync(join(dir, file), 'utf8') }
}

const call = (fake, role, models, extra = {}) => {
  const previous = process.env.PATH
  process.env.PATH = `${fake.dir}:${previous}`

  return run({ worktree: fake.dir, prompt: 'do it', role, models, env: { ...process.env, MARKER: 'commands-env' }, ...extra }).finally(() => { process.env.PATH = previous })
}

const writer = { tools: 'write', check: true, writes: 'worktree', model: 'coder', skills: 'coder' }
const reader = { tools: 'read', check: false, writes: 'nothing', model: 'review', skills: 'named' }

test('Claude Code gets the prompt on stdin, the role\'s tools, its model and fallbacks, JSON output, no updates, and the commands environment', async () => {
  const fake = fakeClaude({ type: 'result', is_error: false, result: 'done' })
  const answer = await call(fake, writer, { primary: 'anthropic/claude-sonnet-5-5', fallbacks: ['anthropic/claude-opus-5-5'], on: [] })
  assert.equal(answer, 'done')
  assert.equal(fake.read('stdin'), 'do it')
  assert.equal(fake.read('args').trim(), '-p --dangerously-skip-permissions --strict-mcp-config --tools Read,Grep,Glob,Bash,Edit,Write --model claude-sonnet-5-5 --fallback-model claude-opus-5-5 --output-format json')
  assert.equal(fake.read('env').trim(), '1 commands-env')
})

test('a read role gets no Edit or Write, and no fallback flag without fallbacks', async () => {
  const fake = fakeClaude({ type: 'result', is_error: false, result: 'ok' })
  await call(fake, reader, undefined)
  assert.equal(fake.read('args').trim(), `-p --dangerously-skip-permissions --strict-mcp-config --tools Read,Grep,Glob,Bash --model ${DEFAULT_MODELS.review} --output-format json`)
})

test('a model of another provider is replaced by the role\'s default with a notice that opens the answer; fallbacks of another provider are dropped', async () => {
  const fake = fakeClaude({ type: 'result', is_error: false, result: 'done' })
  const answer = await call(fake, writer, { primary: 'openai/gpt-6.1-terra', fallbacks: ['openai/gpt-6', 'anthropic/claude-opus-5-5', 'anthropic/claude-opus-5-5'], on: [] })
  assert.match(answer, /^coder: openai\/gpt-6\.1-terra is not an Anthropic model; Claude Code uses claude-sonnet-5-5\.\ncoder: openai\/gpt-6 is not an Anthropic model; it is dropped from the fallbacks\.\n\ndone$/)
  assert.match(fake.read('args'), /--model claude-sonnet-5-5 --fallback-model claude-opus-5-5 --output-format/)
})

test('models resolve to Claude Code\'s defaults when none is configured, and a bare id counts as another provider\'s', () => {
  assert.deepEqual(resolveModels(undefined, 'planner'), { primary: 'claude-opus-5-5', fallbacks: [], replaced: undefined, notices: [] })
  assert.equal(resolveModels(undefined, 'tester').primary, 'claude-sonnet-5-5')
  assert.equal(resolveModels('anthropic/claude-opus-5-5', 'coder').primary, 'claude-opus-5-5')
  assert.equal(resolveModels('claude-opus-5-5', 'coder').replaced, 'claude-opus-5-5')
})

test('a JSON error result becomes the reason decision 9 names', () => {
  assert.equal(failureReason({ api_error_status: 401, result: 'Not logged in · Please run /login' }), 'Claude Code is not signed in: run `flowline login`')
  assert.equal(failureReason({ api_error_status: 429, result: "You've hit your usage limit · resets 3pm (Europe/Paris)" }), "Claude Code hit this subscription's usage limit: Retry when it resets (3pm (Europe/Paris))")
  assert.equal(failureReason({ api_error_status: 429, result: 'usage limit reached' }), "Claude Code hit this subscription's usage limit: Retry when it resets")
  assert.equal(failureReason({ api_error_status: 429, result: 'Too many requests' }), 'Claude Code was rate-limited by Anthropic')
  assert.equal(failureReason({ api_error_status: 529, result: 'Overloaded' }), 'Anthropic is unavailable')
  assert.equal(failureReason({ api_error_status: 503, result: '' }), 'Anthropic is unavailable')
  assert.equal(failureReason({ api_error_status: null, result: 'Max turns reached' }), 'Max turns reached')
})

test('an error result fails the call with that reason, and output that is not JSON fails it with the exit status and stderr', async () => {
  await assert.rejects(call(fakeClaude({ type: 'result', is_error: true, api_error_status: 401, result: 'Not logged in' }), writer, undefined), /Claude Code is not signed in: run `flowline login`/)
  assert.throws(() => answerFrom('boom', 'segfault', 139), /Claude Code failed \(139\): segfault/)
})

test('the call is killed when the time limit aborts it', async () => {
  const fake = fakeClaude({ type: 'result', is_error: false, result: 'late' }, { delay: 5 })
  await assert.rejects(call(fake, writer, undefined, { signal: AbortSignal.timeout(200) }), /Claude Code did not finish within the time limit/)
})
