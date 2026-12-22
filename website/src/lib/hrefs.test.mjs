import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatDocHref, formatPageHref, samePath } from './hrefs.mjs';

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
