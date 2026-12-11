import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createEngine } from '../../src/app/engine.mjs';

test('[AC-30] production composition refuses an injected non-production sandbox', async () => {
  await assert.rejects(createEngine({ config: {}, env: { NODE_ENV: 'production' }, sandbox: { wrap: value => value } }), /sandbox/i);
});

test('[AC-30] production start refuses test runner configuration even with NODE_ENV=test', () => {
  const result = spawnSync(process.execPath, ['src/app/start.mjs'], { env: { NODE_ENV: 'test', LANDING_BUILD_RUNNER: 'test' }, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Production start requires the Linux sandbox/);
});
