import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { harness, EXECUTE } from '../fixtures/mcp/harness.mjs';

const delivery = { kind: 'loops', client: 'reverse', apiKeyEnv: 'LOOPS_API_KEY_REVERSE', mailingListId: 'list_hub', userGroup: 'reverse-waitlist', consentTextVersion: 'ru-test-1' };

// Builds the Hub publication artifact through execute and loads its /api/subscribe function from disk.
async function publishedArtifact(t, options) {
  const h = await harness(t, options);
  const result = await h.http(EXECUTE, await h.execution(), { authorization: `Bearer ${await h.sign('service')}` });
  assert.equal(result.body.status, 'succeeded');
  const { files } = h.calls.find(c => c[0] === 'publisher.deploy')[1];
  const directory = await mkdtemp(join(tmpdir(), 'hub-artifact-'));
  for (const [path, bytes] of Object.entries(files)) {
    await mkdir(join(directory, path, '..'), { recursive: true });
    await writeFile(join(directory, path), bytes);
  }
  const handler = (await import(pathToFileURL(join(directory, 'api/subscribe.mjs')))).default;
  return { files, handler };
}

async function post(handler, body) {
  const result = {};
  const res = { setHeader() {}, status(s) { result.status = s; return this; }, json(v) { result.body = v; return this; } };
  await handler({ method: 'POST', headers: { host: 'example.test', origin: 'https://example.test', 'content-type': 'application/json' }, body }, res);
  return result;
}

const lead = { email: 'person@example.com', consent: true, source: 'closing', version: 'ex-spend-a', campaign: 'ex-spend', utm: { utm_term: 'Example Surname' } };

test('a Hub publication carries a working /api/subscribe with the client config', async t => {
  const { files, handler } = await publishedArtifact(t, { waitlist: { delivery: async clientId => clientId === 'reverse' ? delivery : undefined } });
  assert.ok(Object.keys(files).some(p => /^h\/.+\/index\.html$/.test(p)));
  for (const path of ['api/subscribe.mjs', 'api/_lib/leads.mjs', 'api/_lib/loops.mjs', 'api/_lib/runtime.json'])
    assert.ok(Object.hasOwn(files, path), path);
  assert.deepEqual(JSON.parse(Buffer.from(files['api/_lib/runtime.json'])), { demoMode: false, leadDelivery: delivery, versions: null });

  const saved = { key: process.env.LOOPS_API_KEY_REVERSE, fetch: globalThis.fetch };
  const loops = [];
  globalThis.fetch = async (url, o) => { loops.push([url, o]); return new Response(JSON.stringify({ success: true, id: 'c' }), { status: 200 }); };
  t.after(() => {
    globalThis.fetch = saved.fetch;
    if (saved.key === undefined) delete process.env.LOOPS_API_KEY_REVERSE; else process.env.LOOPS_API_KEY_REVERSE = saved.key;
  });
  process.env.LOOPS_API_KEY_REVERSE = 'test-key-not-real';
  assert.deepEqual(await post(handler, lead), { status: 200, body: { ok: true, saved: 'loops' } });
  assert.equal(loops.length, 1);
  const contact = JSON.parse(loops[0][1].body);
  assert.deepEqual(contact.mailingLists, { list_hub: true });
  assert.equal(contact.landingVersion, 'ex-spend-a');
  assert.equal(contact.landingCampaign, 'ex-spend');
  assert.equal(contact.utmTerm, 'Example Surname');
  for (const bad of [{ ...lead, version: '../x' }, { ...lead, campaign: 'has space' }, { ...lead, consent: false }])
    assert.equal((await post(handler, bad)).status, 400);
  assert.equal(loops.length, 1);
});

test('without client waitlist config the published handler answers, but refuses to save', async t => {
  const { handler } = await publishedArtifact(t);
  assert.deepEqual(await post(handler, lead), { status: 503, body: { error: 'receiver_not_configured' } });
});
