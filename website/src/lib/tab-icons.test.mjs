import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tabIcon } from './tab-icons.mjs';

test('each topic gets its Setup.dc.html icon path', () => {
  assert.equal(
    tabIcon('Get started'),
    'M5 15c-1.5 1.5-2 5-2 5s3.5-.5 5-2M9 13l2 2M14 4c3-1 6-1 6-1s0 3-1 6l-7 7-4-4zM15 9h.01',
  );
  assert.equal(tabIcon('Setup'), 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5');
  assert.equal(tabIcon('Integrations'), 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4');
  assert.equal(tabIcon('Reference'), 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16');
  assert.equal(
    tabIcon('Community'),
    'M16 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 20v-2a4 4 0 0 0-3-3.9M16 2.1a4 4 0 0 1 0 7.8',
  );
});

test('an unknown topic throws, naming it', () => {
  assert.throws(() => tabIcon('Blog'), /tabIcon: no icon for topic "Blog"/);
  assert.throws(() => tabIcon('toString'), /no icon for topic "toString"/);
});
