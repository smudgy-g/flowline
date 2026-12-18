import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { existsSync, mkdtempSync, mkdirSync, symlinkSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { authorizeTool, capOutput, deletePath, fallbackReason, loadFactoryResources, modelPolicy, MODELS, piDist, promptWithFallback, roleModel, roleModels } from './factory-pi.mjs'

test('Pi SDK resolves from Flowline\'s own install', () => {
  assert.equal(piDist(), realpathSync(join(import.meta.dirname, '../node_modules/@earendil-works/pi-coding-agent/dist')))
})

test('Pi tool guard restricts writes, symlinks, shell, and review roles', () => {
  const root = mkdtempSync(join(tmpdir(), 'factory-guard-'))
  const coder = { tools: 'write', check: true, writes: 'worktree', paths: [] }
  const review = { tools: 'read', check: false, writes: 'nothing', paths: [] }
  const planner = { tools: 'read', check: false, writes: 'nothing', paths: [] }
  const tester = (paths) => ({ tools: 'write', check: false, writes: 'tests', paths })
  const setup = (paths) => ({ tools: 'write', check: false, writes: 'setup', paths })

  try {
    mkdirSync(join(root, 'tests'))
    symlinkSync(tmpdir(), join(root, 'escape'))
    const call = (toolName, path) => ({ toolName, input: { path, command: 'touch /tmp/exposed' } })
    assert.equal(authorizeTool(root, coder, call('write', 'tests/new.test.ts')), undefined)
    assert.match(authorizeTool(root, coder, call('edit', '../outside'))?.reason, /Outside/)
    assert.match(authorizeTool(root, coder, call('write', join(tmpdir(), 'outside')))?.reason, /Outside/)
    assert.match(authorizeTool(root, coder, call('write', 'escape/other'))?.reason, /Symlink/)
    for (const decl of [planner, coder, review, tester([]), setup([])])
      assert.equal(authorizeTool(root, decl, call('bash', 'x')), undefined)
    assert.match(authorizeTool(root, review, call('write', 'tests/new.test.ts'))?.reason, /Read-only/)
    assert.equal(authorizeTool(root, coder, call('check')), undefined)
    assert.equal(authorizeTool(root, tester(['**/*_test.go']), call('write', 'main_test.go')), undefined)
    assert.equal(authorizeTool(root, review, call('codemode')), undefined)
    assert.match(authorizeTool(root, review, call('check'))?.reason, /Unapproved/)
    assert.match(authorizeTool(root, tester([]), call('check'))?.reason, /Unapproved/)
    assert.match(authorizeTool(root, review, call('write', 'tests/new.test.ts'))?.reason, /Read-only/)
    assert.match(authorizeTool(root, tester([]), call('write', 'app.vue'))?.reason, /Tester/)

    const defaultSetup = setup(['.factory/sandbox-setup.sh', '.factory/sandbox-proposal.json',
      '.factory/acceptance/stage.sh', '.factory/acceptance/run.sh', '.factory/acceptance-proposal.json',
      '.factory/docs/primitives.yaml', '.factory/docs/context.yaml', 'AGENTS.md'])

    assert.equal(authorizeTool(root, defaultSetup, call('write', '.factory/sandbox-setup.sh')), undefined)
    assert.equal(authorizeTool(root, defaultSetup, call('read', 'package.json')), undefined)
    assert.match(authorizeTool(root, defaultSetup, call('write', '.factory/config.json'))?.reason, /Setup writes only/)
    assert.match(authorizeTool(root, defaultSetup, call('edit', 'package.json'))?.reason, /Setup writes only/)

    const docs = setup(['.factory/docs/primitives.yaml', '.factory/docs/context.yaml'])
    assert.equal(authorizeTool(root, docs, call('write', '.factory/docs/context.yaml')), undefined)
    assert.match(authorizeTool(root, docs, call('write', '.factory/sandbox-setup.sh'))?.reason, /Setup writes only/)
    assert.match(authorizeTool(root, docs, call('write', 'src/lib/http.ts'))?.reason, /Setup writes only/)
    assert.match(authorizeTool(root, coder, call('edit', '.agents/artefacts/factory/history.md'))?.reason, /history is read-only/)
    assert.match(authorizeTool(root, coder, call('write', '.agents/artefacts/factory'))?.reason, /history is read-only/)
    assert.match(authorizeTool(root, coder, call('edit', '.agents/artefacts/stack/design.md'))?.reason, /history is read-only/)
    assert.equal(authorizeTool(root, coder, call('write', '.agents/artefacts/notes.md')), undefined)
    assert.equal(authorizeTool(root, coder, call('delete', 'tests')), undefined)
    assert.match(authorizeTool(root, coder, call('delete', '.'))?.reason, /Outside/)
    assert.match(authorizeTool(root, coder, call('delete', '../outside'))?.reason, /Outside/)
    assert.match(authorizeTool(root, coder, call('delete', '.git/HEAD'))?.reason, /Git metadata/)
    assert.match(authorizeTool(root, coder, call('delete', 'escape'))?.reason, /Symlink/)
    assert.match(authorizeTool(root, coder, call('delete', '.agents/artefacts/factory/history.md'))?.reason, /history is read-only/)
    assert.match(authorizeTool(root, review, call('delete', 'tests'))?.reason, /Read-only/)
    assert.match(authorizeTool(root, planner, call('delete', 'tests'))?.reason, /Read-only/)
    assert.match(authorizeTool(root, tester(['**/*_test.go']), call('delete', 'app.vue'))?.reason, /Tester/)
    assert.equal(authorizeTool(root, tester(['**/*_test.go']), call('delete', 'main_test.go')), undefined)
    assert.match(authorizeTool(root, coder, call('write', '~/.bashrc'))?.reason, /Outside/)
    assert.match(authorizeTool(root, coder, call('write', '@/etc/hosts'))?.reason, /Outside/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('delete removes a file or an empty directory, never a non-empty one', () => {
  const root = mkdtempSync(join(tmpdir(), 'factory-delete-'))

  try {
    mkdirSync(join(root, 'dir'))
    writeFileSync(join(root, 'dir/file.ts'), '')
    assert.throws(() => deletePath(root, 'dir'), /not empty/)
    assert.equal(deletePath(root, 'dir/file.ts'), 'Deleted dir/file.ts')
    assert.equal(deletePath(root, 'dir'), 'Deleted dir')
    assert.equal(existsSync(join(root, 'dir')), false)
    assert.throws(() => deletePath(root, 'dir'), /does not exist/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('Pi tool guard confines reads to the worktree and the migrations repo', () => {
  const root = mkdtempSync(join(tmpdir(), 'factory-guard-'))
  const schema = mkdtempSync(join(tmpdir(), 'factory-schema-'))

  try {
    mkdirSync(join(root, 'app'))
    symlinkSync(tmpdir(), join(root, 'escape'))

    const call = (toolName, path) => ({ toolName, input: path === undefined ? { pattern: 'x' } : { path, pattern: 'x' } })

    const decls = [
      { tools: 'write', check: true, writes: 'worktree', paths: [] },
      { tools: 'write', check: false, writes: 'tests', paths: [] },
      { tools: 'read', check: false, writes: 'nothing', paths: [] },
    ]

    for (const decl of decls) {
      assert.equal(authorizeTool(root, decl, call('read', 'app/page.vue'), [schema]), undefined)
      assert.equal(authorizeTool(root, decl, call('grep', undefined), [schema]), undefined)
      assert.equal(authorizeTool(root, decl, call('read', join(schema, 'migrations/1.sql')), [schema]), undefined)
      for (const path of ['~/.pi/agent/auth.json', '@/etc/passwd', '../other-task/app.vue', 'escape/secret', join(schema, '..')])
        assert.match(authorizeTool(root, decl, call('read', path), [schema])?.reason ?? '', /Outside/, `read ${path}`)
      assert.match(authorizeTool(root, decl, call('find', '/'), [schema])?.reason ?? '', /Outside/)
      assert.match(authorizeTool(root, decl, call('ls', '~'), [schema])?.reason ?? '', /Outside/)
    }
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(schema, { recursive: true, force: true }) }
})

test('provider limits and outages are classified without treating bad credentials as failover', () => {
  assert.equal(fallbackReason('insufficient_quota'), 'usage-limit')
  assert.equal(fallbackReason('429 Too Many Requests: rate limit'), 'rate-limit')
  assert.equal(fallbackReason('503 service unavailable'), 'unavailable')
  assert.equal(fallbackReason('500 Internal Server Error'), 'unavailable')
  assert.equal(fallbackReason('read ECONNRESET'), 'unavailable')
  assert.equal(fallbackReason('401 invalid api key'), undefined)
  assert.equal(fallbackReason('model not found'), undefined)
  assert.deepEqual(modelPolicy('provider/model', 'default'), {
    primary: 'provider/model', fallbacks: [], on: ['usage-limit', 'rate-limit', 'unavailable'],
  })
})

test('the setup agent defaults to the planner model its login is checked for', () => {
  assert.equal(roleModel({ model: 'planner' }), MODELS.planner)
  assert.equal(roleModel({ model: 'coder' }), MODELS.coder)
})

test('each role\'s models in effect name their provider, fallbacks and defaults included', () => {
  assert.deepEqual(roleModels({ planner: { primary: 'anthropic/one', fallbacks: ['two'] } }, ['planner', 'tester']), {
    planner: ['anthropic/one', 'openai-codex/two'],
    tester: [`openai-codex/${MODELS.tester}`],
  })
})

test('fallback walks configured models only for selected provider errors and keeps the session', async () => {
  const used = []

  const session = {
    messages: [],
    async setModel(model) { used.push(model.id) },
    async prompt() {
      this.messages.push(used.length < 2
        ? { role: 'assistant', stopReason: 'error', errorMessage: used.length ? '503 unavailable' : '429 rate limit' }
        : { role: 'assistant', stopReason: 'end_turn' })
    },
  }

  const choice = { primary: 'first', fallbacks: ['second', 'third'], on: ['rate-limit', 'unavailable'] }
  const chosen = await promptWithFallback(session, 'work', choice, id => ({ id }))
  assert.equal(chosen.id, 'third')
  assert.deepEqual(used, ['second', 'third'])
  used.length = 0
  session.messages = []
  await assert.rejects(promptWithFallback(session, 'work', { ...choice, on: ['usage-limit'] }, id => ({ id })), /429 rate limit/)
  assert.deepEqual(used, [])
  session.messages = []

  session.prompt = async function () { this.messages.push({ role: 'assistant', stopReason: 'error', errorMessage: '401 invalid key' }) }

  await assert.rejects(promptWithFallback(session, 'work', choice, id => ({ id })), /401 invalid key/)
  assert.deepEqual(used, [])
})

test("agents' bash runs with the project's commands.env, and the runner's own PATH is untouched", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bash-'))
  const saved = { ...process.env }

  try {
    process.env.FACTORY_COMMANDS_ENV = JSON.stringify({ CHECK_SAYS: 'from env', PATH: '/project/bin' })
    const { loader } = await loadFactoryResources(dir, { tools: 'write', check: true, writes: 'worktree', paths: [] })
    const bash = loader.getExtensions().extensions.flatMap(e => [...e.tools.values()]).find(t => t.definition.name === 'bash')
    const result = await bash.definition.execute('1', { command: 'echo "$CHECK_SAYS $PATH"' })
    assert.equal(result.content[0].text.trim(), 'from env /project/bin')
    assert.equal(process.env.PATH, saved.PATH)
  } finally {
    process.env = saved
    rmSync(dir, { recursive: true, force: true })
  }
})

test('model output is capped at 64,000 tokens', () => {
    assert.equal(capOutput({ id: 'm', maxTokens: 128000 }).maxTokens, 64000)
    assert.equal(capOutput({ id: 'm', maxTokens: 8192 }).maxTokens, 8192)
})

