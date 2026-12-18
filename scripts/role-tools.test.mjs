import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { coderSkills, requireSkills, roleInstruction, runCheck } from './role-tools.mjs'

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

    const instruction = roleInstruction(root, 'named', 'Review the code /skill:review-skill')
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
    assert.throws(() => roleInstruction(root, 'named', '/skill:nonexistent'), /Missing \/skill:nonexistent/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('check runs the commands it is given on the changed code, with their env', async () => {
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
  } finally {
    process.env = saved
    rmSync(dir, { recursive: true, force: true })
  }
})
