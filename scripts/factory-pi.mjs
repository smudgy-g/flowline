import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, dirname, join, matchesGlob, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Besides its worktree, a Pi session may read only factory.config.json's `readable` (e.g. migrations, for schema
// context), which the factory passes as FACTORY_READABLE.
const readable = JSON.parse(process.env.FACTORY_READABLE ?? '[]')
const testPaths = JSON.parse(process.env.FACTORY_TEST_PATHS ?? '[]')

// A tool's path as Pi resolves it: a leading '@' is dropped and '~' is the home folder.
function toolPath(root, path = '.') {
  let p = path.startsWith('@') ? path.slice(1) : path

  if (p === '~' || p.startsWith('~/')) p = homedir() + p.slice(1)

  return resolve(root, p)
}

// The path with every symlink in its existing part followed.
function realish(file) {
  let p = file, rest = ''

  while (!existsSync(p)) { rest = join(basename(p), rest); p = dirname(p) }

  return join(realpathSync(p), rest)
}

/** All `flowline setup sandbox|acceptance|docs` may write: the scripts, settings and docs they propose. */
export const SETUP_FILES = ['.factory/sandbox-setup.sh', '.factory/sandbox-proposal.json',
  '.factory/acceptance/stage.sh', '.factory/acceptance/run.sh', '.factory/acceptance-proposal.json',
  '.factory/docs/primitives.yaml', '.factory/docs/context.yaml', 'AGENTS.md']

// One setup step writes only its own files (FACTORY_SETUP_FILES), never more than SETUP_FILES.
const setupScope = JSON.parse(process.env.FACTORY_SETUP_FILES ?? 'null')
const setupFiles = SETUP_FILES.filter(f => !setupScope || setupScope.includes(f))

const inside = (dir, file) => file === dir || file.startsWith(`${dir}${sep}`)

// `delete` (ours, below) is guarded as a write.
// `codemode` runs a script whose tool calls come back through this guard one by one (Pi's nested tool calls),
// and it can call only the role's own tools.
export function authorizeTool(worktree, role, event, readRoots = readable, tests = testPaths, setup = setupFiles) {
  if (event.toolName === 'codemode') return undefined

  if (event.toolName === 'check') return role === 'coder' ? undefined : { block: true, reason: 'Unapproved tool' }

  if (event.toolName === 'bash') return undefined

  if (!['read', 'grep', 'find', 'ls', 'edit', 'write', 'delete'].includes(event.toolName))
    return { block: true, reason: 'Unapproved tool' }

  const root = realpathSync(worktree)

  if (!['edit', 'write', 'delete'].includes(event.toolName)) {
    const target = realish(toolPath(root, event.input.path))
    const roots = [root, ...readRoots.filter(existsSync).map(dir => realpathSync(dir))]
    return roots.some(dir => inside(dir, target)) ? undefined : { block: true, reason: 'Outside worktree' }
  }

  if (role === 'review' || role === 'planner') return { block: true, reason: 'Read-only role' }

  if (role === 'setup' && !setup.includes(relative(root, toolPath(root, event.input.path))))
    return { block: true, reason: `Setup writes only ${setup.join(' and ')}` }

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

  // The work item's and the stack's history (written by the factory) are read-only to every agent.
  const records = ['factory', 'stack'].map(name => join('.agents', 'artefacts', name))

  if (records.some(dir => local === dir || local.startsWith(`${dir}${sep}`)))
    return { block: true, reason: 'Factory history is read-only' }

  if (role === 'tester' && !tests.some(pattern => matchesGlob(local, pattern)))
    return { block: true, reason: 'Tester writes tests only' }

  return undefined
}

/** The `delete` tool: one file, or an empty directory, at a path authorizeTool allowed. Never recursive. */
export function deletePath(worktree, path) {
  const file = toolPath(realpathSync(worktree), path)
  const stat = lstatSync(file, { throwIfNoEntry: false })

  if (!stat) throw new Error(`${path} does not exist`)

  if (!stat.isDirectory()) unlinkSync(file)
  else if (readdirSync(file).length) throw new Error(`${path} is not empty: delete its files first`)
  else rmdirSync(file)

  return `Deleted ${path}`
}

// What the task changed: uncommitted files, and commits since the base.
function gitOptions(worktree) {
  const registration = JSON.parse(process.env.FACTORY_TASK_GIT || '{}')

  if (!registration.GIT_DIR || registration.GIT_WORK_TREE !== worktree) throw new Error('Missing trusted Git registration')

  return { cwd: worktree, encoding: 'utf8', env: { ...process.env, ...registration } }
}

function changedPaths(worktree) {
  return [...new Set([
    ...execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], gitOptions(worktree))
      .split('\n').filter(Boolean).map(line => line.slice(3)),
    ...execFileSync('git', ['diff', '--name-only', `${process.env.FACTORY_BASE}...HEAD`], gitOptions(worktree))
      .split('\n').filter(Boolean),
  ])]
}

const commandsEnv = () => JSON.parse(process.env.FACTORY_COMMANDS_ENV ?? '{}')

/**
 * The coder's `check`: what the factory's lint and typecheck gates would say, so it fixes them in the same call
 * instead of costing a round. ESLint and Prettier fix what they can first, as the gates' autofix does.
 */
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

export const projectBash = (sdk, worktree) =>
  sdk.createBashToolDefinition(worktree, { spawnHook: context => ({ ...context, env: { ...context.env, ...commandsEnv() } }) })

export const piDist = () => dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent')))

export async function loadFactoryResources(worktree, role = 'review') {
  const dist = piDist()

  const sdk = await import(pathToFileURL(join(dist, 'index.js')).href)

  // Pi's own TypeBox, for the delete tool's schema.
  const { Type } = await import(pathToFileURL(createRequire(join(dist, 'index.js')).resolve('typebox')).href)

  // As the pi CLI does at start-up: honour HTTPS_PROXY (the factory VM's egress proxy). No-op without one.
  ;(await import(pathToFileURL(join(dist, 'core/http-dispatcher.js')).href)).configureHttpDispatcher()

  const loader = new sdk.DefaultResourceLoader({
    cwd: worktree, agentDir: sdk.getAgentDir(), noExtensions: true,
    // Only the worktree's skills (the project's and the factory's packs): skills in this machine's home directories
    // would be listed to the agent, which cannot read files outside the worktree.
    noSkills: true, additionalSkillPaths: [join(worktree, '.agents/skills')],
    extensionFactories: [sdk.createCodemodeExtension({ models: false }), (pi) => {
      // Every call, nested codemode calls and our own `delete` included, passes Pi's tool_call hook.
      pi.on('tool_call', (event) => authorizeTool(worktree, role, event))
      pi.registerTool(projectBash(sdk, worktree))
      pi.registerTool({
        name: 'delete', label: 'delete', description: 'Delete a file, or an empty directory, in the worktree.',
        promptSnippet: 'Delete a file or an empty directory',
        parameters: Type.Object({ path: Type.String({ description: 'Path to the file or empty directory to delete' }) }),
        async execute(_id, { path }) {
          const denied = authorizeTool(worktree, role, { toolName: 'delete', input: { path } })

          if (denied) throw new Error(denied.reason)

          return { content: [{ type: 'text', text: deletePath(worktree, path) }], details: undefined }
        },
      })

      if (role === 'coder') pi.registerTool({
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

/**
 * Default models, overridable per role in project config. A bare id uses the Codex login.
 * `pi --list-models` shows the available choices.
 */
const DEFAULT_MODELS = { coder: 'gpt-6.1-terra', review: 'gpt-6.2-sol', planner: 'anthropic/claude-opus-5-5', tester: 'gpt-6-luna' }
export const MODELS = Object.fromEntries(['coder', 'tester', 'review', 'planner'].map(role =>
  [role, process.env[`FACTORY_MODEL_${role.toUpperCase()}`] || DEFAULT_MODELS[role]]))

/** A role's model as `[provider, id]`; a bare id is a Codex model. */
export const roleModel = role => MODELS[role === 'setup' ? 'planner' : role]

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

export function requireSkills(loader, names) {
  const skills = loader.getSkills().skills
  return names.map(name => {
    const skill = skills.find(skill => skill.name === name)

    if (!skill) throw new Error(`Missing /skill:${name} in factory worktree`)

    return skill
  })
}

// factory.config.json's skills.coder, which the factory passes as FACTORY_CODER_SKILLS.
const coderConfig = JSON.parse(process.env.FACTORY_CODER_SKILLS ?? '{"always":[],"areas":{}}')

/** The coder's skills: the ones it always gets, and each area's whose paths (globs) match a path it touches. */
export function coderSkills(paths, { always, areas } = coderConfig) {
  const touched = Object.values(areas).filter(area => paths.some(path => area.paths.some(glob => matchesGlob(path, glob))))
  return [...new Set([...always, ...touched.flatMap(area => area.skills)])]
}

async function main() {
  const [worktree, role, prompt] = process.argv.slice(2)

  if (!worktree || !['coder', 'tester', 'review', 'planner', 'setup', 'check'].includes(role) || !prompt) throw new Error('Invalid Pi invocation')

  if (existsSync(join(worktree, '.env'))) throw new Error('Worktree .env is present')

  const { sdk, loader } = await loadFactoryResources(worktree, role)

  if (role === 'check') { requireSkills(loader, JSON.parse(prompt)); return }

  const named = [...prompt.matchAll(/\/skill:([a-z0-9-]+)/g)].map(match => match[1])

  const withSkills = (skills, rules = '') =>
    `${skills.map(skill => readFileSync(skill.filePath, 'utf8')).join('\n\n')}\n\n${rules}${prompt.replace(/\/skill:([a-z0-9-]+)/g, '$1')}`

  let instruction = named.length ? withSkills(requireSkills(loader, named)) : prompt

  if (role === 'coder') {
    const paths = changedPaths(worktree)
    // Paths the prompt names (e.g. the plan's step), so a step gets its area's skills before it touches the file.
    const planned = prompt.match(/[\w@.()[\]-]+(?:\/[\w@.()[\]-]+)+/g) ?? []
    const skills = requireSkills(loader, [...new Set([...named, ...coderSkills([...paths, ...planned])])])
    instruction = withSkills(skills, "Follow AGENTS.md's testing rules.\n\n")
  }

  const runtime = await sdk.ModelRuntime.create()

  const policy = modelPolicy(process.env.FACTORY_MODEL_POLICY && JSON.parse(process.env.FACTORY_MODEL_POLICY), roleModel(role))

  const selectModel = spec => {
    const [provider, id] = modelSpec(spec)
    const selected = runtime.getModel(provider, id)

    if (!selected || !runtime.hasConfiguredAuth(provider)) throw new Error(`Pi model/auth unavailable: ${spec}`)

    return capOutput(selected)
  }

  let model = selectModel(policy.primary)

  const { session } = await sdk.createAgentSession({
    cwd: worktree, model, modelRuntime: runtime, resourceLoader: loader,
    tools: [...(role === 'review' || role === 'planner' ? ['read', 'grep', 'find', 'ls', 'codemode']
      : ['read', 'grep', 'find', 'ls', 'edit', 'write', 'delete', 'codemode', ...(role === 'coder' ? ['check'] : [])]),
      'bash'],
    sessionManager: sdk.SessionManager.inMemory(),
  })

  const timer = setTimeout(() => { void session.abort() }, 30 * 60 * 1000)

  try {
    model = await promptWithFallback(session, instruction, policy, selectModel)

    // Keep the answer parseable while recording which model actually ran in the history.
    const note = `${model.provider}/${model.id}` === `${modelSpec(policy.primary).join('/')}`
      ? '' : `(Fallback model: ${model.provider}/${model.id}.)\n\n`

    process.stdout.write(note + (session.getLastAssistantText() || ''))
  } finally { clearTimeout(timer); session.dispose() }
}

/**
 * Pi 1.5.2's `read` streams its file with the call's abort signal. Cancelling a read mid-stream (a codemode script
 * that ends before its reads finish, a session abort) makes the stream emit an AbortError after the reader has
 * stopped listening, and Node turns that into an uncaught exception that ends this process. The read was cancelled on
 * purpose, so only that error is ignored; anything else still ends the process as before.
 * ponytail: drop once Pi's read handles its own aborted stream.
 */
export function ignoreCancelledStreams() {
  process.on('uncaughtException', (error) => {
    if (error?.code === 'ABORT_ERR') return

    console.error(error)
    process.exit(1)
  })
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  ignoreCancelledStreams()
  const roles = process.argv[3] && process.argv.slice(3)

  const write = value => process.stdout.write(JSON.stringify(value))

  ;(process.argv[2] === 'access' ? providerAccess(undefined, roles).then(write)
    : process.argv[2] === 'role-models' ? Promise.resolve(write(roleModels(undefined, roles)))
    : main())
    .catch(error => { console.error(error); process.exitCode = 1 })
}
