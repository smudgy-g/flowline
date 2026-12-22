import { getEntry } from 'astro:content';
import { formatDocHref, formatPageHref } from './hrefs.mjs';

export const repoUrl = 'https://github.com/smudgy-g/flowline';
export const newIssueUrl = `${repoUrl}/issues/new`;

export async function docHref(id: string, anchor?: string): Promise<string> {
  const entry = await getEntry('docs', id);
  if (!entry) throw new Error(`docHref: no doc with id "${id}"`);
  return formatDocHref(import.meta.env.BASE_URL, id, anchor);
}

export function pageHref(path: string): string {
  return formatPageHref(import.meta.env.BASE_URL, path);
}

export async function siteLinks(): Promise<{ label: string; href: string }[]> {
  return [
    { label: 'How it works', href: pageHref('/how-it-works') },
    { label: 'Getting started', href: pageHref('/getting-started') },
    { label: 'Docs', href: await docHref('docs') },
  ];
}
