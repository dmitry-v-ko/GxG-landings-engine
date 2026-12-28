import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildProfileBundle } from '../../scripts/profile-bundle.mjs';

test('the reverse profile bundle built from clients/reverse equals the test fixture byte for byte and validates', async t => {
  const out = await mkdtemp(join(tmpdir(), 'profile-bundle-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  // Published versions stay in place; the build adds the next one beside them.
  for (const v of ['v1', 'v2', 'v3', 'v4'])
    await cp(new URL(`../fixtures/profiles/clients/reverse/${v}`, import.meta.url).pathname, join(out, `reverse/${v}`), { recursive: true });
  const result = await buildProfileBundle('reverse', out);
  assert.equal(result.version, 5);
  assert.match(result.checksum, /^[a-f0-9]{64}$/);
  execFileSync('diff', ['-r', join(out, 'reverse'), new URL('../fixtures/profiles/clients/reverse', import.meta.url).pathname]);
  assert.deepEqual(await buildProfileBundle('reverse', out), result, 'a rebuild gives the same bundle');
});

test('an existing version with other content is refused', async t => {
  const out = await mkdtemp(join(tmpdir(), 'profile-bundle-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  await buildProfileBundle('reverse', out);
  const sums = join(out, 'reverse/v5/CHECKSUMS.sha256');
  await writeFile(sums, (await readFile(sums, 'utf8')).replace(/^./, '0'));
  await assert.rejects(buildProfileBundle('reverse', out), /exists with other content/);
});
