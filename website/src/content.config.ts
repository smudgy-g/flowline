import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import type { Loader } from 'astro/loaders';
import { docsSchema } from '@astrojs/starlight/schema';

const introId = 'docs';
const introTitle = 'Introduction';

function introLoader(inner: Loader): Loader {
  return {
    ...inner,
    load: (context) => {
      const repoRoot = fileURLToPath(new URL('..', context.config.root));
      const parseData: typeof context.parseData = async (props) => {
        const data = props.id === introId ? { title: introTitle, ...props.data } : props.data;
        try {
          return await context.parseData({ ...props, data });
        } catch (err) {
          if (err instanceof Error && props.filePath) {
            const repoRelative = relative(repoRoot, props.filePath).split('\\').join('/');
            err.message = `${repoRelative}: ${err.message}`;
          }
          throw err;
        }
      };
      return inner.load({ ...context, parseData });
    },
  };
}

const docs = defineCollection({
  loader: introLoader(
    glob({
      base: '..',
      pattern: ['README.md', 'docs/{get-started,setup,integrations,reference,community}/**/*.md'],
      generateId: ({ entry }) => (entry === 'README.md' ? 'docs' : entry.replace(/\.md$/, '')),
    }),
  ),
  schema: docsSchema(),
});

export const collections = { docs };
