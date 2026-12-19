import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { commandsEnv, roleInstruction } from './role-tools.mjs'

const RUN_MINUTES = 30

async function main() {
  const [harness, worktree, prompt] = process.argv.slice(2)
  const declaration = JSON.parse(process.env.FACTORY_ROLE ?? 'null')

  if (!/^[a-z0-9-]+$/.test(harness ?? '') || !worktree || !declaration || !prompt) throw new Error('Invalid harness invocation')

  if (existsSync(join(worktree, '.env'))) throw new Error('Worktree .env is present')

  const { run, checkTool } = await import(`./harnesses/${harness}.mjs`)

  const roleTools = fileURLToPath(new URL('./role-tools.mjs', import.meta.url))

  const checkLine = declaration.check && !checkTool
    ? `\n\nBefore you stop, run: node ${roleTools} check ${worktree}  and fix everything it reports, until it prints Project checks passed.`
    : ''

  const answer = await run({
    worktree,
    prompt: roleInstruction(worktree, declaration.skills, prompt) + checkLine,
    role: declaration,
    models: process.env.FACTORY_MODEL_POLICY && JSON.parse(process.env.FACTORY_MODEL_POLICY),
    env: { ...process.env, ...commandsEnv() },
    signal: AbortSignal.timeout(RUN_MINUTES * 60 * 1000),
  })

  process.stdout.write(answer)
}

main().catch(error => { console.error(error); process.exitCode = 1 })
