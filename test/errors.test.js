import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeError } from '../lib/errors.js';

test('fetch failed gets its cause code, plain errors stay short', () => {
  assert.equal(
    describeError(new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } })),
    'fetch failed · ECONNRESET',
  );
  assert.equal(describeError(new Error('boom')), 'boom');
  assert.equal(
    describeError(Object.assign(new Error('aborted'), { name: 'TimeoutError' })),
    'TimeoutError · aborted',
  );
  assert.equal(
    describeError(new TypeError('fetch failed', { cause: { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND api.telegram.org' } })),
    'fetch failed · ENOTFOUND · getaddrinfo ENOTFOUND api.telegram.org',
  );
});
