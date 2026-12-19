import { existsSync, readFileSync } from 'node:fs'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { join, matchesGlob } from 'node:path'

export function gitOptions(worktree) {
  const registration = JSON.parse(process.env.FACTORY_TASK_GIT || '{}')

  if (!registration.GIT_DIR || registration.GIT_WORK_TREE !== worktree) throw new Error('Missing trusted Git registration')

  return { cwd: worktree, encoding: 'utf8', env: { ...process.env, ...registration } }
}

export function changedPaths(worktree) {
  return [...new Set([
    ...execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], gitOptions(worktree))
      .split('\n').filter(Boolean).map(line => line.slice(3)),
    ...execFileSync('git', ['diff', '--name-only', `${process.env.FACTORY_BASE}...HEAD`], gitOptions(worktree))
      .split('\n').filter(Boolean),
  ])]
}

export const commandsEnv = () => JSON.parse(process.env.FACTORY_COMMANDS_ENV ?? '{}')

export async function runCheck(worktree, signal) {
  signal?.throwIfAborted()
  const globs = JSON.parse(process.env.FACTORY_CHANGED_CODE ?? '[]')
  const env = { ...process.env, ...commandsEnv() }
  const code = changedPaths(worktree).filter(f => existsSync(join(worktree, f)) && globs.some(g => matchesGlob(f, g)))

  for (const command of JSON.parse(process.env.FACTORY_CHECK_COMMANDS ?? '[]')) {
    if (command.includes('{changedCode}') && !code.length) continue

    const [bin, ...args] = command.flatMap(a => a === '{changedCode}' ? code : [a])

    try {
      await promisify(execFile)(bin, args, { cwd: worktree, env, signal, maxBuffer: 64 * 1024 * 1024 })
    } catch (error) {
      signal?.throwIfAborted()
      return `${command.join(' ')}: failed\n${`${error.stdout ?? ''}${error.stderr || error.message}`.slice(-6000)}`
    }
  }

  return 'Project checks passed'
}

export function requireSkills(worktree, names) {
  return names.map(name => {
    const filePath = join(worktree, '.agents/skills', name, 'SKILL.md')

    if (!existsSync(filePath)) throw new Error(`Missing /skill:${name} in factory worktree`)

    return filePath
  })
}

const coderConfig = () => JSON.parse(process.env.FACTORY_CODER_SKILLS ?? '{"always":[],"areas":{}}')

export function coderSkills(paths, { always, areas } = coderConfig()) {
  const touched = Object.values(areas).filter(area => paths.some(path => area.paths.some(glob => matchesGlob(path, glob))))
  return [...new Set([...always, ...touched.flatMap(area => area.skills)])]
}

export function roleInstruction(worktree, skills, prompt) {
  const named = [...prompt.matchAll(/\/skill:([a-z0-9-]+)/g)].map(match => match[1])

  const withSkills = (skillPaths, rules = '') =>
    `${skillPaths.map(path => readFileSync(path, 'utf8')).join('\n\n')}\n\n${rules}${prompt.replace(/\/skill:([a-z0-9-]+)/g, '$1')}`

  if (skills === 'coder') {
    const paths = changedPaths(worktree)
    const planned = prompt.match(/[\w@.()[\]-]+(?:\/[\w@.()[\]-]+)+/g) ?? []
    const allSkills = requireSkills(worktree, [...new Set([...named, ...coderSkills([...paths, ...planned])])])
    return withSkills(allSkills, "Follow AGENTS.md's testing rules.\n\n")
  }

  return named.length ? withSkills(requireSkills(worktree, named)) : prompt
}

if (process.argv[2] === 'check' && process.argv[3]) {
  const result = await runCheck(process.argv[3])
  process.stdout.write(result)
}

if (process.argv[2] === 'skills' && process.argv[3]) requireSkills(process.argv[3], JSON.parse(process.argv[4]))
