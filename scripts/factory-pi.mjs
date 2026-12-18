import { existsSync, lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, join, matchesGlob, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runCheck, requireSkills, roleInstruction, commandsEnv } from './role-tools.mjs'

const readable = JSON.parse(process.env.FACTORY_READABLE ?? '[]')

function toolPath(root, path = '.') {
  let p = path.startsWith('@') ? path.slice(1) : path

  if (p === '~' || p.startsWith('~/')) p = homedir() + p.slice(1)

  return resolve(root, p)
}

function realish(file) {
  let p = file, rest = ''

  while (!existsSync(p)) { rest = join(basename(p), rest); p = dirname(p) }

  return join(realpathSync(p), rest)
}

export const SETUP_FILES = ['.factory/sandbox-setup.sh', '.factory/sandbox-proposal.json',
  '.factory/acceptance/stage.sh', '.factory/acceptance/run.sh', '.factory/acceptance-proposal.json',
  '.factory/docs/primitives.yaml', '.factory/docs/context.yaml', 'AGENTS.md']

const inside = (dir, file) => file === dir || file.startsWith(`${dir}${sep}`)

export function authorizeTool(worktree, declaration, event, readRoots = readable) {
  if (event.toolName === 'codemode') return undefined

  if (event.toolName === 'check') return declaration.check ? undefined : { block: true, reason: 'Unapproved tool' }

  if (event.toolName === 'bash') return undefined

  if (!['read', 'grep', 'find', 'ls', 'edit', 'write', 'delete'].includes(event.toolName))
    return { block: true, reason: 'Unapproved tool' }

  const root = realpathSync(worktree)

  if (!['edit', 'write', 'delete'].includes(event.toolName)) {
    const target = realish(toolPath(root, event.input.path))
    const roots = [root, ...readRoots.filter(existsSync).map(dir => realpathSync(dir))]
    return roots.some(dir => inside(dir, target)) ? undefined : { block: true, reason: 'Outside worktree' }
  }

  if (declaration.tools === 'read') return { block: true, reason: 'Read-only role' }

  if (declaration.writes === 'setup') {
    const paths = declaration.paths ?? []

    if (!paths.includes(relative(root, toolPath(root, event.input.path))))
      return { block: true, reason: `Setup writes only ${paths.join(' and ')}` }
  }

  const file = toolPath(root, event.input.path)
  const local = relative(root, file)

  if (!local || local === '..' || local.startsWith(`..${sep}`) || file.startsWith(`${root}${sep}`) === false)
    return { block: true, reason: 'Outside worktree' }

  if (local.split(sep).includes('.git')) return { block: true, reason: 'Git metadata is read-only' }

  let parent = file

  while (parent !== root) {
    if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink())
      return { block: true, reason: 'Symlink in write path' }

    parent = dirname(parent)
  }

  const records = ['factory', 'stack'].map(name => join('.agents', 'artefacts', name))

  if (records.some(dir => local === dir || local.startsWith(`${dir}${sep}`)))
    return { block: true, reason: 'Factory history is read-only' }

  if (declaration.writes === 'tests') {
    const tests = declaration.paths ?? []

    if (!tests.some(pattern => matchesGlob(local, pattern)))
      return { block: true, reason: 'Tester writes tests only' }
  }

  return undefined
}

export function deletePath(worktree, path) {
  const file = toolPath(realpathSync(worktree), path)
  const stat = lstatSync(file, { throwIfNoEntry: false })

  if (!stat) throw new Error(`${path} does not exist`)

  if (!stat.isDirectory()) unlinkSync(file)
  else if (readdirSync(file).length) throw new Error(`${path} is not empty: delete its files first`)
  else rmdirSync(file)

  return `Deleted ${path}`
}

export const projectBash = (sdk, worktree) =>
  sdk.createBashToolDefinition(worktree, { spawnHook: context => ({ ...context, env: { ...context.env, ...commandsEnv() } }) })

export const piDist = () => dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent')))

export async function loadFactoryResources(worktree, declaration = { tools: 'read', check: false, writes: 'nothing', paths: [] }) {
  const dist = piDist()

  const sdk = await import(pathToFileURL(join(dist, 'index.js')).href)

  const { Type } = await import(pathToFileURL(createRequire(join(dist, 'index.js')).resolve('typebox')).href)

  ;(await import(pathToFileURL(join(dist, 'core/http-dispatcher.js')).href)).configureHttpDispatcher()

  const loader = new sdk.DefaultResourceLoader({
    cwd: worktree, agentDir: sdk.getAgentDir(), noExtensions: true, noSkills: true,
    extensionFactories: [sdk.createCodemodeExtension({ models: false }), (pi) => {
      pi.on('tool_call', (event) => authorizeTool(worktree, declaration, event))
      pi.registerTool(projectBash(sdk, worktree))
      pi.registerTool({
        name: 'delete', label: 'delete', description: 'Delete a file, or an empty directory, in the worktree.',
        promptSnippet: 'Delete a file or an empty directory',
        parameters: Type.Object({ path: Type.String({ description: 'Path to the file or empty directory to delete' }) }),
        async execute(_id, { path }) {
          const denied = authorizeTool(worktree, declaration, { toolName: 'delete', input: { path } })

          if (denied) throw new Error(denied.reason)

          return { content: [{ type: 'text', text: deletePath(worktree, path) }], details: undefined }
        },
      })

      if (declaration.check) pi.registerTool({
        name: 'check', label: 'Check',
        description: "Run the project's autofix and check commands on the worktree, as the factory's gates will. Call it before you stop.",
        parameters: Type.Object({}),
        async execute(_id, _params, signal) {
          return { content: [{ type: 'text', text: await runCheck(worktree, signal) }], details: undefined }
        },
      })
    }],
  })

  await loader.reload()
  return { sdk, loader }
}

const DEFAULT_MODELS = { coder: 'gpt-6.1-terra', review: 'gpt-6.2-sol', planner: 'anthropic/claude-opus-5-5', tester: 'gpt-6-luna' }
export const MODELS = Object.fromEntries(['coder', 'tester', 'review', 'planner'].map(role =>
  [role, process.env[`FACTORY_MODEL_${role.toUpperCase()}`] || DEFAULT_MODELS[role]]))

export const roleModel = declaration => MODELS[declaration.model]

export function modelSpec(spec) {
  const slash = spec.indexOf('/')
  return slash < 0 ? ['openai-codex', spec] : [spec.slice(0, slash), spec.slice(slash + 1)]
}

export const capOutput = model => ({ ...model, maxTokens: Math.min(model.maxTokens, 64000) })

/** Classify provider failures, never configuration/authentication failures. */
export function fallbackReason(message = '') {
  if (/usage.?limit|insufficient_quota|quota exceeded|out of budget/i.test(message)) return 'usage-limit'

  if (/\b429\b|rate.?limit|too many requests/i.test(message)) return 'rate-limit'

  if (/\b(?:500|502|503|504)\b|service unavailable|temporarily unavailable|overloaded|connection (?:reset|refused)|ECONNRESET|fetch failed/i.test(message)) return 'unavailable'

  return undefined
}

export function modelPolicy(choice, defaultModel) {
  return typeof choice === 'string' || !choice
    ? { primary: choice || defaultModel, fallbacks: [], on: ['usage-limit', 'rate-limit', 'unavailable'] }
    : choice
}

/** Continue the same session so a fallback retains work already done by earlier models. */
export async function promptWithFallback(session, instruction, policy, selectModel) {
  let model = selectModel(policy.primary)
  const lastReply = () => session.messages.filter(message => message.role === 'assistant').at(-1)
  let failure

  try { await session.prompt(instruction) } catch (error) { failure = error }

  for (const spec of policy.fallbacks) {
    const last = lastReply()
    const reason = fallbackReason(String(failure?.message ?? last?.errorMessage ?? ''))

    if (!reason || !policy.on.includes(reason) || (!failure && last?.stopReason !== 'error')) break

    const next = selectModel(spec)

    await session.setModel(next)
    model = next
    failure = undefined

    try {
      await session.prompt('The previous model could not complete the call. Continue from where it stopped; edits so far are in the worktree.')
    } catch (error) { failure = error }
  }

  const last = lastReply()

  if (failure || !last || last.stopReason === 'error' || last.stopReason === 'aborted')
    throw new Error(`Pi did not finish successfully: ${failure?.message ?? last?.errorMessage ?? last?.stopReason ?? 'no reply'}`)

  return model
}

/** Each role's models in effect as `provider/model`, primary first and fallbacks after, defaults included. */
export function roleModels(policies = JSON.parse(process.env.FACTORY_MODEL_POLICIES ?? '{}'), roles = ['planner', 'coder', 'review']) {
  return Object.fromEntries(roles.map(role => {
    const policy = modelPolicy(policies[role], MODELS[role])
    return [role, [policy.primary, ...policy.fallbacks].map(spec => modelSpec(spec).join('/'))]
  }))
}

/** How each provider the item's roles may use is signed in on this host, read without any credential. */
export async function providerAccess(policies = JSON.parse(process.env.FACTORY_MODEL_POLICIES ?? '{}'), roles = ['planner', 'coder', 'review']) {
  const dist = piDist()
  const sdk = await import(pathToFileURL(join(dist, 'index.js')).href)
  const { ReadOnlyAuthStorage } = await import(pathToFileURL(join(dist, 'core/auth-storage.js')).href)
  const runtime = await sdk.ModelRuntime.create({ credentials: new ReadOnlyAuthStorage(), refreshOnCreate: false })
  const models = Object.values(roleModels(policies, roles)).flat()

  const providers = new Set(models.map(model => modelSpec(model)[0]))

  const access = []

  for (const provider of providers) {
    const auth = await runtime.checkAuth(provider)

    if (!auth) {
      access.push({ provider, models: [...new Set(models.filter(model => modelSpec(model)[0] === provider))] })
      continue
    }

    const hosts = [...new Set(runtime.getModels(provider).map(model => new URL(model.baseUrl).hostname))]
    const accountId = provider === 'openai-codex' ? sdk.readStoredCredential(provider)?.accountId : undefined
    access.push({ provider, kind: auth.type, hosts, source: auth.source, ...(accountId ? { accountId } : {}) })
  }

  return access
}

export { runCheck, requireSkills, coderSkills, roleInstruction, commandsEnv } from './role-tools.mjs'

async function main() {
  const [worktree, prompt] = process.argv.slice(2)
  const declaration = JSON.parse(process.env.FACTORY_ROLE ?? 'null')

  if (!worktree || !declaration || !prompt) throw new Error('Invalid Pi invocation')

  if (existsSync(join(worktree, '.env'))) throw new Error('Worktree .env is present')

  const { sdk, loader } = await loadFactoryResources(worktree, declaration)

  const instruction = roleInstruction(worktree, declaration.skills, prompt)

  const runtime = await sdk.ModelRuntime.create()

  const policy = modelPolicy(process.env.FACTORY_MODEL_POLICY && JSON.parse(process.env.FACTORY_MODEL_POLICY), roleModel(declaration))

  const selectModel = spec => {
    const [provider, id] = modelSpec(spec)
    const selected = runtime.getModel(provider, id)

    if (!selected || !runtime.hasConfiguredAuth(provider)) throw new Error(`Pi model/auth unavailable: ${spec}`)

    return capOutput(selected)
  }

  let model = selectModel(policy.primary)

  const { session } = await sdk.createAgentSession({
    cwd: worktree, model, modelRuntime: runtime, resourceLoader: loader,
    tools: [...(declaration.tools === 'read' ? ['read', 'grep', 'find', 'ls', 'codemode']
      : ['read', 'grep', 'find', 'ls', 'edit', 'write', 'delete', 'codemode', ...(declaration.check ? ['check'] : [])]),
      'bash'],
    sessionManager: sdk.SessionManager.inMemory(),
  })

  const timer = setTimeout(() => { void session.abort() }, 30 * 60 * 1000)

  try {
    model = await promptWithFallback(session, instruction, policy, selectModel)

    const note = `${model.provider}/${model.id}` === `${modelSpec(policy.primary).join('/')}`
      ? '' : `(Fallback model: ${model.provider}/${model.id}.)\n\n`

    process.stdout.write(note + (session.getLastAssistantText() || ''))
  } finally { clearTimeout(timer); session.dispose() }
}

export function ignoreCancelledStreams() {
  process.on('uncaughtException', (error) => {
    if (error?.code === 'ABORT_ERR') return

    console.error(error)
    process.exit(1)
  })
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  ignoreCancelledStreams()
  const args = process.argv.slice(3)

  const write = value => process.stdout.write(JSON.stringify(value))

  ;(process.argv[2] === 'access' ? providerAccess(undefined, args.length ? args : undefined).then(write)
    : process.argv[2] === 'role-models' ? Promise.resolve(write(roleModels(undefined, args.length ? args : undefined)))
    : process.argv[2] === 'skills' ? Promise.resolve(requireSkills(process.argv[3], JSON.parse(process.argv[4])))
    : main())
    .catch(error => { console.error(error); process.exitCode = 1 })
}
