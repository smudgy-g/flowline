import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { validateSubmission } from '../../src/submit.ts';
import { submitPrompt } from '../../src/rules.ts';

const live = process.env.FLOWLINE_LIVE === '1';
const model = process.env.FLOWLINE_LIVE_MODEL ?? 'sonnet';
const install = realpathSync(resolve(import.meta.dirname, '../..'));
const run = randomUUID().slice(0, 8);
const base = `fl-live-base-${run}`;
const box = `fl-live-${run}`;
const template = `flowline-live-${run}:1`;

const sbx = (args: string[], input?: string) =>
  execFileSync('sbx', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], timeout: 15 * 60 * 1000 });

const inBox = (name: string, script: string, input?: string) => sbx(['--no-input', 'exec', name, '--', 'sh', '-c', script], input);

function makeProject() {
  const dir = join(homedir(), '.local/state/flowline-live', run);
  mkdirSync(dir, { recursive: true });
  const write = (file: string, text: string) => writeFileSync(join(dir, file), text);
  write('package.json', '{ "name": "live", "private": true, "type": "module" }\n');
  write('greet.mjs', 'export const greet = (name) => `Hello, ${name}`\n');
  write('lint.mjs', [
    "import { readFileSync } from 'node:fs'",
    'let bad = 0',
    'for (const f of process.argv.slice(2))',
    "  for (const [i, line] of readFileSync(f, 'utf8').split('\\n').entries())",
    "    if (line.includes(';')) { console.error(`${f}:${i + 1}: no semicolons`); bad++ }",
    'process.exit(bad ? 1 : 0)',
    '',
  ].join('\n'));
  write('AGENTS.md', '# Live\n');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=live', '-c', 'user.email=live@example.invalid', ...args], { cwd: dir });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'base');
  return realpathSync(dir);
}

const factoryEnv = (worktree: string) => [
  `export FACTORY_TASK_GIT='${JSON.stringify({ GIT_DIR: `${worktree}/.git`, GIT_WORK_TREE: worktree })}'`,
  'export FACTORY_BASE=main',
  `export FACTORY_CHECK_COMMANDS='${JSON.stringify([['node', 'lint.mjs', '{changedCode}']])}'`,
  `export FACTORY_CHANGED_CODE='${JSON.stringify(['**/*.mjs'])}'`,
  "export FACTORY_COMMANDS_ENV='{}'",
  `export FACTORY_CODER_SKILLS='${JSON.stringify({ always: [], areas: {} })}'`,
  `cd ${worktree}`,
].join('\n');

const claude = (tools: string, which = model) =>
  `timeout 600 claude --dangerously-skip-permissions -p --model ${which} --tools ${tools} --strict-mcp-config --output-format text`;

function cleanUp(project?: string) {
  const ids = new Set<string>();

  try {
    for (const t of JSON.parse(sbx(['template', 'ls', '--json'])) as { id: string; repository: string; tag: string }[])
      if (`${t.repository.split('/').pop()}:${t.tag}` === template) ids.add(t.id);
  } catch {}

  for (const name of [box, base]) try { sbx(['rm', '-f', name]); } catch {}

  try { sbx(['template', 'rm', '--force', template]); } catch {}

  try {
    for (const t of JSON.parse(sbx(['template', 'ls', '--json'])) as { id: string; repository: string; tag: string }[])
      if (ids.has(t.id)) sbx(['template', 'rm', '--force', `${t.repository}:${t.tag}`]);
  } catch {}

  if (project) rmSync(project, { recursive: true, force: true });
}

test('Claude Code runs Flowline roles from a project template on the claude kit, signed in with a subscription', {
  skip: live ? false : 'uses your Claude subscription and sbx: run with FLOWLINE_LIVE=1 (pnpm run test:live)',
  timeout: 30 * 60 * 1000,
}, async (t) => {
  assert.ok(existsSync(join(install, 'dist/submit.js')), 'dist/submit.js is missing: run pnpm run build first');
  assert.match(sbx(['secret', 'ls']), /anthropic\s+\(oauth configured\)/,
    'no sbx subscription login: run `sbx run --name login claude <any dir>`, do /login, exit, then `sbx rm -f login`');

  let project: string | undefined;
  t.after(() => cleanUp(project));
  project = makeProject();

  await t.test('a template saved from the claude kit, with Node installed, starts signed in', () => {
    sbx(['create', '--name', base, '--skills', 'off', '--static-mcp', 'none', 'claude', project!, `${install}:ro`]);
    sbx(['policy', 'allow', 'network', '--sandbox', base, 'nodejs.org']);

    const arch = inBox(base, 'uname -m').trim() === 'x86_64' ? 'x64' : 'arm64';
    const node = `node-v24.12.0-linux-${arch}`;
    inBox(base, `cd ~ && curl -fsSL https://nodejs.org/dist/v24.12.0/${node}.tar.gz -o node.tgz && mkdir -p ~/.local/bin && tar -xzf node.tgz -C ~/.local && mv ~/.local/${node} ~/.local/node && rm node.tgz && ln -sf ~/.local/node/bin/node ~/.local/bin/node`);

    sbx(['stop', base]);
    sbx(['--no-input', 'template', 'save', base, template]);
    sbx(['rm', '-f', base]);
    sbx(['create', '--name', box, '--skills', 'off', '--static-mcp', 'none', '--pull', 'never', '-t', template, 'claude', project!, `${install}:ro`]);

    assert.match(inBox(box, 'node --version'), /^v24\./);
    assert.equal(JSON.parse(inBox(box, 'claude auth status')).loggedIn, true);
    assert.match(inBox(box, 'cat ~/.claude/.credentials.json'), /proxy-managed/);
    assert.match(inBox(box, claude('Read', 'haiku'), 'Reply with the single word: ok'), /ok/i);
  });

  await t.test('the coder builds its prompt with role-tools.mjs and runs check until it passes', () => {
    const tools = `${install}/scripts/role-tools.mjs`;

    const prompt = [
      'Add an exported function farewell(name) to greet.mjs that returns "Goodbye, <name>".',
      'Then add a file test.mjs that imports greet and farewell and asserts both with node:assert.',
      `Before you stop, run: node ${tools} check ${project}  and fix everything it reports, until it prints Project checks passed.`,
    ].join('\n\n');

    const script = `${factoryEnv(project!)}
node --input-type=module -e "import { readFileSync } from 'node:fs'; import { roleInstruction } from '${tools}'; process.stdout.write(roleInstruction('${project}', 'coder', readFileSync(0, 'utf8')))" | ${claude('Read,Grep,Glob,Edit,Write,Bash')}`;

    const reply = inBox(box, script, prompt);

    assert.ok(reply.trim().length > 0, 'the coder replied');
    assert.match(readFileSync(join(project!, 'greet.mjs'), 'utf8'), /farewell/);
    assert.equal(inBox(box, `${factoryEnv(project!)}\nnode ${tools} check ${project}`), 'Project checks passed');
  });

  await t.test('a read-only reviewer hands its review in through submit', () => {
    const file = `/tmp/flowline/live-${run}.json`;
    const prompt = `Review the uncommitted change in this repository (git diff and any untracked files) for correctness. Do not edit files.\n\n${submitPrompt('review', `node ${install}/dist/submit.js`)}`;
    const before = execFileSync('git', ['status', '--porcelain'], { cwd: project!, encoding: 'utf8' });

    const reply = inBox(box, `cd ${project} && export FLOWLINE_SUBMISSION=${file} && ${claude('Read,Grep,Glob,Bash')}`, prompt);
    const submitted = validateSubmission('review', inBox(box, `cat ${file}`));

    assert.ok(reply.trim().length > 0, 'the reviewer replied');
    assert.ok('value' in submitted, `the submission is a valid review: ${JSON.stringify(submitted)}`);
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: project!, encoding: 'utf8' }), before, 'the reviewer changed no file');
  });
});
