// The test setup itself: no service key survives, and no network call gets out.
const { SERVICE_ENV } = require('./helpers/sandbox');
const test   = require('node:test');
const assert = require('node:assert/strict');
const https  = require('https');

test('no service key is visible to the code under test', () => {
  SERVICE_ENV.forEach(k => assert.equal(process.env[k], undefined, k));
});

test('outgoing network calls are blocked', async () => {
  await assert.rejects(() => fetch('https://example.com'), /blocked/);
  assert.throws(() => https.request('https://example.com'), /blocked/);
});
