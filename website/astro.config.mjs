import { fileURLToPath } from 'node:url'
import { defineConfig } from 'astro/config'
import { unified } from '@astrojs/markdown-remark'
import starlight from '@astrojs/starlight'
import starlightLinksValidator from 'starlight-links-validator'
import starlightSidebarTopics from 'starlight-sidebar-topics'
import docLinks from './src/remark/doc-links.mjs'
import { editBaseUrl } from './src/lib/hrefs.mjs'

const base = '/flowline'

const topicPaginationPlugin = {
  name: 'topic-pagination',
  hooks: {
    'config:setup': ({ addRouteMiddleware }) => {
      addRouteMiddleware({ entrypoint: './src/route-middleware.ts', order: 'post' })
    },
  },
}

export default defineConfig({
  site: 'https://smudgy-g.github.io',
  base,
  markdown: {
    syntaxHighlight: false,
    processor: unified({
      remarkPlugins: [[docLinks, { root: fileURLToPath(new URL('..', import.meta.url)), base }]],
    }),
  },
  integrations: [
    starlight({
      title: 'Flowline',
      favicon: '/favicon.svg',
      markdown: { processedDirs: ['..'] },
      expressiveCode: false,
      editLink: { baseUrl: editBaseUrl },
      customCss: ['./src/styles/fonts.css', './src/styles/tokens.css'],
      components: {
        PageFrame: './src/components/starlight/PageFrame.astro',
        Sidebar: './src/components/starlight/Sidebar.astro',
        PageTitle: './src/components/starlight/PageTitle.astro',
        TableOfContents: './src/components/starlight/TableOfContents.astro',
        Footer: './src/components/starlight/Footer.astro',
        Header: './src/components/starlight/Empty.astro',
        MobileMenuToggle: './src/components/starlight/Empty.astro',
        MobileMenuFooter: './src/components/starlight/Empty.astro',
        ThemeSelect: './src/components/starlight/ThemeSelect.astro',
        ThemeProvider: './src/components/starlight/ThemeProvider.astro',
      },
      plugins: [
        starlightLinksValidator({ errorOnRelativeLinks: true }),
        topicPaginationPlugin,
        starlightSidebarTopics([
          {
            label: 'Get started',
            link: '/docs/',
            items: [
              { label: 'Introduction', link: '/docs/' },
              { autogenerate: { directory: '../docs/get-started' } },
            ],
          },
          {
            label: 'Setup',
            link: '/docs/setup/sandboxes/',
            items: [{ autogenerate: { directory: '../docs/setup' } }],
          },
          {
            label: 'Integrations',
            link: '/docs/integrations/tracker/',
            items: [{ autogenerate: { directory: '../docs/integrations' } }],
          },
          {
            label: 'Reference',
            link: '/docs/reference/limits/',
            items: [{ autogenerate: { directory: '../docs/reference' } }],
          },
          {
            label: 'Community',
            link: '/docs/community/contributing/',
            items: [{ autogenerate: { directory: '../docs/community' } }],
          },
        ]),
      ],
    }),
  ],
})
