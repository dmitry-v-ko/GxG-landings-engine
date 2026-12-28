import test from 'node:test';
import { trackingPath } from '../../src/adapters/posthog/tracking.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { propose, execute } from '../../src/mcp/publication.mjs';
import { FakePublisher } from '../../src/adapters/vercel/index.mjs';

const adapter = await import('../../src/adapters/landing-identity.mjs').catch(() => ({}));
const fixture = name => JSON.parse(readFileSync(new URL(`../fixtures/core/${name}.json`, import.meta.url)));
export const identity = { tenant_id: 't-pilot', principal: 'agent:t-pilot:test' };
export const binding = { clientId: 'reverse', connectionId: 'landing-pilot', resourceId: 'landing:landing-pilot/client/reverse', baseUrl: 'https://example.test' };
export function request(key = 'new-landing-one') {
  const input = fixture('request');
  delete input.utm_campaign;
  return { ...input, operation: 'new', idempotency_key: key };
}
async function setup(t) {
  assert.equal(typeof adapter.LandingIdentityStore, 'function', 'durable landing identity adapter');
  const directory = await mkdtemp(join(tmpdir(), 'utm-identity-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls = [], intents = new Map();
  const publisher = new FakePublisher({ stateDirectory: directory, bindings: { reverse: { ...binding, projectId: 'prj_test', orgId: 'team_test' } } });
  const ports = {
    identities: new adapter.LandingIdentityStore(directory), publisher,
    profileSource: {
      latest: async () => { calls.push('latest'); return 1; },
      get: async ({ version }) => ({ profile: { client_id: 'reverse', version, locales: ['ru', 'en'], images: [{ id: 'hero-phone', kind: 'screen' }], tokens: {} }, checksum: 'a'.repeat(64), files: async () => Buffer.from('asset') }),
    },
    catalogue: {
      list: async () => { const c = fixture('catalogue'); return { version: c.catalogue_version, layouts: c.layouts, blocks: c.types }; },
      build: async ({ page, tracking }) => {
        calls.push({ tracking });
        return { 'index.html': Buffer.from(`<body data-posthog-key="phc_public" data-posthog-host="https://eu.i.posthog.com"><script src="${trackingPath}"></script><div class="analytics-consent"></div>${page.seo.title}</body>`), [trackingPath.slice(1)]: Buffer.from('// tracking') };
      },
    },
    analytics: { trackingConfig: async () => ({ host: 'https://eu.i.posthog.com', projectKey: 'phc_public' }) },
    intentStore: {
      create: async intent => {
        calls.push('intent');
        const old = intents.get(intent.idempotency_key);
        if (old) { assert.equal(old.canonical_args_hash, intent.canonical_args_hash); return { intent_id: old.id, status: 'approved' }; }
        const id = `intent-${intents.size + 1}`;
        intents.set(intent.idempotency_key, { ...intent, id });
        return { intent_id: id, status: 'approved' };
      },
      dispatch: async () => { calls.push('dispatch'); },
    },
  };
  const proposeInput = input => propose(input, { ...identity, assertion: 'fresh-assertion' }, binding, ports);
  const run = async input => {
    const result = await proposeInput(input), intent = intents.get(input.idempotency_key);
    const body = { args: intent.canonical_args, intent_id: result.intent_id, execution_id: 'exec', execution_token: 'token' };
    const claims = { ten: identity.tenant_id, req: identity.principal, con: binding.connectionId, res: binding.resourceId, idk: input.idempotency_key };
    const outcome = await execute(body, claims, { resolve: async () => binding }, ports);
    assert.equal(outcome.status, 'succeeded');
    return { result, body, claims };
  };
  return { directory, ports, calls, intents, proposeInput, run };
}

function utm(result, variant = 'a') { return new URL(result.planned_utm_urls[variant]).searchParams; }

test('[A6.1][AC-1] sequential creates persist unique campaign and returned URL mappings', async t => {
  const h = await setup(t);
  const a = await h.proposeInput(request()), b = await h.proposeInput(request('new-landing-two'));
  assert.notEqual(a.landing_id, b.landing_id);
  for (const result of [a, b]) {
    assert.match(result.landing_id, /^l-[a-p]{32}$/);
    assert.equal(utm(result).get('utm_campaign'), result.landing_id);
    assert.equal(utm(result).get('utm_content'), 'v-a');
    assert.equal(utm(result).has('utm_source'), false);
    assert.equal(utm(result).has('utm_medium'), false);
    assert.equal(result.live_utm_urls, undefined);
    assert.equal(new URL(result.planned_utm_urls.a).pathname, new URL(result.planned_urls.a).pathname);
  }
  const disk = JSON.parse(await readFile(join(h.directory, 'landing-identities.json'), 'utf8'));
  assert.equal(Object.keys(disk.landings).length, 2);
  assert.equal(disk.landings[a.landing_id].campaign, a.landing_id);
  assert.equal((await readFile(join(h.directory, 'landing-identities.json'), 'utf8')).includes('fresh-assertion'), false);
});

test('[A6.3][AC-3] A/B content remains stable through reorder, removal and re-addition', async t => {
  const h = await setup(t), input = request();
  input.channel_context = { source: 'newsletter', medium: 'email' };
  input.analytics.ab = true;
  input.variants.push({ ...structuredClone(input.variants[0]), key: 'b' });
  const a = await h.proposeInput(input);
  assert.equal(utm(a, 'b').get('utm_campaign'), a.landing_id);
  assert.notEqual(utm(a).get('utm_content'), utm(a, 'b').get('utm_content'));
  assert.equal(utm(a).get('utm_source'), 'newsletter');
  assert.equal(utm(a).get('utm_medium'), 'email');
  const republish = { ...input, operation: 'republish', landing_id: a.landing_id, idempotency_key: 'republish-reorder', variants: [...input.variants].reverse() };
  delete republish.channel_context;
  const b = await h.proposeInput(republish);
  assert.equal(utm(a).toString(), utm(b).toString());
  assert.equal(utm(a, 'b').toString(), utm(b, 'b').toString());
  await h.proposeInput({ ...republish, idempotency_key: 'republish-remove', analytics: { ab: false }, variants: [input.variants[1]] });
  const restored = await h.proposeInput({ ...republish, idempotency_key: 'republish-restore' });
  assert.equal(utm(restored).toString(), utm(a).toString());
  await assert.rejects(h.proposeInput({ ...republish, idempotency_key: 'republish-channel', channel_context: { source: 'changed' } }), { code: 'conflict' });
});

test('[A6.4][AC-4] retry pins survive latest changes and reject mismatched keys before Hub', async t => {
  const h = await setup(t), input = request();
  const a = await h.proposeInput(input);
  h.ports.profileSource.latest = async () => { throw Error('must not resolve latest on retry'); };
  h.ports.catalogue.list = async () => { throw Error('must not resolve catalogue on retry'); };
  assert.deepEqual(await h.proposeInput(input), a);
  const calls = h.calls.length;
  await assert.rejects(h.proposeInput({ ...input, hypothesis: { ...input.hypothesis, statement: 'Changed' } }), { code: 'conflict' });
  assert.equal(h.calls.length, calls);
});

test('[A6.6][AC-6] republication retains UTM and prior live bytes with distinct revision routes', async t => {
  const h = await setup(t), input = request();
  const a = await h.run(input);
  const first = await h.ports.publisher.liveSet({ clientId: 'reverse' });
  const repeat = { ...input, operation: 'republish', landing_id: a.result.landing_id, idempotency_key: 'republish-second' };
  repeat.variants = structuredClone(input.variants);
  repeat.variants[0].seo.title = 'Changed revision';
  const b = await h.run(repeat);
  assert.equal(a.result.landing_id, b.result.landing_id);
  assert.notEqual(a.result.revision_id, b.result.revision_id);
  assert.notEqual(a.result.planned_urls.a, b.result.planned_urls.a);
  assert.equal(utm(a.result).toString(), utm(b.result).toString());
  const live = await h.ports.publisher.liveSet({ clientId: 'reverse' });
  // The waitlist page registry grows; every earlier entry stays as it was.
  for (const [path, bytes] of Object.entries(first.files)) if (path !== 'api/_lib/pages.json') assert.deepEqual(live.files[path], bytes);
  const pages = file => JSON.parse(file['api/_lib/pages.json']);
  assert.deepEqual({ ...pages(live.files), ...pages(first.files) }, pages(live.files));
  assert.ok(Object.keys(pages(live.files)).length > Object.keys(pages(first.files)).length);
  assert.equal(live.landings.length, 2);
  assert.equal(live.landings[1].inputs.landing_id, a.result.landing_id);
  assert.equal(h.calls.find(c => c.tracking)?.tracking.landing_id, a.result.landing_id);
  assert.equal(h.calls.find(c => c.tracking)?.tracking.utm_campaign, a.result.landing_id);
  await execute(a.body, a.claims, { resolve: async () => binding }, h.ports);
  assert.equal(h.ports.publisher.provider.deployments.length, 2);
  const published = await h.proposeInput(input);
  assert.deepEqual(published.live_utm_urls, a.result.planned_utm_urls);
  h.ports.publisher.provider.productionByClient.get('reverse').meta.gxg_build_id = 'external-drift';
  assert.equal((await h.proposeInput(input)).live_utm_urls, undefined);
});

test('[A6.7][AC-7] identical client hypothesis and content explicitly created anew never deduplicate', async t => {
  const h = await setup(t);
  const a = await h.run(request('identical-new-one'));
  const b = await h.run(request('identical-new-two'));
  assert.notEqual(a.result.landing_id, b.result.landing_id);
  assert.notEqual(a.result.planned_urls.a, b.result.planned_urls.a);
  assert.equal((await h.ports.publisher.liveSet({ clientId: 'reverse' })).landings.length, 2);
});

test('[A6.4] binding and canonical tampering fail before build, dispatch or provider', async t => {
  const h = await setup(t), input = request();
  const result = await h.proposeInput(input), original = h.intents.get(input.idempotency_key).canonical_args;
  for (const altered of [{ ...identity, principal: 'agent:t-pilot:other' }, { ...identity, tenant_id: 't-other' }]) {
    await assert.rejects(propose({ ...input, operation: 'republish', landing_id: result.landing_id, idempotency_key: 'stolen-landing' }, altered, binding, h.ports), { code: 'not_found' });
  }
  for (const field of ['utm_campaign', 'revision_id', 'route_key', 'profile_checksum']) {
    const args = { ...original, [field]: 'tampered' };
    await assert.rejects(execute({ args, intent_id: result.intent_id }, { ten: identity.tenant_id, req: identity.principal, con: binding.connectionId, res: binding.resourceId, idk: input.idempotency_key }, { resolve: async () => binding }, h.ports), { code: 'conflict' });
  }
  assert.ok(!h.calls.includes('dispatch'));
  assert.equal(h.ports.publisher.provider.deployments.length, 0);
});

test('[A6.3] unsafe channel input and mixed modes are rejected without reservation', async t => {
  const h = await setup(t);
  for (const channel of ['', 'a/b', 'a+b', 'person@example.test', '79161234567', '7-916-123-45-67', '<script>', 'https://example.test', 'x\n', 'x'.repeat(101)]) {
    await assert.rejects(h.proposeInput({ ...request(), channel_context: { source: channel } }), { code: 'invalid_input' });
  }
  for (const extra of [{ utm_campaign: 'caller' }, { utm_content: 'caller' }, { landing_id: `l-${'a'.repeat(32)}` }, { operation: 'republish' }, { product_ref: 'invented' }]) {
    await assert.rejects(h.proposeInput({ ...request(), ...extra }), { code: 'invalid_input' });
  }
  assert.equal(h.intents.size, 0);
});

test('[A6.5][AC-5] corrupt durable state fails closed rather than reallocating', async t => {
  const h = await setup(t);
  await h.proposeInput(request());
  await writeFile(join(h.directory, 'landing-identities.json'), '{broken', { mode: 0o600 });
  await assert.rejects(h.proposeInput(request()), { code: 'temporarily_unavailable' });
});

test('[A6.4] normalized idempotency keys persist their Hub association', async t => {
  const h = await setup(t), input = request('unicode-key-e\u0301');
  const result = await h.proposeInput(input);
  assert.equal(Object.values(JSON.parse(await readFile(join(h.directory, 'landing-identities.json'), 'utf8')).requests)[0].intentId, result.intent_id);
  assert.deepEqual(await h.proposeInput({ ...input, idempotency_key: input.idempotency_key.normalize('NFC') }), result);
});

test('[A6.3][A6.5][AC-3][AC-5] M1 inconsistent stored attribution fails before a new intent or execution', async t => {
  const h = await setup(t), input = request();
  const result = await h.proposeInput(input);
  const path = join(h.directory, 'landing-identities.json');
  const initial = JSON.parse(await readFile(path, 'utf8'));
  const intent = h.intents.get(input.idempotency_key);
  const claims = { ten: identity.tenant_id, req: identity.principal, con: binding.connectionId, res: binding.resourceId, idk: input.idempotency_key };
  const mutations = [
    landing => { landing.channel.source = 'synthetic-person@example.test'; landing.content.a = 'v-z'; },
    landing => { landing.content.a = 'v-z'; },
    landing => { landing.channel.source = 'changed-safe-source'; },
    landing => { landing.channel.medium = '7-916-123-45-67'; },
  ];
  for (const mutate of mutations) {
    const damaged = structuredClone(initial);
    mutate(damaged.landings[result.landing_id]);
    await writeFile(path, JSON.stringify(damaged), { mode: 0o600 });
    const calls = h.calls.length;
    await assert.rejects(h.proposeInput({ ...input, operation: 'republish', landing_id: result.landing_id, idempotency_key: 'corrupted-republish' }), { code: 'temporarily_unavailable' });
    await assert.rejects(execute({ args: intent.canonical_args, intent_id: result.intent_id }, claims, { resolve: async () => binding }, h.ports), { code: 'temporarily_unavailable' });
    assert.equal(h.calls.length, calls);
    assert.equal(h.intents.size, 1);
    assert.equal(h.ports.publisher.provider.deployments.length, 0);
  }
});

test('[A6.4][AC-4] M1 a corrupt stored UTM URL is never returned as receipt-verified live', async t => {
  const h = await setup(t), input = request('receipt-link-probe');
  const { result } = await h.run(input);
  assert.deepEqual((await h.proposeInput(input)).live_utm_urls, result.planned_utm_urls);
  const path = join(h.directory, 'landing-identities.json');
  const damaged = JSON.parse(await readFile(path, 'utf8'));
  Object.values(damaged.requests)[0].plan.planned_utm_urls.a = 'https://unrelated.example.test/unverified';
  await writeFile(path, JSON.stringify(damaged), { mode: 0o600 });
  const calls = h.calls.length;
  await assert.rejects(h.proposeInput(input), { code: 'temporarily_unavailable' });
  assert.equal(h.calls.length, calls);
  assert.equal(h.ports.publisher.provider.deployments.length, 1);
});

const shortUrl = /^https:\/\/example\.test\/([a-z0-9]{6})\/$/;

test('[SHORT-1] new pages get stable unique short public codes served from <code>/index.html', async t => {
  const h = await setup(t), input = request('short-new');
  input.analytics.ab = true;
  input.variants.push({ ...structuredClone(input.variants[0]), key: 'b' });
  const { result } = await h.run(input);
  const codes = Object.values(result.planned_urls).map(url => url.match(shortUrl)?.[1]);
  assert.ok(codes.every(code => /[0-9]/.test(code ?? '')), JSON.stringify(result.planned_urls));
  assert.equal(new Set(codes).size, 2);
  for (const key of ['a', 'b']) assert.equal(result.planned_utm_urls[key].split('?')[0], result.planned_urls[key]);
  const disk = JSON.parse(await readFile(join(h.directory, 'landing-identities.json'), 'utf8'));
  assert.deepEqual(Object.values(Object.values(disk.requests)[0].publication.page_codes).sort(), [...codes].sort());
  const live = await h.ports.publisher.liveSet({ clientId: 'reverse' });
  for (const code of codes) assert.ok(live.files[`${code}/index.html`]);
  assert.ok(!Object.keys(live.files).some(path => path.startsWith('h/')));
  // Replay of the same request keeps the codes; a republication is a new page with new codes.
  assert.deepEqual((await h.proposeInput(input)).planned_urls, result.planned_urls);
  const again = await h.proposeInput({ ...input, operation: 'republish', landing_id: result.landing_id, idempotency_key: 'short-republish' });
  assert.ok(Object.values(again.planned_urls).every(url => shortUrl.test(url) && !Object.values(result.planned_urls).includes(url)));
});

test('[SHORT-2] a ledger record reserved before short codes keeps its long route through replay and execution', async t => {
  const h = await setup(t), input = request('legacy-route');
  await h.proposeInput(input);
  const path = join(h.directory, 'landing-identities.json');
  const ledger = JSON.parse(await readFile(path, 'utf8'));
  const record = Object.values(ledger.requests)[0];
  delete record.publication.page_codes;
  const { idempotency_key, ...canonical } = { ...record.plan.intent.canonical_args, idempotency_key: input.idempotency_key };
  delete canonical.page_codes;
  const { publicationPlan } = await import('../../src/core/publish.mjs');
  record.plan = publicationPlan(canonical, { idempotency_key }, { identity, connectionId: binding.connectionId, binding });
  await writeFile(path, JSON.stringify(ledger), { mode: 0o600 });
  h.intents.set(input.idempotency_key, { ...record.plan.intent, id: h.intents.get(input.idempotency_key).id });
  const replay = await h.proposeInput(input);
  assert.equal(replay.planned_urls.a, `https://example.test/h/${record.publication.route_key}/a/`);
  assert.match(record.publication.route_key, /^l-[a-p]{32}-r-[a-p]{32}$/);
  const claims = { ten: identity.tenant_id, req: identity.principal, con: binding.connectionId, res: binding.resourceId, idk: input.idempotency_key };
  const outcome = await execute({ args: record.plan.intent.canonical_args, intent_id: replay.intent_id, execution_id: 'exec', execution_token: 'token' }, claims, { resolve: async () => binding }, h.ports);
  assert.equal(outcome.status, 'succeeded');
  assert.ok((await h.ports.publisher.liveSet({ clientId: 'reverse' })).files[`h/${record.publication.route_key}/a/index.html`]);
  // A new publication next to the legacy record still gets a short address.
  assert.match((await h.proposeInput(request('after-legacy'))).planned_urls.a, shortUrl);
});

test('[SHORT-3] malformed, reserved or reused stored page codes fail closed', async t => {
  const h = await setup(t);
  await h.proposeInput(request('codes-one'));
  await h.proposeInput(request('codes-two'));
  const path = join(h.directory, 'landing-identities.json');
  const initial = JSON.parse(await readFile(path, 'utf8'));
  const [one, two] = Object.keys(initial.requests);
  for (const mutate of [
    l => { l.requests[two].publication.page_codes.a = l.requests[one].publication.page_codes.a; },
    l => { l.requests[one].publication.page_codes.a = 'abcdef'; },
    l => { l.requests[one].publication.page_codes.a = 'ab12'; },
    l => { l.requests[one].publication.page_codes = { b: l.requests[one].publication.page_codes.a }; },
  ]) {
    const damaged = structuredClone(initial);
    mutate(damaged);
    await writeFile(path, JSON.stringify(damaged), { mode: 0o600 });
    await assert.rejects(h.proposeInput(request('codes-three')), { code: 'temporarily_unavailable' });
  }
});
