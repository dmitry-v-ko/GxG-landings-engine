import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { harness, EXECUTE } from '../fixtures/mcp/harness.mjs';
import { waitlistFiles, landingSettings } from '../../src/waitlist.mjs';
import { trackingAttributes } from '../../src/adapters/posthog/tracking.mjs';
import { FakePublisher } from '../../src/adapters/vercel/index.mjs';
const html = '<body data-posthog-key="phc_public" data-posthog-host="https://eu.i.posthog.com"><script src="/landing.js"></script><div class="analytics-consent"></div></body>';

const delivery = { kind: 'loops', client: 'reverse', apiKeyEnv: 'LOOPS_API_KEY_REVERSE', mailingListId: 'list_hub', userGroup: 'reverse-waitlist', consentTextVersion: 'ru-test-1' };
const live = { demoMode: false, utmKnown: ['meta'] };

let loaded = 0;
async function load(files) {
  const directory = await mkdtemp(join(tmpdir(), 'hub-artifact-'));
  for (const [path, bytes] of Object.entries(files)) {
    await mkdir(join(directory, path, '..'), { recursive: true });
    await writeFile(join(directory, path), bytes);
  }
  // A fresh query string: each artifact is its own module graph.
  return (await import(pathToFileURL(join(directory, 'api/subscribe.mjs')) + '?' + loaded++)).default;
}

// Builds the Hub publication artifact through execute and loads its /api/subscribe function from disk.
async function publishedArtifact(t, options) {
  const h = await harness(t, options);
  const result = await h.http(EXECUTE, await h.execution(), { authorization: `Bearer ${await h.sign('service')}` });
  assert.equal(result.body.status, 'succeeded', JSON.stringify(result.body));
  const { files } = h.calls.find(c => c[0] === 'publisher.deploy')[1];
  const pages = JSON.parse(Buffer.from(files['api/_lib/pages.json']));
  return { h, files, pages, handler: await load(files) };
}

async function post(handler, body, headers = { host: 'example.test', origin: 'https://example.test' }) {
  const result = {};
  const res = { setHeader() {}, status(s) { result.status = s; return this; }, json(v) { result.body = v; return this; } };
  await handler({ method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body }, res);
  return result;
}

const leadFor = key => {
  const [build, version] = key.split('/');
  return { email: 'person@example.com', consent: true, source: 'closing', build, version, campaign: 'ignored', utm: { utm_term: 'Example Surname' } };
};

function fakeNetwork(t) {
  const saved = { key: process.env.LOOPS_API_KEY_REVERSE, hook: process.env.LEAD_WEBHOOK_URL, fetch: globalThis.fetch };
  const calls = [];
  globalThis.fetch = async (url, o) => { calls.push([String(url), o]); return new Response(JSON.stringify({ success: true, id: 'c' }), { status: 200 }); };
  calls.restore = () => {
    globalThis.fetch = saved.fetch;
    for (const [name, value] of [['LOOPS_API_KEY_REVERSE', saved.key], ['LEAD_WEBHOOK_URL', saved.hook]])
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
  };
  t.after(calls.restore);
  process.env.LOOPS_API_KEY_REVERSE = 'test-key-not-real';
  process.env.LEAD_WEBHOOK_URL = 'https://webhook.example/leads';
  return calls;
}

test('a Hub publication carries a working /api/subscribe with the client config and pinned pages', async t => {
  const { files, pages, handler } = await publishedArtifact(t, { waitlist: { delivery: async clientId => clientId === 'reverse' ? delivery : undefined, settings: async () => live } });
  for (const path of ['api/subscribe.mjs', 'api/_lib/leads.mjs', 'api/_lib/loops.mjs', 'api/_lib/runtime.json', 'api/_lib/pages.json'])
    assert.ok(Object.hasOwn(files, path), path);
  assert.deepEqual(JSON.parse(Buffer.from(files['api/_lib/runtime.json'])), { source: 'hub', demoMode: false, leadDelivery: delivery, versions: null });
  const keys = Object.keys(pages);
  assert.ok(keys.length >= 1 && keys.every(k => /^[a-f0-9]{64}\/ex-spend-[a-z0-9-]+$/.test(k)), keys.join());
  assert.ok(Object.values(pages).every(p => p.consentTextVersion === 'ru-test-1' && p.campaign === 'ex-spend'));

  const calls = fakeNetwork(t);
  assert.deepEqual(await post(handler, leadFor(keys[0])), { status: 200, body: { ok: true, saved: 'loops' } });
  assert.equal(calls.length, 1);
  const contact = JSON.parse(calls[0][1].body);
  assert.deepEqual(contact.mailingLists, { list_hub: true });
  assert.equal(contact.landingCampaign, 'ex-spend');
  assert.equal(contact.waitlistConsentVersion, 'ru-test-1');
  assert.equal(contact.utmTerm, 'Example Surname');
  const [build, version] = keys[0].split('/');
  for (const bad of [{ ...leadFor(keys[0]), build: 'f'.repeat(64) }, { ...leadFor(keys[0]), version: 'ex-spend-zz' }, { ...leadFor(keys[0]), build: undefined },
    { ...leadFor(keys[0]), consent: false }, { ...leadFor(`${build}/${version}`), version: '__proto__' }])
    assert.equal((await post(handler, bad)).status, 400);
  assert.equal(calls.length, 1);
});

test('the client domain reaches the Hub handler through /api/hub-subscribe/: its Origin is allowed, others are not', async t => {
  const settings = async () => ({ ...live, allowedHosts: ['lp.example.test'] });
  const { files, pages, handler } = await publishedArtifact(t, { waitlist: { delivery: async () => delivery, settings } });
  assert.equal(Buffer.from(files['api/hub-subscribe.mjs']).toString(), 'export { default } from "./subscribe.mjs";\n');
  assert.deepEqual(JSON.parse(Buffer.from(files['api/_lib/runtime.json'])).allowedHosts, ['lp.example.test']);
  const calls = fakeNetwork(t);
  const lead = { ...leadFor(Object.keys(pages)[0]), ad_id: '120212345678901234' };
  const rewritten = { host: 'hub.vercel.example', origin: 'https://lp.example.test' };
  assert.deepEqual(await post(handler, lead, rewritten), { status: 200, body: { ok: true, saved: 'loops' } });
  const contact = JSON.parse(calls[0][1].body);
  assert.equal(contact.adId, '120212345678901234');
  assert.match(contact.source, /@lp\.example\.test$/);
  assert.equal((await post(handler, lead, { host: 'hub.vercel.example', origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(handler, { ...lead, ad_id: '+15551234567' }, rewritten)).status, 200);
  assert.equal(JSON.parse(calls[1][1].body).adId, undefined);
  assert.equal(calls.length, 2);
});

test('a page recorded without a consent version still saves, labelled as the text shown on that page', async t => {
  const { files, pages } = await publishedArtifact(t, { waitlist: { delivery: async () => delivery, settings: async () => live } });
  const registry = Object.fromEntries(Object.entries(pages).map(([k, v]) => [k, { ...v, consentTextVersion: '' }]));
  const handler = await load({ ...files, 'api/_lib/pages.json': Buffer.from(JSON.stringify(registry)) });
  const calls = fakeNetwork(t);
  assert.deepEqual(await post(handler, leadFor(Object.keys(pages)[0])), { status: 200, body: { ok: true, saved: 'loops' } });
  assert.equal(JSON.parse(calls[0][1].body).waitlistConsentVersion, 'as-shown-on-page');
});

test('landing settings allow the public base URL host', () => {
  assert.deepEqual(landingSettings(JSON.stringify({ baseUrl: 'https://lp.revrs.ai', demoMode: false })).allowedHosts, ['lp.revrs.ai']);
  assert.equal(landingSettings('{}').allowedHosts, undefined);
});

test('demo mode from the landing settings reaches the Hub handler and the page', async t => {
  const analytics = { trackingConfig: async () => ({ host: 'https://eu.i.posthog.com', projectKey: 'phc_public' }) };
  for (const settings of [async () => ({ demoMode: true, utmKnown: [] }), undefined]) {
    const { h, pages, handler } = await publishedArtifact(t, { analytics, waitlist: { delivery: async () => delivery, ...(settings ? { settings } : {}) } });
    const calls = fakeNetwork(t);
    assert.deepEqual(await post(handler, leadFor(Object.keys(pages)[0])), { status: 503, body: { error: 'demo_mode' } });
    assert.equal(calls.length, 0);
    calls.restore();
    const tracking = h.calls.find(c => c[0] === 'catalogue.build')[1].tracking;
    assert.equal(tracking.demo, true);
    assert.equal(trackingAttributes(tracking, { key: 'a', sections: [] })['data-demo'], 'true');
  }
  assert.deepEqual(landingSettings('{"demoMode": true}'), { demoMode: true, utmKnown: [] });
  const fifty = Array.from({ length: 50 }, (_, i) => `v${i}`);
  assert.equal(landingSettings(JSON.stringify({ analyticsUtmValues: [...fifty, ...fifty] })).utmKnown.length, 50);
  assert.throws(() => landingSettings(JSON.stringify({ analyticsUtmValues: [...fifty, 'v50'] })), /50/);
  assert.equal(landingSettings('{}').demoMode, true);
  assert.equal(landingSettings('{"demoMode": false}').demoMode, false);
  assert.throws(() => landingSettings('{"analyticsUtmValues": ["Example Surname"]}'));
});

test('50 trusted settings values plus request channel values never fail a publication or reach the known list', async t => {
  const fifty = Array.from({ length: 50 }, (_, i) => `v${i}`);
  const analytics = { trackingConfig: async () => ({ host: 'https://eu.i.posthog.com', projectKey: 'phc_public' }) };
  const h = await harness(t, { analytics, waitlist: { delivery: async () => delivery, settings: async () => ({ demoMode: false, utmKnown: fifty }) } });
  const execution = await h.execution();
  const result = await h.http(EXECUTE, execution, { authorization: `Bearer ${await h.sign('service')}` });
  assert.equal(result.body.status, 'succeeded', JSON.stringify(result.body));
  const tracking = h.calls.find(c => c[0] === 'catalogue.build')[1].tracking;
  assert.deepEqual(tracking.utm_known, fifty);
  const known = trackingAttributes(tracking, { key: 'a', sections: [] })['data-utm-known'].split(' ');
  for (const value of [execution.args.channel_context?.source, execution.args.channel_context?.medium, execution.args.utm_campaign].filter(Boolean))
    if (!fifty.includes(value) && value !== tracking.hypothesis_key) assert.ok(!known.includes(value), value);
  assert.equal(trackingAttributes({ ...tracking, utm_known: [...fifty, ...fifty] }, { key: 'a', sections: [] })['data-utm-known'].split(' ').length, 50);
});

test('a Hub handler without client leadDelivery refuses before any transport, even with LEAD_WEBHOOK_URL', async t => {
  const { pages, handler } = await publishedArtifact(t, { waitlist: { delivery: async () => undefined, settings: async () => live } });
  const calls = fakeNetwork(t);
  assert.deepEqual(await post(handler, leadFor(Object.keys(pages)[0])), { status: 503, body: { error: 'receiver_not_configured' } });
  assert.equal(calls.length, 0);
});

test('an earlier page keeps the consent version it was published with after api/ is replaced', async t => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'gxg-publisher-'));
  t.after(() => rm(stateDirectory, { recursive: true, force: true }));
  const publisher = new FakePublisher({ stateDirectory, bindings: { reverse: { projectId: 'prj_test', orgId: 'team_test', baseUrl: 'https://example.test' } } });
  const old = 'b'.repeat(64) + '/old-a', next = 'c'.repeat(64) + '/new-a';
  const publication = async (key, page, consentTextVersion) => ({ clientId: 'reverse', intentId: `intent-${key}`, inputs: { hypothesis: key },
    files: { [`h/${key}/a/index.html`]: html, ...await waitlistFiles({ source: 'hub', demoMode: false, leadDelivery: { ...delivery, consentTextVersion },
      pages: { [page]: { campaign: key, consentTextVersion } } }) } });
  await publisher.deploy(await publication('old', old, 'v1'));
  await publisher.deploy(await publication('new', next, 'v2'));
  const { files } = await publisher.liveSet({ clientId: 'reverse' });
  assert.deepEqual(Object.keys(JSON.parse(files['api/_lib/pages.json'])).sort(), [old, next].sort());
  await assert.rejects(publisher.deploy(await publication('again', old, 'v3')), { code: 'conflict' });
  const handler = await load(files);
  const calls = fakeNetwork(t);
  for (const [key, version] of [[old, 'v1'], [next, 'v2']]) {
    assert.equal((await post(handler, leadFor(key))).status, 200);
    assert.equal(JSON.parse(calls.at(-1)[1].body).waitlistConsentVersion, version);
  }
});
