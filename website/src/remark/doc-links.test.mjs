import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import docLinks from './doc-links.mjs'

const REPO = 'https://github.com/smudgy-g/flowline'
const BLOB = `${REPO}/blob/main`
let root

before(() => {
  root = mkdtempSync(join(tmpdir(), 'doc-links-'))
  const files = [
    'README.md',
    'AGENTS.md',
    'examples/go.factory.json',
    'skills/README.md',
    'docs/get-started/setup.md',
    'docs/get-started/config.md',
    'docs/reference/limits.md',
    'docs/setup/sub/page.md',
    'docs/notes/x.md',
    'docs/specs/y.md',
  ]
  for (const file of files) {
    mkdirSync(join(root, file, '..'), { recursive: true })
    writeFileSync(join(root, file), '')
  }
  mkdirSync(join(root, 'examples/issue-forms'), { recursive: true })
})

after(() => rmSync(root, { recursive: true, force: true }))

const run = ({ from, urls, children = [], data = {}, ...rest }) => {
  const path = join(root, from)
  const links = urls.map((url) => ({ type: 'link', url, children: [] }))
  const tree = { type: 'root', children: [...children, ...links] }
  const file = { path, history: [path], data }
  const options = 'base' in rest ? rest : { base: '/flowline' }
  docLinks({ root, ...(options.base === undefined ? {} : options) })(tree, file)
  return { file, tree, urls: links.map((link) => link.url) }
}

const fromSetup = 'docs/get-started/setup.md'

const cases = [
  ['config.md#claude-code', '/flowline/docs/get-started/config/#claude-code'],
  ['../reference/limits.md', '/flowline/docs/reference/limits/'],
  ['../setup/sub/page.md', '/flowline/docs/setup/sub/page/'],
  ['../../README.md#principles', '/flowline/docs/#principles'],
  ['../../AGENTS.md', `${BLOB}/AGENTS.md`],
  ['../../skills/README.md', `${BLOB}/skills/README.md`],
  ['../notes/x.md#a', `${BLOB}/docs/notes/x.md#a`],
  ['../specs/y.md', `${BLOB}/docs/specs/y.md`],
  ['../../examples/issue-forms/', `${REPO}/tree/main/examples/issue-forms`],
  ['../../examples/issue-forms/#x', `${REPO}/tree/main/examples/issue-forms`],
  ['../../', `${REPO}/tree/main`],
  ['#sign-in', '#sign-in'],
  ['/docs/', '/docs/'],
  ['https://example.com', 'https://example.com'],
  ['mailto:a@b', 'mailto:a@b'],
  ['../../AGENT.md', '../../AGENT.md'],
  ['../setup/missing.md#x', '../setup/missing.md#x'],
]

describe('links from docs/get-started/setup.md', () => {
  for (const [url, expected] of cases) {
    test(`${url} -> ${expected}`, () => {
      assert.deepEqual(run({ from: fromSetup, urls: [url] }).urls, [expected])
    })
  }

  test('a definition node is rewritten', () => {
    const path = join(root, fromSetup)
    const definition = { type: 'definition', url: 'config.md#x', identifier: 'a' }
    docLinks({ root, base: '/flowline' })({ type: 'root', children: [definition] }, { path, history: [path], data: {} })
    assert.equal(definition.url, '/flowline/docs/get-started/config/#x')
  })

  test('links nested in other nodes are rewritten', () => {
    const path = join(root, fromSetup)
    const link = { type: 'link', url: 'config.md', children: [] }
    const tree = { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'emphasis', children: [link] }] }] }
    docLinks({ root, base: '/flowline' })(tree, { path, history: [path], data: {} })
    assert.equal(link.url, '/flowline/docs/get-started/config/')
  })

  test('the slug is the page id without the base', () => {
    assert.equal(run({ from: fromSetup, urls: [] }).file.data.astro.frontmatter.slug, 'docs/get-started/setup')
  })
})

describe('base', () => {
  const expected = ['/flowline/docs/get-started/config/#claude-code', '/flowline/docs/#principles']
  const urls = ['config.md#claude-code', '../../README.md#principles']

  test('trailing slash gives the same links', () => {
    assert.deepEqual(run({ from: fromSetup, urls, base: '/flowline/' }).urls, expected)
  })

  for (const base of ['/', '', undefined]) {
    test(`base ${JSON.stringify(base)} gives no prefix`, () => {
      assert.deepEqual(run({ from: fromSetup, urls, base }).urls, ['/docs/get-started/config/#claude-code', '/docs/#principles'])
    })
  }

  test('the slug is the same for every base', () => {
    for (const base of ['/flowline', '/flowline/', '/', '', undefined]) {
      assert.equal(run({ from: fromSetup, urls: [], base }).file.data.astro.frontmatter.slug, 'docs/get-started/setup')
    }
  })
})

describe('links from README.md', () => {
  const heading = (depth) => ({ type: 'heading', depth, children: [] })

  test('README-relative links', () => {
    const result = run({ from: 'README.md', urls: ['docs/get-started/config.md', 'skills/README.md', 'docs/specs/y.md'] })
    assert.deepEqual(result.urls, ['/flowline/docs/get-started/config/', `${BLOB}/skills/README.md`, `${BLOB}/docs/specs/y.md`])
  })

  const readmeCases = [
    ['./', `${REPO}/tree/main`],
    ['examples/go.factory.json', `${BLOB}/examples/go.factory.json`],
    ['docs/notes/x.md#a', `${BLOB}/docs/notes/x.md#a`],
    ['examples/issue-forms/', `${REPO}/tree/main/examples/issue-forms`],
    ['#principles', '#principles'],
  ]
  for (const [url, expected] of readmeCases) {
    test(`${url} -> ${expected}`, () => {
      assert.deepEqual(run({ from: 'README.md', urls: [url] }).urls, [expected])
    })
  }

  test('the slug is docs and the leading H1 is removed', () => {
    const result = run({ from: 'README.md', urls: [], children: [heading(1), heading(2)] })
    assert.equal(result.file.data.astro.frontmatter.slug, 'docs')
    assert.deepEqual(result.tree.children.map((child) => child.depth), [2])
  })
})

describe('other sources', () => {
  test('docs/notes/x.md gets no slug', () => {
    assert.equal(run({ from: 'docs/notes/x.md', urls: [] }).file.data.astro, undefined)
  })

  test('a leading H1 in docs/reference/limits.md is kept', () => {
    const result = run({ from: 'docs/reference/limits.md', urls: [], children: [{ type: 'heading', depth: 1, children: [] }] })
    assert.equal(result.tree.children.length, 1)
  })

  test('a file with no data does not throw and gets the slug objects', () => {
    const path = join(root, fromSetup)
    const file = { path, history: [path] }
    docLinks({ root, base: '/flowline' })({ type: 'root', children: [] }, file)
    assert.equal(file.data.astro.frontmatter.slug, 'docs/get-started/setup')
  })
})
