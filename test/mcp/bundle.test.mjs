import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { SignedBundle } from '../../src/adapters/hub/bundle.mjs';

test('[AC-3] [AC-25] grants bundle fails closed on signature, expiry, schema and persisted rollback', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'landing-bundle-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const wrong = generateKeyPairSync('ed25519');
  const built = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString().replace('.000Z', 'Z');
  const document = { schema_version: 1, bundle_version: 'a'.repeat(40), built_at: built, tenants: {},
    platform: { schema_version: 1, services: [{ id: 'executor', kind: 'executor', tenants: ['*'], public_keys: [`ed25519:${publicKey.export({ format: 'jwk' }).x}`] }] } };
  const config = { bundlePath: join(directory, 'bundle.json'), signaturePath: join(directory, 'bundle.sig'), highWaterPath: join(directory, 'highest-built-at'), trustedKeys: { test: publicKey } };
  const write = async (doc, key = privateKey) => {
    const bytes = Buffer.from(JSON.stringify(doc));
    await writeFile(config.bundlePath, bytes);
    await writeFile(config.signaturePath, JSON.stringify({ alg: 'EdDSA', kid: 'test', sig: sign(null, bytes, key).toString('base64url') }));
  };
  const bundle = new SignedBundle(config);
  assert.equal(await bundle.ready(), false);
  await write(document);
  await bundle.reload();
  assert.equal(await bundle.ready(), true);
  const copy = await bundle.current();
  copy.platform.services[0].kind = 'connector';
  assert.equal((await bundle.current()).platform.services[0].kind, 'executor');
  for (const [doc, key] of [[document, wrong.privateKey], [{ ...document, schema_version: 2 }], [{ ...document, built_at: '2000-01-01T00:00:00Z' }], [{ ...document, built_at: '2999-01-01T00:00:00Z' }]]) {
    await write(doc, key);
    await assert.rejects(bundle.reload(), error => error.code === 'temporarily_unavailable');
    assert.equal(await bundle.ready(), false);
  }
  await write(document);
  await bundle.reload();
  const earlier = new Date(Date.parse(built) - 1000).toISOString().replace('.000Z', 'Z');
  await write({ ...document, built_at: earlier });
  const restarted = new SignedBundle(config);
  await assert.rejects(restarted.reload(), error => error.code === 'temporarily_unavailable');
  assert.equal(await restarted.ready(), false);
});
