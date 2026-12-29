import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { harness, intentId, executionId } from '../fixtures/mcp/harness.mjs';
import { supabaseBundleStore } from '../../src/adapters/bundles/supabase.mjs';
import { addRun } from '../../src/bundles.mjs';
import { hypothesisOperationKey, metricsOperationKey, statusOperationKey } from '../../src/mcp/bundles.mjs';

const schema = name => JSON.parse(readFileSync(new URL(`../fixtures/mcp/${name}.schema.json`, import.meta.url)));
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addFormat('uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
ajv.addSchema(schema('preview'));
const validIntent = ajv.compile(schema('intent-create'));
const validResult = ajv.compile(schema('effect-result'));

const pairArgs = (extra = {}) => ({ client_ref: 'reverse', hypothesis: 'reverse_budget', landing: { url: 'https://example.test/h/budget/a/', version: 'budget@abc123' },
  creative: { id: 'cr-0123456789abcdef', files: [{ path: 'reverse/cr-0123456789abcdef/' + 'b'.repeat(64) + '.png', sha256: 'b'.repeat(64) }] }, idempotency_key: 'pair-key-0001', ...extra });
const recorded = (h, hypothesis = 'reverse_budget', status = 'draft') => h.store.insert({ client: 'reverse', company: 'reverse', kind: 'hypothesis', hypothesis,
  statement: 'Budget framing lifts signups', target_metric: 'signup conversion', expected_change: '+20%', status, recorded_by: 'test' });
const omitIntent = ({ intent_id, ...rest }) => rest;
// Canonical args of a pair proposal, as Hub would send them to execute.
const normalizePair = ({ idempotency_key, business_task_id, ...args }) => args;
const service = async h => ({ authorization: `Bearer ${await h.sign('service')}` });
const structured = result => result.body.result.structuredContent;

async function approve(h, tool, args, changes = {}) {
  const proposed = await h.call(tool, args);
  assert.ok(!proposed.body.result.isError, proposed.text);
  return { proposed: structured(proposed), execution: await h.effectExecution(tool, h.created().canonical_args, args.idempotency_key, changes) };
}

test('pair: propose returns the pair id and UTM link, creates a valid intent and writes nothing', async t => {
  const h = await harness(t);
  await recorded(h);
  const { pair_id, link, intent_id } = structured(await h.call('bundle.pair.create', pairArgs()));
  assert.equal(intent_id, intentId);
  assert.match(pair_id, /^p[a-p]{16}$/);
  assert.deepEqual(Object.fromEntries(new URL(link).searchParams), { utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'reverse_budget', utm_content: pair_id });
  const intent = h.created();
  assert.ok(validIntent(intent), JSON.stringify(validIntent.errors));
  assert.equal(intent.tool_key, 'bundle.pair.create');
  assert.equal(intent.idempotency_key, 'pair-key-0001');
  assert.ok(!('idempotency_key' in intent.canonical_args));
  assert.equal(h.store.rows.filter(r => r.kind === 'pair').length, 0);
});

test('pair: execute rechecks grants, dispatches once, then stores the pair; a replayed token is refused', async t => {
  const h = await harness(t);
  await recorded(h);
  const { proposed, execution } = await approve(h, 'bundle.pair.create', pairArgs());
  const result = await h.http('/internal/v1/execute/bundle.pair.execute', execution, await service(h));
  assert.equal(result.status, 200, result.text);
  assert.ok(validResult(result.body), JSON.stringify(validResult.errors));
  assert.deepEqual(result.body, { operation_id: intentId, status: 'succeeded', reconciliation_required: false, effect_ref: proposed.pair_id });
  assert.ok(h.calls.findIndex(c => c[0] === 'intent.dispatch') < h.calls.findIndex(c => c[0] === 'store.insert'));
  const stored = h.store.rows.filter(r => r.kind === 'pair');
  assert.equal(stored[0].recorded_by, 'agent:t-pilot:test');
  assert.equal(stored[0].link, proposed.link);
  const replay = await h.http('/internal/v1/execute/bundle.pair.execute', execution, await service(h));
  assert.equal(replay.status, 401, 'an execution token is single-use');
  assert.equal(h.store.rows.filter(r => r.kind === 'pair').length, 1);
});

test('pair: foreign landing sites, readers, wrong tool tokens and revoked grants never write', async t => {
  const h = await harness(t);
  await recorded(h);
  const foreign = await h.call('bundle.pair.create', pairArgs({ landing: { url: 'https://evil.test/x/', version: 'v1' } }));
  assert.equal(structured(foreign).code, 'invalid_input');
  assert.equal(structured(foreign).details.field, 'landing.url');
  const { execution } = await approve(h, 'bundle.pair.create', pairArgs());
  const wrongPath = await h.http('/internal/v1/execute/bundle.run.execute', execution, await service(h));
  assert.equal(wrongPath.status, 401);
  const reader = await harness(t, { grant: ['read'] });
  assert.equal(structured(await reader.call('bundle.pair.create', pairArgs())).code, 'resource_forbidden');
  const revoked = await harness(t, { grant: ['read'] });
  await recorded(revoked);
  const replay = await revoked.effectExecution('bundle.pair.create', execution.args);
  assert.equal((await revoked.http('/internal/v1/execute/bundle.pair.execute', replay, await service(revoked))).status, 403);
  assert.ok(![...h.calls, ...revoked.calls].some(c => c[0] === 'store.insert'));
});

test('run: needs an existing pair; execute records results under the approved idempotency key', async t => {
  const h = await harness(t);
  const missing = await h.call('bundle.run.add', { client_ref: 'reverse', pair_id: 'paaaaaaaaaaaaaaaa', idempotency_key: 'run-key-0001' });
  assert.equal(structured(missing).code, 'not_found');
  await recorded(h);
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

test('pair: the same landing and creative under another hypothesis is a conflict at propose and execute; same content returns the stored link', async t => {
  const h = await harness(t);
  await recorded(h, 'first');
  await recorded(h, 'second');
  const first = await approve(h, 'bundle.pair.create', pairArgs({ hypothesis: 'first' }));
  await h.http('/internal/v1/execute/bundle.pair.execute', first.execution, await service(h));
  const conflict = structured(await h.call('bundle.pair.create', pairArgs({ hypothesis: 'second', idempotency_key: 'pair-key-0002' })));
  assert.equal(conflict.code, 'conflict');
  const same = structured(await h.call('bundle.pair.create', pairArgs({ hypothesis: 'first', idempotency_key: 'pair-key-0003' })));
  assert.equal(same.link, h.store.rows.find(r => r.kind === 'pair').link);
  // An intent approved before the first pair was stored, executed afterwards, is refused before dispatch.
  const other = await harness(t);
  await recorded(other, 'first');
  await recorded(other, 'second');
  const late = await approve(other, 'bundle.pair.create', pairArgs({ hypothesis: 'second' }), { jti: '44444444-4444-4444-8444-444444444444' });
  const early = await approve(other, 'bundle.pair.create', pairArgs({ hypothesis: 'first', idempotency_key: 'pair-key-0004' }));
  await other.http('/internal/v1/execute/bundle.pair.execute', early.execution, await service(other));
  const refused = await other.http('/internal/v1/execute/bundle.pair.execute', late.execution, await service(other));
  assert.equal(refused.status, 409);
  assert.equal(other.calls.filter(c => c[0] === 'intent.dispatch').length, 1);
  assert.deepEqual(other.store.rows.filter(r => r.kind === 'pair').map(r => new URL(r.link).searchParams.get('utm_campaign')), ['first']);
});

test('pair: creative file paths must be <client>/<creative_id>/<sha256>.png of this client', async t => {
  const h = await harness(t);
  await recorded(h);
  const sha = 'b'.repeat(64);
  for (const path of [`other/cr-0123456789abcdef/${sha}.png`, `reverse/cr-other/${sha}.png`, `reverse/../x/${sha}.png`, `reverse/cr-0123456789abcdef/${'c'.repeat(64)}.png`]) {
    const result = structured(await h.call('bundle.pair.create', pairArgs({ creative: { id: 'cr-0123456789abcdef', files: [{ path, sha256: sha }] } })));
    assert.equal(result.code, 'invalid_input', path);
  }
  assert.ok(!h.calls.includes('intent.create'));
});

test('Supabase table requests carrying the key refuse redirects', async () => {
  const seen = [];
  const http = async (url, init) => { seen.push(init.redirect); return new Response('[]', { status: 200 }); };
  await supabaseBundleStore({ url: 'https://project.supabase.test', key: 'k', fetch: http }).list({ client: 'reverse', company: 'reverse' });
  assert.deepEqual(seen, ['error']);
});

const hypothesisArgs = (extra = {}) => ({ client_ref: 'reverse', hypothesis: 'reverse_budget', statement: 'Budget framing lifts signups',
  target_metric: 'signup conversion', expected_change: '+20%', idempotency_key: 'hyp-key-0001', ...extra });

test('pair: a hypothesis without a record for this client is refused at propose and again before dispatch', async t => {
  const h = await harness(t);
  await h.store.insert({ client: 'other', company: 'other', kind: 'hypothesis', hypothesis: 'reverse_budget', statement: 's', target_metric: 'm', expected_change: 'e', status: 'draft', recorded_by: 'test' });
  const refused = structured(await h.call('bundle.pair.create', pairArgs()));
  assert.deepEqual([refused.code, refused.details?.field], ['not_found', 'hypothesis']);
  assert.ok(!h.calls.includes('intent.create'));
  const execution = await h.effectExecution('bundle.pair.create', normalizePair(pairArgs()), 'pair-key-0001');
  assert.equal((await h.http('/internal/v1/execute/bundle.pair.execute', execution, await service(h))).status, 404);
  assert.ok(!h.calls.some(c => c[0] === 'intent.dispatch' || c[0] === 'store.insert'));
});

test('hypothesis: propose writes nothing, execute records a draft by the requester; a second create is a conflict', async t => {
  const h = await harness(t);
  const { proposed, execution } = await approve(h, 'bundle.hypothesis.create', hypothesisArgs());
  assert.deepEqual(omitIntent(proposed), { status: 'approved', hypothesis: 'reverse_budget', hypothesis_status: 'draft' });
  const intent = h.created();
  assert.ok(validIntent(intent), JSON.stringify(validIntent.errors));
  assert.equal(h.store.rows.length, 0);
  const result = await h.http('/internal/v1/execute/bundle.hypothesis.execute', execution, await service(h));
  assert.deepEqual(result.body, { operation_id: intentId, status: 'succeeded', reconciliation_required: false, effect_ref: 'reverse_budget' });
  const [row] = h.store.rows;
  const key = hypothesisOperationKey({ tenant: 't-pilot', requester: 'agent:t-pilot:test', client: 'reverse', company: 'reverse', idempotency_key: 'hyp-key-0001' });
  assert.match(key, /^hypothesis:[a-f0-9]{64}$/);
  assert.deepEqual([row.kind, row.status, row.recorded_by, row.idempotency_key, row.target_metric], ['hypothesis', 'draft', 'agent:t-pilot:test', key, 'signup conversion']);
  const again = structured(await h.call('bundle.hypothesis.create', hypothesisArgs({ idempotency_key: 'hyp-key-0002' })));
  assert.deepEqual([again.code, again.details?.field], ['conflict', 'hypothesis']);
  const reader = await harness(t, { grant: ['read'] });
  assert.equal(structured(await reader.call('bundle.hypothesis.create', hypothesisArgs())).code, 'resource_forbidden');
});

test('hypothesis: status moves forward through approved intents; a stale intent is refused before dispatch', async t => {
  const h = await harness(t);
  await recorded(h);
  const unknown = structured(await h.call('bundle.hypothesis.update_status', { client_ref: 'reverse', hypothesis: 'nope', status: 'running', idempotency_key: 'st-key-0001' }));
  assert.deepEqual([unknown.code, unknown.details?.field], ['not_found', 'hypothesis']);
  const skip = structured(await h.call('bundle.hypothesis.update_status', { client_ref: 'reverse', hypothesis: 'reverse_budget', status: 'confirmed', idempotency_key: 'st-key-0001' }));
  assert.deepEqual([skip.code, skip.details?.field], ['conflict', 'status']);
  assert.ok(!h.calls.includes('intent.create'));
  const running = await approve(h, 'bundle.hypothesis.update_status', { client_ref: 'reverse', hypothesis: 'reverse_budget', status: 'running', idempotency_key: 'st-key-0002' });
  const stale = await approve(h, 'bundle.hypothesis.update_status', { client_ref: 'reverse', hypothesis: 'reverse_budget', status: 'running', idempotency_key: 'st-key-0003' },
    { jti: '55555555-5555-4555-8555-555555555555' });
  const done = await h.http('/internal/v1/execute/bundle.hypothesis_status.execute', running.execution, await service(h));
  assert.equal(done.body.effect_ref, 'reverse_budget:running');
  const refused = await h.http('/internal/v1/execute/bundle.hypothesis_status.execute', stale.execution, await service(h));
  assert.equal(refused.status, 409);
  assert.equal(h.calls.filter(c => c[0] === 'intent.dispatch').length, 1);
  const latest = h.store.rows.at(-1);
  assert.deepEqual([latest.status, latest.statement, latest.recorded_by], ['running', 'Budget framing lifts signups', 'agent:t-pilot:test']);
});

test('hypotheses list: current status, creator, pairs and a status filter, scoped to the client', async t => {
  const h = await harness(t, { grant: ['read'] });
  await recorded(h, 'reverse_budget');
  await recorded(h, 'reverse_budget', 'running');
  await recorded(h, 'reverse_goals');
  await h.store.insert({ client: 'reverse', company: 'reverse', kind: 'pair', pair_id: 'paaaaaaaaaaaaaaaa', hypothesis: 'reverse_budget' });
  await h.store.insert({ client: 'other', company: 'other', kind: 'hypothesis', hypothesis: 'secret', status: 'draft' });
  const listed = structured(await h.call('bundle.hypotheses.list', { client_ref: 'reverse' }));
  assert.deepEqual(listed.hypotheses.map(x => [x.hypothesis, x.status, x.pair_ids]), [['reverse_goals', 'draft', []], ['reverse_budget', 'running', ['paaaaaaaaaaaaaaaa']]]);
  assert.equal(listed.truncated, false);
  const running = structured(await h.call('bundle.hypotheses.list', { client_ref: 'reverse', status: 'running', limit: 1 }));
  assert.deepEqual(running.hypotheses.map(x => x.hypothesis), ['reverse_budget']);
});

// Metrics ----------------------------------------------------------------------------------------------------------

const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const PAIR = 'paaaaaaaaaaaaaaaa';
const metricsArgs = (extra = {}) => ({ client_ref: 'reverse', pair_id: PAIR, from: day(-7), to: day(-1), idempotency_key: 'metrics-key-0001', ...extra });
const normalizeMetrics = ({ idempotency_key, business_task_id, ...args }) => args;
const storedPair = h => h.store.insert({ client: 'reverse', company: 'reverse', kind: 'pair', pair_id: PAIR, hypothesis: 'reverse_budget', link: 'https://example.test/?utm_content=' + PAIR,
  landing: { url: 'https://example.test/', version: 'budget@1' }, creative: { id: 'c', files: [{ path: 'c.png', sha256: 'a'.repeat(64) }] }, recorded_by: 'test' });

test('metrics: propose shows the query and PostHog link and reads nothing; execute reads PostHog before dispatch and stores the numbers', async t => {
  const h = await harness(t);
  await storedPair(h);
  const { proposed, execution } = await approve(h, 'bundle.metrics.record', metricsArgs());
  assert.equal(proposed.pair_id, PAIR);
  assert.match(proposed.source, /^https:\/\/eu\.posthog\.com\/project\/4242\/sql\?open_query=/);
  const intent = h.created();
  assert.ok(validIntent(intent), JSON.stringify(validIntent.errors));
  assert.deepEqual(intent.canonical_args, normalizeMetrics(metricsArgs()));
  const query = intent.preview.fields.find(f => f.label === 'Query').value;
  assert.match(query, new RegExp(`properties\\.pair_id = '${PAIR}'`));
  assert.match(query, /coalesce\(properties\.client_id, 'reverse'\) = 'reverse'/);
  assert.ok(!h.calls.some(c => c[0] === 'posthog.query' || c[0] === 'store.insert'), 'propose neither reads PostHog nor writes');

  const result = await h.http('/internal/v1/execute/bundle.metrics.execute', execution, await service(h));
  assert.equal(result.status, 200, result.text);
  assert.ok(validResult(result.body), JSON.stringify(validResult.errors));
  assert.equal(result.body.effect_ref, `${PAIR}:${day(-7)}..${day(-1)}`);
  const order = c => h.calls.findIndex(x => x[0] === c);
  assert.ok(order('posthog.query') < order('intent.dispatch') && order('intent.dispatch') < order('store.insert'));
  const reads = h.calls.filter(c => c[0] === 'posthog.query');
  assert.deepEqual(reads.map(c => c[1]), Array(2).fill('https://eu.posthog.com/api/projects/4242/query/'));
  assert.deepEqual(reads[0][2], { query: { kind: 'HogQLQuery', query } });
  const row = h.store.rows.find(r => r.kind === 'metrics');
  assert.equal(reads[1][2].query.query, row.results.breakdown_query);
  const key = metricsOperationKey({ tenant: 't-pilot', requester: 'agent:t-pilot:test', client: 'reverse', company: 'reverse', idempotency_key: 'metrics-key-0001' });
  assert.match(key, /^metrics:[a-f0-9]{64}$/);
  assert.deepEqual([row.pair_id, row.platform, row.period_from, row.period_to, row.recorded_by, row.idempotency_key, row.report_ref],
    [PAIR, 'posthog', day(-7), day(-1), 'agent:t-pilot:test', key, proposed.source]);
  // Totals come from the totals query, never from the breakdown rows (120 + 80 views happen to match here).
  assert.deepEqual([row.results.landing_views, row.results.cta_clicks, row.results.leads_saved, row.results.query, row.results.by_version_truncated],
    [200, 40, 5, query, false]);
  assert.deepEqual(row.results.by_version.map(v => [v.version, v.landing_version]), [['budget', 'budget@1'], ['goals', 'budget@1']]);
  // The row names the pair's hypothesis and landing version itself, not only through pair_id.
  assert.deepEqual([row.results.hypothesis, row.results.landing_version], ['reverse_budget', 'budget@1']);

  const listed = structured(await h.call('bundle.pairs.list', { client_ref: 'reverse' }));
  assert.deepEqual(listed.pairs[0].metrics, { period_from: day(-7), period_to: day(-1), hypothesis: 'reverse_budget', landing_version: 'budget@1',
    landing_views: 200, cta_clicks: 40, leads_saved: 5,
    by_version: row.results.by_version, by_version_truncated: false, source: proposed.source, read_at: row.results.read_at, recorded_at: row.recorded_at, recorded_by: 'agent:t-pilot:test' });
});

test('metrics: the agent cannot pass numbers, a query or a source', async t => {
  const h = await harness(t);
  await storedPair(h);
  for (const extra of [{ results: { landing_views: 999 } }, { landing_views: 999 }, { query: 'SELECT 1' }, { report_ref: 'https://eu.posthog.com/x' }]) {
    const refused = structured(await h.call('bundle.metrics.record', metricsArgs(extra)));
    assert.equal(refused.code, 'invalid_input', JSON.stringify(extra));
  }
  assert.ok(!h.calls.includes('intent.create'));
});

test('metrics: unknown pairs and runs, future, reversed, invalid and too long periods are refused before an intent', async t => {
  const h = await harness(t);
  await storedPair(h);
  await h.store.insert({ client: 'other', company: 'other', kind: 'pair', pair_id: 'pbbbbbbbbbbbbbbbb' });
  for (const [extra, code, field] of [
    [{ pair_id: 'pbbbbbbbbbbbbbbbb' }, 'not_found', 'pair_id'],
    [{ run: PAIR + '-rmissing' }, 'not_found', 'run'],
    [{ to: day(1) }, 'invalid_input', 'to'],
    [{ from: day(-1), to: day(-3) }, 'invalid_input', 'to'],
    [{ from: '2026-02-30', to: '2026-03-01' }, 'invalid_input', 'to'],
    [{ from: day(-92), to: day(0) }, 'invalid_input', 'to'],
  ]) {
    const refused = structured(await h.call('bundle.metrics.record', metricsArgs(extra)));
    assert.deepEqual([refused.code, refused.details?.field], [code, field], JSON.stringify(extra));
  }
  assert.ok(!structured(await h.call('bundle.metrics.record', metricsArgs({ from: day(-91), to: day(0) }))).code, '92 days ending today is allowed');
  const unconfigured = await harness(t, { metrics: false });
  await storedPair(unconfigured);
  assert.equal(structured(await unconfigured.call('bundle.metrics.record', metricsArgs())).code, 'effect_disabled');
  const reader = await harness(t, { grant: ['read'] });
  assert.equal(structured(await reader.call('bundle.metrics.record', metricsArgs())).code, 'resource_forbidden');
});

test('metrics: PostHog failures refuse before dispatch and never leak the key or response text', async t => {
  for (const [reply, status] of [
    [() => new Response('phx_secret_read_key invalid', { status: 401 }), 500],
    [() => new Response('busy', { status: 503 }), 503],
    [() => new Response('slow down', { status: 429 }), 429],
    [() => { throw new Error('connect failed phx_secret_read_key'); }, 503],
    [() => Response.json({ columns: ['landing_views', 'cta_clicks', 'leads_saved', 'versions'], results: [[-1, 0, 0, 1]] }), 503],
    [() => Response.json({ unexpected: true }), 503],
    // An empty result with the wrong columns is not a zero result.
    [() => Response.json({ columns: ['visitors'], results: [] }), 503],
    // Totals must be exactly one row.
    [() => Response.json({ columns: ['landing_views', 'cta_clicks', 'leads_saved', 'versions'], results: [] }), 503],
    // The breakdown fails after good totals: nothing is stored either.
    [body => / AS versions\n/.test(body.query.query)
      ? Response.json({ columns: ['landing_views', 'cta_clicks', 'leads_saved', 'versions'], results: [[1, 0, 0, 1]] })
      : Response.json({ columns: ['version', 'landing_views'], results: [] }), 503],
  ]) {
    const h = await harness(t);
    await storedPair(h);
    const { execution } = await approve(h, 'bundle.metrics.record', metricsArgs());
    h.fixtures.posthog = reply;
    const result = await h.http('/internal/v1/execute/bundle.metrics.execute', execution, await service(h));
    assert.equal(result.status, status, result.text);
    assert.ok(!result.text.includes('phx_') && !result.text.includes('busy') && !result.text.includes('connect'), result.text);
    assert.ok(!h.calls.some(c => c[0] === 'intent.dispatch' || c[0] === 'store.insert'));
  }
});

test('metrics: a run must belong to the pair; a repeated execution returns the stored entry without a new read', async t => {
  const h = await harness(t);
  await storedPair(h);
  await h.store.insert({ client: 'reverse', company: 'reverse', kind: 'run', pair_id: PAIR, run_id: PAIR + '-r1', platform: 'meta', recorded_by: 'test' });
  const { execution } = await approve(h, 'bundle.metrics.record', metricsArgs({ run: PAIR + '-r1' }));
  await h.http('/internal/v1/execute/bundle.metrics.execute', execution, await service(h));
  assert.equal(h.store.rows.find(r => r.kind === 'metrics').run_id, PAIR + '-r1');
  const again = await h.effectExecution('bundle.metrics.record', normalizeMetrics(metricsArgs({ run: PAIR + '-r1' })), 'metrics-key-0001', { jti: '66666666-6666-4666-8666-666666666666' });
  const repeated = await h.http('/internal/v1/execute/bundle.metrics.execute', again, await service(h));
  assert.equal(repeated.body.status, 'succeeded', repeated.text);
  assert.equal(h.calls.filter(c => c[0] === 'posthog.query').length, 2, 'one read: totals and breakdown');
  assert.equal(h.store.rows.filter(r => r.kind === 'metrics').length, 1);
});

test('metrics: the same key from another requester, or for another pair, period or run, is never a replay of a stored entry', async t => {
  const h = await harness(t);
  await storedPair(h);
  await h.store.insert({ client: 'reverse', company: 'reverse', kind: 'pair', pair_id: 'pbbbbbbbbbbbbbbbb' });
  // Entries another requester stored with the same agent key: raw (as the old code stored it) and under its own operation key.
  const foreign = { client: 'reverse', company: 'reverse', kind: 'metrics', pair_id: 'pbbbbbbbbbbbbbbbb', platform: 'posthog', period_from: day(-30),
    period_to: day(-20), results: { landing_views: 1, cta_clicks: 0, leads_saved: 0, query: 'q' }, report_ref: 'https://eu.posthog.com/project/4242/sql', recorded_by: 'agent:t-pilot:other' };
  await h.store.insert({ ...foreign, idempotency_key: 'metrics-key-0001' });
  await h.store.insert({ ...foreign, idempotency_key: metricsOperationKey({ tenant: 't-pilot', requester: 'agent:t-pilot:other', client: 'reverse', company: 'reverse', idempotency_key: 'metrics-key-0001' }) });
  const first = await approve(h, 'bundle.metrics.record', metricsArgs());
  const result = await h.http('/internal/v1/execute/bundle.metrics.execute', first.execution, await service(h));
  assert.equal(result.body.effect_ref, `${PAIR}:${day(-7)}..${day(-1)}`, result.text);
  assert.equal(h.calls.filter(c => c[0] === 'posthog.query').length, 2, 'a fresh read, not a replay of the foreign entry');
  const mine = h.store.rows.filter(r => r.kind === 'metrics' && r.recorded_by === 'agent:t-pilot:test');
  assert.deepEqual(mine.map(r => [r.pair_id, r.period_from]), [[PAIR, day(-7)]]);
  // The same requester and key for a different operation is a conflict before any read or dispatch.
  const changed = await h.effectExecution('bundle.metrics.record', normalizeMetrics(metricsArgs({ from: day(-5) })), 'metrics-key-0001',
    { jti: '88888888-8888-4888-8888-888888888888' });
  const dispatches = h.calls.filter(c => c[0] === 'intent.dispatch').length;
  const refused = await h.http('/internal/v1/execute/bundle.metrics.execute', changed, await service(h));
  assert.equal(refused.status, 409, refused.text);
  assert.equal(h.calls.filter(c => c[0] === 'posthog.query').length, 2);
  assert.equal(h.calls.filter(c => c[0] === 'intent.dispatch').length, dispatches);
});

test('metrics: agent keys of any allowed length are stored in the table format; an overlong requester is refused before any read or dispatch', async t => {
  const h = await harness(t);
  await storedPair(h);
  const long = metricsArgs({ idempotency_key: 'k'.repeat(121) + ' é/' + 'x'.repeat(100) });
  const { execution } = await approve(h, 'bundle.metrics.record', long);
  const result = await h.http('/internal/v1/execute/bundle.metrics.execute', execution, await service(h));
  assert.equal(result.body.status, 'succeeded', result.text);
  assert.match(h.store.rows.find(r => r.kind === 'metrics').idempotency_key, /^metrics:[a-f0-9]{64}$/);
  const g = await harness(t);
  await storedPair(g);
  const approved = await approve(g, 'bundle.metrics.record', metricsArgs());
  const overlong = await g.effectExecution('bundle.metrics.record', approved.execution.args, 'metrics-key-0001',
    { jti: '99999999-9999-4999-8999-999999999999', req: 'agent:t-pilot:' + 'x'.repeat(120) });
  const refused = await g.http('/internal/v1/execute/bundle.metrics.execute', overlong, await service(g));
  assert.equal(refused.status, 422, refused.text);
  assert.ok(!g.calls.some(c => ['posthog.query', 'intent.dispatch', 'store.insert'].includes(c[0])));
});

test('journal keys of hypothesis and run tools must fit the table before an intent', async t => {
  const h = await harness(t);
  await recorded(h);
  for (const [tool, args] of [
    ['bundle.hypothesis.create', hypothesisArgs({ hypothesis: 'other', idempotency_key: 'k'.repeat(121) })],
    ['bundle.hypothesis.update_status', { client_ref: 'reverse', hypothesis: 'reverse_budget', status: 'running', idempotency_key: 'key with spaces' }],
    ['bundle.run.add', { client_ref: 'reverse', pair_id: PAIR, idempotency_key: 'k'.repeat(121) }],
  ]) {
    const refused = structured(await h.call(tool, args));
    assert.equal(refused.code, 'invalid_input', tool);
  }
  assert.ok(!h.calls.includes('intent.create'));
});

test('hypotheses: the same agent key from other requesters never collides; a replay counts only for the same operation', async t => {
  const h = await harness(t);
  const keyFor = (make, requester) => make({ tenant: 't-pilot', requester, client: 'reverse', company: 'reverse', idempotency_key: 'request-00001' });
  // The review scenario: other requesters already used request-00001, raw (as before) and under their own operation keys.
  const other = { client: 'reverse', company: 'reverse', kind: 'hypothesis', statement: 's', target_metric: 'm', expected_change: 'e', recorded_by: 'agent:t-pilot:other' };
  await h.store.insert({ ...other, hypothesis: 'other_one', status: 'draft', idempotency_key: 'request-00001' });
  await h.store.insert({ ...other, hypothesis: 'other_two', status: 'draft', idempotency_key: keyFor(hypothesisOperationKey, 'agent:t-pilot:other') });
  await h.store.insert({ ...other, hypothesis: 'other_two', status: 'running', idempotency_key: keyFor(statusOperationKey, 'agent:t-pilot:other') });
  const service_ = await service(h);
  const create = await approve(h, 'bundle.hypothesis.create', hypothesisArgs({ idempotency_key: 'request-00001' }));
  const created = await h.http('/internal/v1/execute/bundle.hypothesis.execute', create.execution, service_);
  assert.deepEqual([created.body.status, created.body.effect_ref], ['succeeded', 'reverse_budget'], created.text);
  const moved = await approve(h, 'bundle.hypothesis.update_status', { client_ref: 'reverse', hypothesis: 'reverse_budget', status: 'running', idempotency_key: 'request-00001' },
    { jti: '12121212-1212-4212-8212-121212121212' });
  const running = await h.http('/internal/v1/execute/bundle.hypothesis_status.execute', moved.execution, await service(h));
  assert.deepEqual([running.body.status, running.body.effect_ref], ['succeeded', 'reverse_budget:running'], running.text);
  const mine = h.store.rows.filter(r => r.recorded_by === 'agent:t-pilot:test');
  assert.deepEqual(mine.map(r => [r.status, r.idempotency_key]),
    [['draft', keyFor(hypothesisOperationKey, 'agent:t-pilot:test')], ['running', keyFor(statusOperationKey, 'agent:t-pilot:test')]]);
  assert.equal(new Set(h.store.rows.map(r => r.idempotency_key)).size, h.store.rows.length, 'every stored key is distinct');

  // The same requester repeating the same operation: the stored row, no new insert, even though the status moved on.
  const inserts = () => h.calls.filter(c => c[0] === 'store.insert').length;
  const before = inserts();
  const again = await h.effectExecution('bundle.hypothesis.create', normalizePair(hypothesisArgs({ idempotency_key: 'request-00001' })), 'request-00001',
    { jti: '13131313-1313-4313-8313-131313131313' });
  assert.equal((await h.http('/internal/v1/execute/bundle.hypothesis.execute', again, await service(h))).body.effect_ref, 'reverse_budget');
  const againStatus = await h.effectExecution('bundle.hypothesis.update_status', { client_ref: 'reverse', hypothesis: 'reverse_budget', status: 'running' }, 'request-00001',
    { jti: '14141414-1414-4414-8414-141414141414' });
  assert.equal((await h.http('/internal/v1/execute/bundle.hypothesis_status.execute', againStatus, await service(h))).body.effect_ref, 'reverse_budget:running');
  assert.equal(inserts(), before);

  // The same requester and key for another operation: conflict before dispatch.
  const dispatches = () => h.calls.filter(c => c[0] === 'intent.dispatch').length;
  const sent = dispatches();
  const changed = await h.effectExecution('bundle.hypothesis.create', normalizePair(hypothesisArgs({ hypothesis: 'reverse_goals', idempotency_key: 'request-00001' })), 'request-00001',
    { jti: '15151515-1515-4515-8515-151515151515' });
  assert.equal((await h.http('/internal/v1/execute/bundle.hypothesis.execute', changed, await service(h))).status, 409);
  const changedStatus = await h.effectExecution('bundle.hypothesis.update_status', { client_ref: 'reverse', hypothesis: 'reverse_budget', status: 'rejected' }, 'request-00001',
    { jti: '16161616-1616-4616-8616-161616161616' });
  assert.equal((await h.http('/internal/v1/execute/bundle.hypothesis_status.execute', changedStatus, await service(h))).status, 409);
  assert.equal(dispatches(), sent);
  assert.equal(inserts(), before);
});

test('a derived key already held by a row of another kind is a conflict before dispatch, for every journal write', async t => {
  const keyFor = make => make({ tenant: 't-pilot', requester: 'agent:t-pilot:test', client: 'reverse', company: 'reverse', idempotency_key: 'request-00002' });
  // A run row that holds exactly the key the engine derives for the operation (possible only before reserved prefixes).
  const runWith = (h, idempotency_key) => h.store.insert({ client: 'reverse', company: 'reverse', kind: 'run', pair_id: PAIR, run_id: `${PAIR}-r${idempotency_key.length}`,
    platform: 'meta', recorded_by: 'agent:t-pilot:pilot', idempotency_key });
  const cases = [
    ['bundle.hypothesis.create', 'bundle.hypothesis.execute', hypothesisOperationKey, h => normalizePair(hypothesisArgs({ idempotency_key: 'request-00002' })), () => {}],
    ['bundle.hypothesis.update_status', 'bundle.hypothesis_status.execute', statusOperationKey, () => ({ client_ref: 'reverse', hypothesis: 'reverse_budget', status: 'running' }), recorded],
    ['bundle.metrics.record', 'bundle.metrics.execute', metricsOperationKey, () => normalizeMetrics(metricsArgs()), () => {}],
  ];
  for (const [tool, path, make, args, setup] of cases) {
    const h = await harness(t);
    await storedPair(h);
    await setup(h);
    await runWith(h, keyFor(make));
    const execution = await h.effectExecution(tool, args(h), 'request-00002');
    const refused = await h.http(`/internal/v1/execute/${path}`, execution, await service(h));
    assert.equal(refused.status, 409, `${tool}: ${refused.text}`);
    assert.ok(!h.calls.some(c => ['intent.dispatch', 'store.insert', 'posthog.query'].includes(c[0])), tool);
  }
});

test('raw run keys may not take the engine prefixes: refused before an intent and in the shared run path', async t => {
  const h = await harness(t);
  await storedPair(h);
  for (const key of ['hypothesis:' + 'a'.repeat(64), 'hypothesis_status:' + 'a'.repeat(64), 'metrics:' + 'a'.repeat(64)]) {
    const refused = structured(await h.call('bundle.run.add', { client_ref: 'reverse', pair_id: PAIR, idempotency_key: key }));
    assert.equal(refused.code, 'invalid_input', key);
    await assert.rejects(addRun(h.store, { client: 'reverse', company: 'reverse', pair_id: PAIR, idempotency_key: key, recorded_by: 'cli' }), /hypothesis:/, key);
  }
  assert.ok(!h.calls.includes('intent.create'));
  const allowed = structured(await h.call('bundle.run.add', { client_ref: 'reverse', pair_id: PAIR, idempotency_key: 'metricsish:0001' }));
  assert.ok(!allowed.code, JSON.stringify(allowed));
});

// A live engine page: the tracker records utm_campaign values from data-utm-known and data-utm-campaigns only.
const LIVE_PAGE = 'h/l-kej-r-ind/original-full/index.html';
const livePage = (campaigns = 'l-kej original-site', preferred = 'l-kej') => ({ [LIVE_PAGE]: Buffer.from(
  `<!doctype html><html><body data-catalogue-tracking="true" data-campaign="${preferred}" data-utm-known="meta paid" data-utm-campaigns="${campaigns}"><main></main></body></html>`) });
const liveArgs = extra => pairArgs({ hypothesis: 'budget-test', landing: { url: 'https://example.test/h/l-kej-r-ind/original-full/', version: 'original-full@1' }, ...extra });

test('pair link: a campaign the target page does not accept becomes its data-campaign at propose; the stored link and conflict check are unchanged', async t => {
  const h = await harness(t);
  h.fixtures.liveFiles = livePage();
  await recorded(h, 'budget-test');
  const { proposed, execution } = await approve(h, 'bundle.pair.create', liveArgs());
  assert.deepEqual(Object.fromEntries(new URL(proposed.link).searchParams), { utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'l-kej', utm_content: proposed.pair_id });
  assert.equal(new URL(proposed.link).pathname, '/h/l-kej-r-ind/original-full/');
  assert.equal(h.created().preview.fields.find(f => f.label === 'Ad link').value, proposed.link);
  assert.equal((await h.http('/internal/v1/execute/bundle.pair.execute', execution, await service(h))).body.status, 'succeeded');
  const stored = h.store.rows.find(r => r.kind === 'pair');
  assert.equal(new URL(stored.link).searchParams.get('utm_campaign'), 'budget-test', 'the ledger row keeps the planned link');
  assert.equal(stored.hypothesis, 'budget-test');
  const again = structured(await h.call('bundle.pair.create', liveArgs({ idempotency_key: 'pair-key-0009' })));
  assert.equal(again.link, proposed.link, 'the same pair is not a conflict and gets the same issued link');
  const listed = structured(await h.call('bundle.pairs.list', { client_ref: 'reverse' }));
  assert.equal(listed.pairs[0].link, proposed.link);
  assert.equal(listed.pairs[0].hypothesis, 'budget-test');
});

test('pair link: an accepted campaign is kept; an unknown page or unreadable publisher state keeps the hypothesis', async t => {
  const h = await harness(t);
  await recorded(h, 'budget-test');
  h.fixtures.liveFiles = livePage('l-kej budget-test');
  assert.equal(new URL(structured(await h.call('bundle.pair.create', liveArgs())).link).searchParams.get('utm_campaign'), 'budget-test');
  h.fixtures.liveFiles = {};
  assert.equal(new URL(structured(await h.call('bundle.pair.create', liveArgs())).link).searchParams.get('utm_campaign'), 'budget-test');
  h.fixtures.liveFiles = undefined;
  assert.equal(new URL(structured(await h.call('bundle.pair.create', liveArgs())).link).searchParams.get('utm_campaign'), 'budget-test');
});

test('list: stored links on technical hosts come back on the client origin with an accepted campaign, rows untouched', async t => {
  const h = await harness(t, { grant: ['read'] });
  h.fixtures.liveFiles = livePage();
  const hub = 'https://reverse-landings-hub-x.vercel.app/h/l-kej-r-ind/original-full/?utm_source=meta&utm_medium=paid&utm_campaign=budget-test&utm_content=paaaaaaaaaaaaaaaa';
  const studio = 'https://reverse-landing-versions-x.vercel.app/v/budget/?utm_source=meta&utm_medium=paid&utm_campaign=budget-test&utm_content=pbbbbbbbbbbbbbbbb';
  await h.store.insert({ client: 'reverse', company: 'reverse', kind: 'pair', pair_id: 'paaaaaaaaaaaaaaaa', hypothesis: 'budget-test', link: hub });
  await h.store.insert({ client: 'reverse', company: 'reverse', kind: 'pair', pair_id: 'pbbbbbbbbbbbbbbbb', hypothesis: 'budget-test', link: studio });
  await h.store.insert({ client: 'reverse', company: 'reverse', kind: 'pair', pair_id: 'pcccccccccccccccc', hypothesis: 'budget-test', link: 'not a url' });
  const { pairs } = structured(await h.call('bundle.pairs.list', { client_ref: 'reverse' }));
  const link = id => pairs.find(p => p.pair_id === id).link;
  assert.equal(link('paaaaaaaaaaaaaaaa'), 'https://example.test/h/l-kej-r-ind/original-full/?utm_source=meta&utm_medium=paid&utm_campaign=l-kej&utm_content=paaaaaaaaaaaaaaaa');
  assert.equal(link('pbbbbbbbbbbbbbbbb'), 'https://example.test/v/budget/?utm_source=meta&utm_medium=paid&utm_campaign=budget-test&utm_content=pbbbbbbbbbbbbbbbb');
  assert.equal(link('pcccccccccccccccc'), 'not a url');
  assert.deepEqual(h.store.rows.map(r => r.link), [hub, studio, 'not a url']);
  h.fixtures.liveFiles = undefined;
  assert.equal(structured(await h.call('bundle.pairs.list', { client_ref: 'reverse' })).pairs.find(p => p.pair_id === 'paaaaaaaaaaaaaaaa').link,
    'https://example.test/h/l-kej-r-ind/original-full/?utm_source=meta&utm_medium=paid&utm_campaign=budget-test&utm_content=paaaaaaaaaaaaaaaa');
});
