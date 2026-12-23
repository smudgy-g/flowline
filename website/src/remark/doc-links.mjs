import { existsSync, statSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'

const PUBLISHED_DOC = /^docs\/(get-started|setup|integrations|reference|community)\/(.+)\.md$/
const HAS_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

const toPosix = (path) => path.split(sep).join('/')

const pageId = (rootRelative) => {
  if (rootRelative === 'README.md') return 'docs'
  const match = PUBLISHED_DOC.exec(rootRelative)
  return match ? `docs/${match[1]}/${match[2]}` : undefined
}

const isRewritable = (url) =>
  typeof url === 'string' && url !== '' && !HAS_SCHEME.test(url) && !url.startsWith('/') && !url.startsWith('#')

const splitUrl = (url) => {
  const hashStart = url.indexOf('#')
  const hash = hashStart === -1 ? '' : url.slice(hashStart)
  const beforeHash = hashStart === -1 ? url : url.slice(0, hashStart)
  const queryStart = beforeHash.indexOf('?')
  const path = queryStart === -1 ? beforeHash : beforeHash.slice(0, queryStart)
  return { path, hash }
}

const setSlug = (file, slug) => {
  file.data ??= {}
  file.data.astro ??= {}
  file.data.astro.frontmatter ??= {}
  file.data.astro.frontmatter.slug = slug
}

export default function docLinks({ root, base = '/', repo = 'https://github.com/smudgy-g/flowline' }) {
  const prefix = base.replace(/\/+$/, '')

  const rewrite = (url, sourceDir) => {
    const { path, hash } = splitUrl(url)
    if (path === '') return url
    const target = resolve(sourceDir, decodeURIComponent(path))
    const rel = toPosix(relative(root, target))
    if (rel.startsWith('..') || !existsSync(target)) return url
    if (statSync(target).isDirectory()) return rel === '' ? `${repo}/tree/main` : `${repo}/tree/main/${rel}`
    if (rel === 'README.md') return `${prefix}/docs/${hash}`
    const id = pageId(rel)
    if (id) return `${prefix}/${id}/${hash}`
    return `${repo}/blob/main/${rel}${hash}`
  }

  return (tree, file) => {
    const src = file.path ?? file.history?.[0]
    if (!src) return
    const sourceDir = dirname(src)
    const sourceRel = toPosix(relative(root, src))
    const id = pageId(sourceRel)
    if (id) setSlug(file, id)

    const visit = (node) => {
      try {
        if ((node.type === 'link' || node.type === 'definition') && isRewritable(node.url)) {
          node.url = rewrite(node.url, sourceDir)
        }
      } catch {}
      if (Array.isArray(node.children)) node.children.forEach(visit)
    }
    visit(tree)

    if (sourceRel === 'README.md') {
      const first = tree.children?.find((child) => child.type === 'heading')
      if (first?.depth === 1) tree.children.splice(tree.children.indexOf(first), 1)
    }
  }
}
