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
