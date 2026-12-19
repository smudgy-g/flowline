import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export const DEFAULT_MODELS = { planner: 'claude-opus-5-5', review: 'claude-opus-5-5', coder: 'claude-sonnet-5-5', tester: 'claude-sonnet-5-5' }

const anthropicId = spec => spec?.startsWith('anthropic/') ? spec.slice('anthropic/'.length) : undefined

export function resolveModels(choice, modelRole) {
  const [configured, ...configuredFallbacks] = typeof choice === 'string' ? [choice] : choice ? [choice.primary, ...(choice.fallbacks ?? [])] : []
  const fallback = DEFAULT_MODELS[modelRole]
  const primary = anthropicId(configured) ?? fallback
  const replaced = configured && !anthropicId(configured) ? configured : undefined

  const notices = [
    ...(replaced ? [`${modelRole}: ${replaced} is not an Anthropic model; Claude Code uses ${fallback}.`] : []),
    ...configuredFallbacks.filter(spec => !anthropicId(spec)).map(spec => `${modelRole}: ${spec} is not an Anthropic model; it is dropped from the fallbacks.`),
  ]

  const fallbacks = [...new Set(configuredFallbacks.map(anthropicId).filter(id => id && id !== primary))]

  return { primary, fallbacks, replaced, notices }
}

export function failureReason({ api_error_status: status, result }) {
  const text = String(result ?? '')

  if (status === 401) return 'Claude Code is not signed in: run `flowline login`'

  if (status === 429) {
    if (!/usage limit|hit your limit|limit reached/i.test(text)) return 'Claude Code was rate-limited by Anthropic'

    const reset = /resets?\s+(?:at\s+)?([^\n]+)/i.exec(text)?.[1]

    return `Claude Code hit this subscription's usage limit: Retry when it resets${reset ? ` (${reset.trim()})` : ''}`
  }

  if (status >= 500) return 'Anthropic is unavailable'

  return text || 'Claude Code reported an error'
}

export function answerFrom(stdout, stderr, code) {
  let result

  try { result = JSON.parse(stdout) } catch { throw new Error(`Claude Code failed (${code}): ${(stderr || stdout).slice(-3000)}`) }

  if (result.is_error) throw new Error(failureReason(result))

  return result.result ?? ''
}

const claudePath = () => (process.env.PATH ?? '').split(':').map(dir => join(dir, 'claude')).find(file => existsSync(file)) ?? 'claude'

export function run({ worktree, prompt, role, models, env, signal }) {
  const { primary, fallbacks, notices } = resolveModels(models, role.model)

  const tools = role.tools === 'read' ? 'Read,Grep,Glob,Bash' : 'Read,Grep,Glob,Bash,Edit,Write'

  const args = ['-p', '--dangerously-skip-permissions', '--strict-mcp-config', '--tools', tools, '--model', primary,
    ...(fallbacks.length ? ['--fallback-model', fallbacks.join(',')] : []), '--output-format', 'json']

  return new Promise((resolve, reject) => {
    const child = spawn(claudePath(), args, { cwd: worktree, env: { ...env, DISABLE_AUTOUPDATER: '1' }, signal })
    let stdout = '', stderr = ''

    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.stdin.on('error', () => {})
    child.on('error', error => reject(error.name === 'AbortError' ? new Error('Claude Code did not finish within the time limit') : error))

    child.on('close', code => {
      try { resolve(`${notices.map(notice => `${notice}\n`).join('')}${notices.length ? '\n' : ''}${answerFrom(stdout, stderr, code)}`) } catch (error) { reject(error) }
    })

    child.stdin.end(prompt)
  })
}
