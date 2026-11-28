import assert from 'node:assert/strict';
import test from 'node:test';
import './workflow-profile.ts';
import { previewPort } from '../src/preview.ts';

test('preview publishes the port its command names, unless the human overrides it', () => {
  assert.equal(previewPort(['pnpm', 'dev', '--host', '0.0.0.0', '--port', '5173']), 5173);
  assert.equal(previewPort(['vite', '--port=4000']), 4000);
  assert.equal(previewPort(['serve', '-p', '8080']), 8080);
  assert.equal(previewPort(['pnpm', 'dev']), undefined, 'no port named: nothing is published');
  assert.equal(previewPort(['pnpm', 'dev', '--port', '5173'], '3000'), 3000);
  assert.equal(previewPort(['vite', '--port', 'abc']), undefined);
  assert.throws(() => previewPort(['pnpm', 'dev'], '70000'), /Invalid --port/);
});
