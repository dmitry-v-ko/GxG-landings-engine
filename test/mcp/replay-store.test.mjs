import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileReplayStore } from '../../src/adapters/hub/replay-store.mjs';

test('[AC-25] replay consumption persists across instances and serializes concurrent attempts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'landing-replay-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const first = new FileReplayStore(directory);
  const second = new FileReplayStore(directory);
  const expiry = Date.now() + 65000;
  assert.deepEqual((await Promise.all([first.consume('identity:jti', expiry), second.consume('identity:jti', expiry)])).sort(), [false, true]);
  assert.equal(await new FileReplayStore(directory).consume('identity:jti', expiry), false);
  assert.equal(await first.consume('execution:jti', expiry), true);
  assert.equal(await first.consume('old', Date.now() - 1), false);
});
