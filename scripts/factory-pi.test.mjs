import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { existsSync, mkdtempSync, mkdirSync, symlinkSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { authorizeTool, capOutput, coderSkills, deletePath, fallbackReason, loadFactoryResources, modelPolicy, MODELS, piDist, promptWithFallback, requireSkills, roleInstruction, roleModel, roleModels, runCheck } from './factory-pi.mjs'

test('Pi SDK resolves from Flowline\'s own install', () => {
  assert.equal(piDist(), realpathSync(join(import.meta.dirname, '../node_modules/@earendil-works/pi-coding-agent/dist')))
})

test('coder selects test and domain skills by changed path; missing skills stop dispatch', () => {
  const coder = {
    always: ['ponytail', 'write-tests'],
    areas: {
      components: { paths: ['components/**', 'app/components/**'], skills: ['write-component'] },
      composables: { paths: ['app/composables/**'], skills: ['write-composable'] },
      server: { paths: ['server/api/**', 'server/middleware/**'], skills: ['write-server-route'] },
    },
  }

  assert.deepEqual(coderSkills(['app/components/Card.vue', 'app/composables/useCard.ts', 'server/api/card.get.ts'], coder),
    ['ponytail', 'write-tests', 'write-component', 'write-composable', 'write-server-route'])
  assert.deepEqual(coderSkills(['shared/utils/card.ts'], coder), ['ponytail', 'write-tests'])
  assert.deepEqual(coderSkills(['server/middleware/auth.ts', 'components/A.vue'], coder), ['ponytail', 'write-tests', 'write-component', 'write-server-route'])
  assert.deepEqual(coderSkills(['app/components/A.vue']), [])
  const emptyDir = mkdtempSync(join(tmpdir(), 'empty-skills-'))

  try {
    assert.throws(() => requireSkills(emptyDir, ['architect']), /Missing \/skill:architect/)
  } finally { rmSync(emptyDir, { recursive: true, force: true }) }
})

test('review instruction includes only the skills its prompt names, not coder-only skills', () => {
  const root = mkdtempSync(join(tmpdir(), 'skills-per-role-'))

  try {
    mkdirSync(join(root, '.agents/skills/review-skill'), { recursive: true })
    mkdirSync(join(root, '.agents/skills/coder-only'), { recursive: true })
    writeFileSync(join(root, '.agents/skills/review-skill/SKILL.md'), 'Review rules here')
    writeFileSync(join(root, '.agents/skills/coder-only/SKILL.md'), 'Coder rules here')

    const instruction = roleInstruction(root, 'review', 'Review the code /skill:review-skill')
    assert.match(instruction, /Review rules here/)
    assert.doesNotMatch(instruction, /Coder rules here/)
    assert.match(instruction, /Review the code review-skill/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('coder instruction gets always and matching areas skills', () => {
  const root = mkdtempSync(join(tmpdir(), 'coder-skills-'))
  const saved = { ...process.env }

  try {
    mkdirSync(join(root, '.agents/skills/ponytail'), { recursive: true })
    mkdirSync(join(root, '.agents/skills/write-tests'), { recursive: true })
    mkdirSync(join(root, '.agents/skills/write-component'), { recursive: true })
    writeFileSync(join(root, '.agents/skills/ponytail/SKILL.md'), 'Ponytail skill')
    writeFileSync(join(root, '.agents/skills/write-tests/SKILL.md'), 'Write tests skill')
    writeFileSync(join(root, '.agents/skills/write-component/SKILL.md'), 'Component skill')
    mkdirSync(join(root, '.agents/skills/review-only'), { recursive: true })
    writeFileSync(join(root, '.agents/skills/review-only/SKILL.md'), 'Review-only skill')

    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root })
    git('init', '-q')
    writeFileSync(join(root, 'app.ts'), 'code')
    git('add', '-A'); git('commit', '-qm', 'base')

    process.env.FACTORY_TASK_GIT = JSON.stringify({ GIT_DIR: join(root, '.git'), GIT_WORK_TREE: root })
    process.env.FACTORY_BASE = 'HEAD'
    process.env.FACTORY_CODER_SKILLS = JSON.stringify({
      always: ['ponytail', 'write-tests'],
      areas: { components: { paths: ['components/**'], skills: ['write-component'] } }
    })

    const instruction = roleInstruction(root, 'coder', 'Build components/Card.vue')
    assert.match(instruction, /Ponytail skill/)
    assert.match(instruction, /Write tests skill/)
    assert.match(instruction, /Component skill/)
    assert.match(instruction, /Follow AGENTS\.md's testing rules/)
    assert.doesNotMatch(instruction, /Review-only skill/)
  } finally {
    process.env = saved
    rmSync(root, { recursive: true, force: true })
  }
})

test('missing named skill throws in roleInstruction', () => {
  const root = mkdtempSync(join(tmpdir(), 'missing-skill-'))

  try {
    assert.throws(() => roleInstruction(root, 'review', '/skill:nonexistent'), /Missing \/skill:nonexistent/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('Pi tool guard restricts writes, symlinks, shell, and review roles', () => {
  const root = mkdtempSync(join(tmpdir(), 'factory-guard-'))

  try {
    mkdirSync(join(root, 'tests'))
    symlinkSync(tmpdir(), join(root, 'escape'))
    const call = (toolName, path) => ({ toolName, input: { path, command: 'touch /tmp/exposed' } })
    assert.equal(authorizeTool(root, 'coder', call('write', 'tests/new.test.ts')), undefined)
    assert.match(authorizeTool(root, 'coder', call('edit', '../outside'))?.reason, /Outside/)
    assert.match(authorizeTool(root, 'coder', call('write', join(tmpdir(), 'outside')))?.reason, /Outside/)
    assert.match(authorizeTool(root, 'coder', call('write', 'escape/other'))?.reason, /Symlink/)
    for (const role of ['planner', 'coder', 'review', 'tester', 'setup'])
      assert.equal(authorizeTool(root, role, call('bash', 'x')), undefined)
    assert.match(authorizeTool(root, 'review', call('write', 'tests/new.test.ts'))?.reason, /Read-only/)
    assert.equal(authorizeTool(root, 'coder', call('check')), undefined)
    assert.equal(authorizeTool(root, 'tester', call('write', 'main_test.go'), [], ['**/*_test.go']), undefined)
    assert.equal(authorizeTool(root, 'review', call('codemode')), undefined) // its calls are guarded one by one
    assert.match(authorizeTool(root, 'review', call('check'))?.reason, /Unapproved/)
    assert.match(authorizeTool(root, 'tester', call('check'))?.reason, /Unapproved/)
    assert.match(authorizeTool(root, 'review', call('write', 'tests/new.test.ts'))?.reason, /Read-only/)
    assert.match(authorizeTool(root, 'tester', call('write', 'app.vue'))?.reason, /Tester/)
    assert.equal(authorizeTool(root, 'setup', call('write', '.factory/sandbox-setup.sh')), undefined)
    assert.equal(authorizeTool(root, 'setup', call('read', 'package.json')), undefined)
    assert.match(authorizeTool(root, 'setup', call('write', '.factory/config.json'))?.reason, /Setup writes only/)
    assert.match(authorizeTool(root, 'setup', call('edit', 'package.json'))?.reason, /Setup writes only/)
    const docs = ['.factory/docs/primitives.yaml', '.factory/docs/context.yaml']
    assert.equal(authorizeTool(root, 'setup', call('write', '.factory/docs/context.yaml'), [], [], docs), undefined)
    assert.match(authorizeTool(root, 'setup', call('write', '.factory/sandbox-setup.sh'), [], [], docs)?.reason, /Setup writes only/)
    assert.match(authorizeTool(root, 'setup', call('write', 'src/lib/http.ts'), [], [], docs)?.reason, /Setup writes only/)
    assert.match(authorizeTool(root, 'coder', call('edit', '.agents/artefacts/factory/history.md'))?.reason, /history is read-only/)
    assert.match(authorizeTool(root, 'coder', call('write', '.agents/artefacts/factory'))?.reason, /history is read-only/)
    assert.match(authorizeTool(root, 'coder', call('edit', '.agents/artefacts/stack/design.md'))?.reason, /history is read-only/)
    assert.equal(authorizeTool(root, 'coder', call('write', '.agents/artefacts/notes.md')), undefined)
    assert.equal(authorizeTool(root, 'coder', call('delete', 'tests')), undefined)
    assert.match(authorizeTool(root, 'coder', call('delete', '.'))?.reason, /Outside/)
    assert.match(authorizeTool(root, 'coder', call('delete', '../outside'))?.reason, /Outside/)
    assert.match(authorizeTool(root, 'coder', call('delete', '.git/HEAD'))?.reason, /Git metadata/)
    assert.match(authorizeTool(root, 'coder', call('delete', 'escape'))?.reason, /Symlink/)
    assert.match(authorizeTool(root, 'coder', call('delete', '.agents/artefacts/factory/history.md'))?.reason, /history is read-only/)
    assert.match(authorizeTool(root, 'review', call('delete', 'tests'))?.reason, /Read-only/)
    assert.match(authorizeTool(root, 'planner', call('delete', 'tests'))?.reason, /Read-only/)
    assert.match(authorizeTool(root, 'tester', call('delete', 'app.vue'), [], ['**/*_test.go'])?.reason, /Tester/)
    assert.equal(authorizeTool(root, 'tester', call('delete', 'main_test.go'), [], ['**/*_test.go']), undefined)
    // Pi drops a leading '@' and expands '~', so these are the home folder and /etc, not the worktree.
    assert.match(authorizeTool(root, 'coder', call('write', '~/.bashrc'))?.reason, /Outside/)
    assert.match(authorizeTool(root, 'coder', call('write', '@/etc/hosts'))?.reason, /Outside/)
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

    for (const role of ['coder', 'tester', 'review']) {
      assert.equal(authorizeTool(root, role, call('read', 'app/page.vue'), [schema]), undefined)
      assert.equal(authorizeTool(root, role, call('grep', undefined), [schema]), undefined) // defaults to the worktree
      assert.equal(authorizeTool(root, role, call('read', join(schema, 'migrations/1.sql')), [schema]), undefined)
      for (const path of ['~/.pi/agent/auth.json', '@/etc/passwd', '../other-task/app.vue', 'escape/secret', join(schema, '..')])
        assert.match(authorizeTool(root, role, call('read', path), [schema])?.reason ?? '', /Outside/, `${role} read ${path}`)
      assert.match(authorizeTool(root, role, call('find', '/'), [schema])?.reason ?? '', /Outside/)
      assert.match(authorizeTool(root, role, call('ls', '~'), [schema])?.reason ?? '', /Outside/)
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
  assert.equal(roleModel('setup'), MODELS.planner)
  assert.equal(roleModel('coder'), MODELS.coder)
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
    const { loader } = await loadFactoryResources(dir, 'coder')
    const bash = loader.getExtensions().extensions.flatMap(e => [...e.tools.values()]).find(t => t.definition.name === 'bash')
    const result = await bash.definition.execute('1', { command: 'echo "$CHECK_SAYS $PATH"' })
    assert.equal(result.content[0].text.trim(), 'from env /project/bin')
    assert.equal(process.env.PATH, saved.PATH)
  } finally {
    process.env = saved
    rmSync(dir, { recursive: true, force: true })
  }
})

test('check runs the commands it is given on the changed code, with their env; model output is capped at 64,000 tokens', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-'))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir })
  const saved = { ...process.env }

  try {
    git('init', '-q')
    writeFileSync(join(dir, 'a.ts'), 'one')
    git('add', '-A'); git('commit', '-qm', 'base')
    writeFileSync(join(dir, 'a.ts'), 'two')
    writeFileSync(join(dir, 'notes.md'), 'n')
    Object.assign(process.env, {
      FACTORY_TASK_GIT: JSON.stringify({ GIT_DIR: join(dir, '.git'), GIT_WORK_TREE: dir }),
      FACTORY_BASE: 'HEAD',
      FACTORY_CHANGED_CODE: JSON.stringify(['**/*.ts']),
      FACTORY_COMMANDS_ENV: JSON.stringify({ CHECK_SAYS: 'from env' }),
      FACTORY_CHECK_COMMANDS: JSON.stringify([
        ['node', '-e', 'require("fs").writeFileSync(".git/seen", process.argv.slice(1).join(" ") + "|" + process.env.CHECK_SAYS)', '{changedCode}'],
        ['node', '-e', 'console.error("lint: bad"); process.exit(2)'],
      ]),
    })
    assert.match(await runCheck(dir), /^node -e .*: failed\nlint: bad/)
    assert.equal(execFileSync('cat', [join(dir, '.git/seen')], { encoding: 'utf8' }), 'a.ts|from env')
    process.env.FACTORY_CHECK_COMMANDS = JSON.stringify([['true']])
    assert.equal(await runCheck(dir), 'Project checks passed')
    assert.equal(capOutput({ id: 'm', maxTokens: 128000 }).maxTokens, 64000)
    assert.equal(capOutput({ id: 'm', maxTokens: 8192 }).maxTokens, 8192)
  } finally {
    process.env = saved
    rmSync(dir, { recursive: true, force: true })
  }
})
