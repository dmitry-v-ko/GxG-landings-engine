import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { harness, intentId, executionId } from '../fixtures/mcp/harness.mjs';
import { browserEnv, playwrightRenderer } from '../../src/adapters/creatives/playwright.mjs';
import { supabaseBundleStore } from '../../src/adapters/bundles/supabase.mjs';
import { supabaseCreativeStorage } from '../../src/adapters/creatives/supabase-storage.mjs';
import { creativeBrand, creativeInput, renderCreative } from '../../src/creatives.mjs';

const schema = name => JSON.parse(readFileSync(new URL(`../fixtures/mcp/${name}.schema.json`, import.meta.url)));
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addFormat('uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
ajv.addSchema(schema('preview'));
const validIntent = ajv.compile(schema('intent-create'));
const validResult = ajv.compile(schema('effect-result'));

const logo = { primary: 'logo/reverse.png' };
const pairArgs = (extra = {}) => ({ client_ref: 'reverse', hypothesis: 'reverse_budget', landing: { url: 'https://example.test/h/budget/a/', version: 'budget@abc123' },
  creative: { id: 'cr-0123456789abcdef', files: [{ path: 'reverse/cr-0123456789abcdef/' + 'b'.repeat(64) + '.png', sha256: 'b'.repeat(64) }] }, idempotency_key: 'pair-key-0001', ...extra });
const renderArgs = (extra = {}) => ({ client_ref: 'reverse', style: 'glow-violet-square-1', headline: 'Знайте, сколько можно\nтратить до зарплаты', subline: 'Без таблиц', cta: 'Попробовать', idempotency_key: 'render-key-0001', ...extra });
const service = async h => ({ authorization: `Bearer ${await h.sign('service')}` });
const structured = result => result.body.result.structuredContent;

async function approve(h, tool, args, changes = {}) {
  const proposed = await h.call(tool, args);
  assert.ok(!proposed.body.result.isError, proposed.text);
  return { proposed: structured(proposed), execution: await h.effectExecution(tool, h.created().canonical_args, args.idempotency_key, changes) };
}

test('pair: propose returns the pair id and UTM link, creates a valid intent and writes nothing', async t => {
  const h = await harness(t);
  const { pair_id, link, intent_id } = structured(await h.call('bundle.pair.create', pairArgs()));
  assert.equal(intent_id, intentId);
  assert.match(pair_id, /^p[a-p]{16}$/);
  assert.deepEqual(Object.fromEntries(new URL(link).searchParams), { utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'reverse_budget', utm_content: pair_id });
  const intent = h.created();
  assert.ok(validIntent(intent), JSON.stringify(validIntent.errors));
  assert.equal(intent.tool_key, 'bundle.pair.create');
  assert.equal(intent.idempotency_key, 'pair-key-0001');
  assert.ok(!('idempotency_key' in intent.canonical_args));
  assert.equal(h.store.rows.length, 0);
});

test('pair: execute rechecks grants, dispatches once, then stores the pair; a replayed token is refused', async t => {
  const h = await harness(t);
  const { proposed, execution } = await approve(h, 'bundle.pair.create', pairArgs());
  const result = await h.http('/internal/v1/execute/bundle.pair.execute', execution, await service(h));
  assert.equal(result.status, 200, result.text);
  assert.ok(validResult(result.body), JSON.stringify(validResult.errors));
  assert.deepEqual(result.body, { operation_id: intentId, status: 'succeeded', reconciliation_required: false, effect_ref: proposed.pair_id });
  assert.ok(h.calls.findIndex(c => c[0] === 'intent.dispatch') < h.calls.findIndex(c => c[0] === 'store.insert'));
  assert.equal(h.store.rows[0].recorded_by, 'agent:t-pilot:test');
  assert.equal(h.store.rows[0].link, proposed.link);
  const replay = await h.http('/internal/v1/execute/bundle.pair.execute', execution, await service(h));
  assert.equal(replay.status, 401, 'an execution token is single-use');
  assert.equal(h.store.rows.length, 1);
});

test('pair: foreign landing sites, readers, wrong tool tokens and revoked grants never write', async t => {
  const h = await harness(t);
  const foreign = await h.call('bundle.pair.create', pairArgs({ landing: { url: 'https://evil.test/x/', version: 'v1' } }));
  assert.equal(structured(foreign).code, 'invalid_input');
  assert.equal(structured(foreign).details.field, 'landing.url');
  const { execution } = await approve(h, 'bundle.pair.create', pairArgs());
  const wrongPath = await h.http('/internal/v1/execute/bundle.run.execute', execution, await service(h));
  assert.equal(wrongPath.status, 401);
  const reader = await harness(t, { grant: ['read'] });
  assert.equal(structured(await reader.call('bundle.pair.create', pairArgs())).code, 'resource_forbidden');
  const revoked = await harness(t, { grant: ['read'] });
  const replay = await revoked.effectExecution('bundle.pair.create', execution.args);
  assert.equal((await revoked.http('/internal/v1/execute/bundle.pair.execute', replay, await service(revoked))).status, 403);
  assert.ok(![...h.calls, ...revoked.calls].some(c => c[0] === 'store.insert'));
});

test('run: needs an existing pair; execute records results under the approved idempotency key', async t => {
  const h = await harness(t);
  const missing = await h.call('bundle.run.add', { client_ref: 'reverse', pair_id: 'paaaaaaaaaaaaaaaa', idempotency_key: 'run-key-0001' });
  assert.equal(structured(missing).code, 'not_found');
  const pair = await approve(h, 'bundle.pair.create', pairArgs());
  await h.http('/internal/v1/execute/bundle.pair.execute', pair.execution, await service(h));
  const args = { client_ref: 'reverse', pair_id: pair.proposed.pair_id, ad_ref: '120200000001', from: '2026-12-20', to: '2026-12-22',
    results: { spend: '12.50', clicks: 40 }, report_ref: 'https://drive.example/report.xlsx', idempotency_key: 'run-key-0001' };
  const { proposed, execution } = await approve(h, 'bundle.run.add', args, { jti: '33333333-3333-4333-8333-333333333333' });
  assert.match(proposed.run_id, new RegExp(`^${pair.proposed.pair_id}-r[a-f0-9]{12}$`));
  assert.equal(h.created().canonical_args.platform, 'meta');
  const result = await h.http('/internal/v1/execute/bundle.run.execute', execution, await service(h));
  assert.deepEqual(result.body, { operation_id: intentId, status: 'succeeded', reconciliation_required: false, effect_ref: proposed.run_id });
  const run = h.store.rows.find(r => r.kind === 'run');
  assert.deepEqual([run.run_id, run.idempotency_key, run.results, run.recorded_by], [proposed.run_id, 'run-key-0001', { spend: '12.50', clicks: 40 }, 'agent:t-pilot:test']);
  const listed = structured(await h.call('bundle.pairs.list', { client_ref: 'reverse' }));
  assert.equal(listed.truncated, false);
  assert.deepEqual(listed.pairs[0].runs.map(r => r.run_id), [proposed.run_id]);
});

test('run: bad dates, oversized results and unknown corrections are refused before an intent', async t => {
  const h = await harness(t);
  await h.store.insert({ client: 'reverse', company: 'reverse', kind: 'pair', pair_id: 'paaaaaaaaaaaaaaaa' });
  for (const [extra, field] of [[{ from: '2026-12-22', to: '2026-12-20' }, undefined], [{ results: { text: 'x'.repeat(17000) } }, 'results'], [{ run: 'paaaaaaaaaaaaaaaa-typo' }, 'run']]) {
    const result = structured(await h.call('bundle.run.add', { client_ref: 'reverse', pair_id: 'paaaaaaaaaaaaaaaa', idempotency_key: 'run-key-0001', ...extra }));
    assert.ok(['invalid_input', 'not_found'].includes(result.code), JSON.stringify(result));
    if (field) assert.equal(result.details?.field, field);
  }
  assert.ok(!h.calls.includes('intent.create'));
});

test('list: a reader sees only its client and store failures stay secret-free', async t => {
  const h = await harness(t, { grant: ['read'] });
  await h.store.insert({ client: 'other', company: 'other', kind: 'pair', pair_id: 'pbbbbbbbbbbbbbbbb' });
  assert.deepEqual(structured(await h.call('bundle.pairs.list', { client_ref: 'reverse' })), { pairs: [], truncated: false });
  h.fixtures.storeError = new Error('bundle: secret-service-key in text');
  const failed = await h.call('bundle.pairs.list', { client_ref: 'reverse' });
  assert.equal(structured(failed).code, 'temporarily_unavailable');
  assert.ok(!failed.text.includes('secret'));
});

test('creative: propose renders, returns the file in the pair shape and uploads nothing', async t => {
  const h = await harness(t, { logo });
  const result = structured(await h.call('creative.image.render', renderArgs()));
  assert.match(result.creative_id, /^cr-[a-f0-9]{16}$/);
  const [{ path, sha256 }] = result.files;
  assert.equal(path, `reverse/${result.creative_id}/${sha256}.png`);
  const intent = h.created();
  assert.ok(validIntent(intent), JSON.stringify(validIntent.errors));
  assert.equal(intent.canonical_args.sha256, sha256);
  assert.equal(intent.canonical_args.profile_checksum, 'a'.repeat(64));
  assert.equal(intent.preview.attachments[0].sha256, sha256);
  assert.ok(!h.calls.some(c => c[0] === 'storage.put'));
  // The pair accepts the creative exactly as returned.
  const pair = structured(await h.call('bundle.pair.create', pairArgs({ creative: { id: result.creative_id, files: result.files } })));
  assert.match(pair.pair_id, /^p[a-p]{16}$/);
});

test('creative: execute re-renders from the pinned profile and uploads once after dispatch', async t => {
  const h = await harness(t, { logo });
  const { proposed, execution } = await approve(h, 'creative.image.render', renderArgs());
  const result = await h.http('/internal/v1/execute/creative.image.execute', execution, await service(h));
  assert.deepEqual(result.body, { operation_id: intentId, status: 'succeeded', reconciliation_required: false, effect_ref: proposed.files[0].path });
  assert.ok(h.calls.findIndex(c => c[0] === 'intent.dispatch') < h.calls.findIndex(c => c[0] === 'storage.put'));
  assert.deepEqual([...h.storage.objects.keys()], [proposed.files[0].path]);
  assert.equal(h.calls.filter(c => c[0] === 'profile.get').at(-1)[1].pinnedChecksum, 'a'.repeat(64));
});

test('creative: render drift refuses before dispatch; storage failure after dispatch is unknown', async t => {
  const h = await harness(t, { logo });
  const { execution } = await approve(h, 'creative.image.render', renderArgs());
  h.fixtures.renderDrift = 'changed';
  assert.equal((await h.http('/internal/v1/execute/creative.image.execute', execution, await service(h))).status, 409);
  assert.ok(!h.calls.some(c => c[0] === 'intent.dispatch' || c[0] === 'storage.put'));
  const other = await harness(t, { logo });
  const second = await approve(other, 'creative.image.render', renderArgs());
  other.fixtures.storageError = new Error('secret-storage-text');
  const result = await other.http('/internal/v1/execute/creative.image.execute', second.execution, await service(other));
  assert.deepEqual(result.body, { operation_id: intentId, status: 'outcome_unknown', reconciliation_required: true });
  const reconciled = await other.http('/internal/v1/reconcile/creative.image.execute', { intent_id: intentId, execution_id: executionId, idempotency_key: 'render-key-0001' }, await service(other));
  assert.deepEqual(reconciled.body, { intent_id: intentId, execution_id: executionId, finding: 'unknown' });
});

test('creative: unsafe or oversized text and text that does not fit are refused before an intent', async t => {
  const h = await harness(t, { logo });
  for (const [extra, field] of [
    [{ headline: '<img src=x onerror=alert(1)>' }, 'headline'], [{ headline: 'a\u202Eb' }, 'headline'], [{ cta: 'Жми 👉' }, 'cta'],
    [{ subline: 'two\nlines' }, 'subline'], [{ headline: 'x'.repeat(71) }, 'headline'], [{ style: 'other' }, 'style'], [{ headline: ' padded' }, 'headline'],
  ]) {
    const result = structured(await h.call('creative.image.render', renderArgs(extra)));
    assert.equal(result.code, 'invalid_input', JSON.stringify(extra));
    assert.equal(result.details.field, field, JSON.stringify(extra));
  }
  assert.ok(!h.calls.some(c => c[0] === 'renderer.render'));
  h.fixtures.overflow = ['cta'];
  assert.equal(structured(await h.call('creative.image.render', renderArgs())).details.field, 'cta');
  const noLogo = await harness(t);
  assert.equal(structured(await noLogo.call('creative.image.render', renderArgs())).code, 'invalid_input');
  assert.ok(!h.calls.includes('intent.create') && !noLogo.calls.includes('intent.create'));
});

test('creative storage: private content-addressed upload, duplicates are success, errors hide the response', async () => {
  const requests = [];
  const path = `reverse/cr-0123456789abcdef/${'c'.repeat(64)}.png`;
  for (const [status, body, ok] of [[200, { Key: 'x' }, true], [409, { error: 'Duplicate' }, true], [400, { statusCode: '409', error: 'Duplicate' }, true], [403, { message: 'secret-key-echo' }, false]]) {
    const storage = supabaseCreativeStorage({ url: 'https://project.supabase.test', key: 'service-key', fetch: async (url, init) => {
      requests.push([String(url), init.headers['x-upsert'], init.headers['content-type']]);
      return new Response(JSON.stringify(body), { status });
    } });
    if (ok) await storage.put(path, Buffer.from('png'));
    else await assert.rejects(storage.put(path, Buffer.from('png')), error => !error.message.includes('secret') && error.code === 'temporarily_unavailable');
  }
  assert.deepEqual(requests[0], [`https://project.supabase.test/storage/v1/object/creatives/${path}`, 'false', 'image/png']);
  const storage = supabaseCreativeStorage({ url: 'https://project.supabase.test', key: 'k', fetch: () => assert.fail('no request') });
  await assert.rejects(storage.put('../escape.png', Buffer.from('x')), /Invalid creative path/);
  assert.throws(() => supabaseCreativeStorage({ url: 'http://project.supabase.test', key: 'k' }), /HTTPS/);
});

test('creative renderer: real Chromium output is deterministic, Cyrillic and offline', { timeout: 60000 }, async t => {
  try { const { chromium } = await import('playwright'); await (await chromium.launch()).close(); }
  catch { return t.skip('no Chromium binary for this playwright version; run npx playwright install chromium'); }
  const root = new URL('../fixtures/profiles/clients/reverse/v1/', import.meta.url);
  const snapshot = { profile: JSON.parse(readFileSync(new URL('profile.json', root))), files: async path => readFileSync(new URL(path, root)) };
  const brand = await creativeBrand(snapshot);
  const renderer = playwrightRenderer();
  const input = creativeInput({ style: 'glow-violet-square-1', headline: 'Знайте, сколько можно тратить до зарплаты', subline: 'Остаток на каждый день', cta: 'Попробовать' });
  const [a, b] = [await renderCreative(input, { renderer, brand }), await renderCreative(input, { renderer, brand })];
  assert.equal(a.sha256, b.sha256);
  assert.equal(a.png.readUInt32BE(16), 1080);
  assert.equal(a.png.readUInt32BE(20), 1080);
  const other = await renderCreative(creativeInput({ ...input, headline: 'Другой текст' }), { renderer, brand });
  assert.notEqual(other.sha256, a.sha256);
  await assert.rejects(renderCreative(creativeInput({ ...input, headline: 'Сверхдлинноесловобезпробеловкотороененапишешь' }), { renderer, brand }),
    error => error.code === 'invalid_input' && error.details.field === 'headline');
});

test('pair: the same landing and creative under another hypothesis is a conflict at propose and execute; same content returns the stored link', async t => {
  const h = await harness(t);
  const first = await approve(h, 'bundle.pair.create', pairArgs({ hypothesis: 'first' }));
  await h.http('/internal/v1/execute/bundle.pair.execute', first.execution, await service(h));
  const conflict = structured(await h.call('bundle.pair.create', pairArgs({ hypothesis: 'second', idempotency_key: 'pair-key-0002' })));
  assert.equal(conflict.code, 'conflict');
  const same = structured(await h.call('bundle.pair.create', pairArgs({ hypothesis: 'first', idempotency_key: 'pair-key-0003' })));
  assert.equal(same.link, h.store.rows[0].link);
  // An intent approved before the first pair was stored, executed afterwards, is refused before dispatch.
  const other = await harness(t);
  const late = await approve(other, 'bundle.pair.create', pairArgs({ hypothesis: 'second' }), { jti: '44444444-4444-4444-8444-444444444444' });
  const early = await approve(other, 'bundle.pair.create', pairArgs({ hypothesis: 'first', idempotency_key: 'pair-key-0004' }));
  await other.http('/internal/v1/execute/bundle.pair.execute', early.execution, await service(other));
  const refused = await other.http('/internal/v1/execute/bundle.pair.execute', late.execution, await service(other));
  assert.equal(refused.status, 409);
  assert.equal(other.calls.filter(c => c[0] === 'intent.dispatch').length, 1);
  assert.deepEqual(other.store.rows.map(r => new URL(r.link).searchParams.get('utm_campaign')), ['first']);
});

test('pair: creative file paths must be <client>/<creative_id>/<sha256>.png of this client', async t => {
  const h = await harness(t);
  const sha = 'b'.repeat(64);
  for (const path of [`other/cr-0123456789abcdef/${sha}.png`, `reverse/cr-other/${sha}.png`, `reverse/../x/${sha}.png`, `reverse/cr-0123456789abcdef/${'c'.repeat(64)}.png`]) {
    const result = structured(await h.call('bundle.pair.create', pairArgs({ creative: { id: 'cr-0123456789abcdef', files: [{ path, sha256: sha }] } })));
    assert.equal(result.code, 'invalid_input', path);
  }
  assert.ok(!h.calls.includes('intent.create'));
});

test('creative renderer: Chromium starts with an allowlisted environment, never the engine secrets', async () => {
  let options;
  const page = { setContent: async () => {}, evaluate: async () => [], screenshot: async () => Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]) };
  const fake = { chromium: { launch: async o => { options = o; return { newContext: async () => ({ route: async () => {}, newPage: async () => page }), close: async () => {} }; } } };
  const renderer = playwrightRenderer({ load: async () => fake, env: { PATH: '/usr/bin', HOME: '/home/engine', SUPABASE_SERVICE_ROLE_KEY: 'secret-key', HUB_GATEWAY_TOKEN: 'secret-token' } });
  await renderer.render({ html: '<p>x</p>', width: 10, height: 10 });
  assert.deepEqual(options.env, { PATH: '/usr/bin', HOME: '/home/engine' });
  assert.ok(!JSON.stringify(browserEnv(process.env)).includes('SUPABASE'));
});

test('Supabase table and storage requests carrying the key refuse redirects', async () => {
  const seen = [];
  const http = async (url, init) => { seen.push(init.redirect); return new Response('[]', { status: 200 }); };
  await supabaseBundleStore({ url: 'https://project.supabase.test', key: 'k', fetch: http }).list({ client: 'reverse', company: 'reverse' });
  await supabaseCreativeStorage({ url: 'https://project.supabase.test', key: 'k', fetch: http }).put(`reverse/cr-0123456789abcdef/${'c'.repeat(64)}.png`, Buffer.from('x'));
  assert.deepEqual(seen, ['error', 'error']);
});
