export const repoUrl = 'https://github.com/smudgy-g/flowline';
export const newIssueUrl = `${repoUrl}/issues/new`;
export const editBaseUrl = `${repoUrl}/blob/main/website/`;

const trimTrailingSlashes = (value) => value.replace(/\/+$/, '');

export function formatDocHref(base, id, anchor) {
  const href = `${trimTrailingSlashes(base)}/${id}/`;
  return anchor ? `${href}#${anchor}` : href;
}

export function formatPageHref(base, path) {
  return `${trimTrailingSlashes(base)}${path}`;
}

export function samePath(a, b) {
  return trimTrailingSlashes(a) === trimTrailingSlashes(b);
}
