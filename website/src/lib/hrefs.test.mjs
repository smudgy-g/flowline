import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editBaseUrl, formatDocHref, formatPageHref, newIssueUrl, repoUrl, samePath } from './hrefs.mjs';

test('formatDocHref prefixes the base and ends in a slash', () => {
  assert.equal(formatDocHref('/flowline', 'docs'), '/flowline/docs/');
  assert.equal(
    formatDocHref('/flowline', 'docs/community/roadmap'),
    '/flowline/docs/community/roadmap/',
  );
});

test('formatDocHref appends the anchor unchecked', () => {
  assert.equal(formatDocHref('/flowline', 'docs', 'principles'), '/flowline/docs/#principles');
});

test('a base with a trailing slash gives the same results', () => {
  assert.equal(formatDocHref('/flowline/', 'docs'), formatDocHref('/flowline', 'docs'));
  assert.equal(
    formatDocHref('/flowline/', 'docs', 'a'),
    formatDocHref('/flowline', 'docs', 'a'),
  );
  assert.equal(
    formatPageHref('/flowline/', '/how-it-works'),
    formatPageHref('/flowline', '/how-it-works'),
  );
  assert.equal(formatPageHref('/flowline/', '/'), formatPageHref('/flowline', '/'));
});

test('formatPageHref prefixes the base', () => {
  assert.equal(formatPageHref('/flowline', '/how-it-works'), '/flowline/how-it-works');
  assert.equal(formatPageHref('/flowline', '/'), '/flowline/');
});

test('samePath ignores trailing slashes', () => {
  assert.equal(samePath('/flowline/how-it-works/', '/flowline/how-it-works'), true);
  assert.equal(samePath('/flowline/a', '/flowline/b'), false);
});

test('editBaseUrl joined with a collection file path gives the path from the repository root', () => {
  assert.equal(
    new URL(editBaseUrl + '../README.md').href,
    'https://github.com/smudgy-g/flowline/blob/main/README.md',
  );
  assert.equal(
    new URL(editBaseUrl + '../docs/setup/sandboxes.md').href,
    'https://github.com/smudgy-g/flowline/blob/main/docs/setup/sandboxes.md',
  );
});

test('the report-an-issue and repository links point at the project', () => {
  assert.equal(newIssueUrl, 'https://github.com/smudgy-g/flowline/issues/new');
  assert.equal(repoUrl, 'https://github.com/smudgy-g/flowline');
});
