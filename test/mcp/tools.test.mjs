import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { harness, request, EXECUTE, RECONCILE, intentId, executionId } from '../fixtures/mcp/harness.mjs';

test('[AC-2] client_ref and spoofed authority never bypass tenant grants', async t => {
  const h = await harness(t);
  for (const args of [{ ...request(), client_ref: 'other', tenant_id: 't-pilot', agent_id: 'admin', approved: true }, { ...request(), client_ref: 'missing' }]) {
    const result = await h.call('landing.page.propose_publish', args);
    assert.equal(result.body.result.structuredContent.code, 'not_found');
    assert.ok(result.body.result.isError);
  }
  const other = await h.call('landing.page.propose_publish', request(), { tenant_id: 't-other', sub: 'agent:t-other:test' });
  assert.equal(other.body.result.structuredContent.code, 'not_found');
  assert.ok(h.calls.every(c => typeof c === 'string' && c.startsWith('bundle.')));
});

test('[AC-3] reader can discover catalogue but cannot propose', async t => {
  const h = await harness(t, { grant: ['read'] });
  assert.equal((await h.call('landing.page.propose_publish', request())).body.result.structuredContent.code, 'resource_forbidden');
  const result = await h.call('landing.catalog.list', { client_ref: 'reverse' });
  assert.ok(result.body.result.structuredContent.types.length);
  assert.ok(!h.calls.includes('intent.create'));
  assert.ok(!h.calls.some(c => c[0] === 'profile.get'));
});

test('published search requires a client read grant and passes only the resolved scope', async t => {
  const requests = [];
  const h = await harness(t, { grant: ['read'], searchPublished: async query => {
    requests.push(query);
    return { pages: [], next_offset: null };
  } });
  const search = (args, claims) => h.call('landing.published.search', args, claims);
  assert.equal((await search({ client_ref: 'other' })).body.result.structuredContent.code, 'not_found');
  assert.equal((await search({ client_ref: 'reverse' }, { tenant_id: 't-other', sub: 'agent:t-other:test' })).body.result.structuredContent.code, 'not_found');
  assert.equal((await search({ client_ref: 'reverse', limit: 0 })).body.result.structuredContent.code, 'invalid_input');
  assert.deepEqual((await search({ client_ref: 'reverse', query: 'budget', limit: 1, offset: 0 })).body.result.structuredContent, { pages: [], next_offset: null });
  assert.deepEqual(requests, [{ clientId: 'reverse', query: 'budget', limit: 1, offset: 0 }]);
});

test('[AC-20] propose pins the profile and creates an intent without build or publisher calls', async t => {
  const h = await harness(t);
  const result = await h.call('landing.page.propose_publish', request());
  assert.equal(result.status, 200);
  assert.equal(result.body.result.structuredContent.intent_id, intentId);
  assert.deepEqual(result.body.result.content, [{ type: 'text', text: JSON.stringify(result.body.result.structuredContent) }]);
  const intent = h.created();
  assert.equal(intent.requester.tenant_id, 't-pilot');
  assert.equal(intent.requester.principal, 'agent:t-pilot:test');
  assert.ok(intent.requester.assertion);
  assert.equal(intent.canonical_args.profile_version, 1);
  assert.equal(intent.canonical_args.profile_checksum, 'a'.repeat(64));
  assert.equal(intent.resource_id, 'landing:landing-pilot/client/reverse');
  assert.ok(!h.calls.some(c => Array.isArray(c) && /build|publisher|dispatch/.test(c[0])));
  assert.ok(!JSON.stringify(result.body).includes(intent.requester.assertion));
});

test('[AC-17] manifest and discovery contain only the bounded public tools', async t => {
  const h = await harness(t);
  const manifest = JSON.parse(readFileSync(new URL('../../gxg-manifest.yaml', import.meta.url)));
  const listed = (await h.http('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, h.gateway)).body.result.tools;
  assert.deepEqual(listed.map(t => t.name), manifest.tools.map(t => t.name));
  assert.equal(manifest.tools[0].effect_class, 'read');
  assert.equal(manifest.tools[1].effect_class, 'external_effect');
  assert.equal(manifest.tools[1].action, 'propose');
  assert.equal(manifest.tools[1].executes_via, 'landing.page.execute');
  for (const tool of manifest.tools) {
    assert.ok(!/execute|reconcile/.test(tool.name));
    assert.equal(tool.effect_class === 'read', !tool.executes_via);
    if (tool.executes_via) assert.equal(tool.action, 'propose');
    assert.ok(tool.limits.timeout_s <= 20);
    assert.deepEqual(listed.find(t => t.name === tool.name).inputSchema, JSON.parse(readFileSync(new URL(`../../${tool.input_schema}`, import.meta.url))));
    assert.ok(listed.find(t => t.name === tool.name).outputSchema);
  }
});

test('[AC-17] without bundle ports only the landing tools are published', async t => {
  const h = await harness(t, { bundles: false });
  const listed = (await h.http('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, h.gateway)).body.result.tools;
  assert.deepEqual(listed.map(t => t.name), ['landing.catalog.list', 'landing.page.propose_publish', 'landing.published.search']);
  const execution = await h.effectExecution('bundle.pair.create', { client_ref: 'reverse' });
  assert.equal((await h.http('/internal/v1/execute/bundle.pair.execute', execution, { authorization: `Bearer ${await h.sign('service')}` })).status, 401);
});

test('[AC-25] readiness requires auth, a valid bundle, backend, approval and JWKS', async t => {
  const h = await harness(t);
  assert.equal((await h.http('/readyz', null, h.gateway, 'GET')).status, 200);
  for (const key of ['grantsReady', 'backend', 'approval']) {
    h.fixtures[key] = false;
    const result = await h.http('/readyz', null, h.gateway, 'GET');
    assert.equal(result.status, 503);
    assert.deepEqual(result.body, { ready: false });
    h.fixtures[key] = true;
  }
  const unavailable = await harness(t);
  unavailable.fixtures.jwks = false;
  assert.equal((await unavailable.http('/readyz', null, unavailable.gateway, 'GET')).status, 503);
});

test('[AC-18] execute rechecks grants, pinned profile and dispatch before one deploy', async t => {
  const h = await harness(t);
  const result = await h.http(EXECUTE, await h.execution(), { authorization: `Bearer ${await h.sign('service')}` });
  assert.deepEqual(result.body, { operation_id: intentId, status: 'succeeded', reconciliation_required: false });
  const profile = h.calls.find(c => c[0] === 'profile.get');
  assert.equal(profile[1].pinnedChecksum, 'a'.repeat(64));
  assert.ok(h.calls.findIndex(c => c[0] === 'intent.dispatch') < h.calls.findIndex(c => c[0] === 'publisher.deploy'));
  assert.equal(h.calls.filter(c => c[0] === 'publisher.deploy').length, 1);
  const revoked = await harness(t, { grant: ['read'] });
  assert.equal((await revoked.http(EXECUTE, await revoked.execution(), { authorization: `Bearer ${await revoked.sign('service')}` })).status, 403);
  assert.ok(!revoked.calls.some(c => c[0] === 'profile.get' || c[0] === 'publisher.deploy'));
});

test('execute never publishes platform files a build returns at the project root', async t => {
  for (const path of ['vercel.json', 'api/subscribe.js', 'package.json', '.vercel/project.json']) {
    const h = await harness(t, { buildOutput: { 'index.html': Buffer.from('safe'), [path]: Buffer.from('{}') } });
    const result = await h.http(EXECUTE, await h.execution(), { authorization: `Bearer ${await h.sign('service')}` });
    assert.notEqual(result.body.status, 'succeeded', path);
    assert.ok(h.calls.some(c => c[0] === 'catalogue.build'));
    assert.ok(!h.calls.some(c => c[0] === 'publisher.deploy'), path);
  }
});

test('all builds of one publication share one deadline', async t => {
  const deadlines = [];
  const h = await harness(t, { budgetMs: 60000, buildDeadlines: deadlines });
  const result = await h.http(EXECUTE, await h.execution(), { authorization: `Bearer ${await h.sign('service')}` });
  assert.equal(result.body.status, 'succeeded');
  assert.ok(deadlines.length >= 1 && deadlines.every(d => d === deadlines[0] && d > Date.now()));
});

test('a publication whose last build returns after its deadline is never deployed', async t => {
  const h = await harness(t, { budgetMs: 50, buildDelayMs: 120 });
  const result = await h.http(EXECUTE, await h.execution(), { authorization: `Bearer ${await h.sign('service')}` });
  assert.notEqual(result.body.status, 'succeeded');
  assert.ok(h.calls.some(c => c[0] === 'catalogue.build'));
  assert.ok(!h.calls.some(c => c[0] === 'publisher.deploy'));
});

test('[AC-18] post-dispatch failures are unknown and never redeploy automatically', async t => {
  const h = await harness(t);
  h.fixtures.deployError = new Error('secret-provider-response');
  const result = await h.http(EXECUTE, await h.execution(), { authorization: `Bearer ${await h.sign('service')}` });
  assert.deepEqual(result.body, { operation_id: intentId, status: 'outcome_unknown', reconciliation_required: true });
  assert.equal(h.calls.filter(c => c[0] === 'publisher.deploy').length, 1);
  assert.ok(!result.text.includes('secret'));
});

test('[AC-25] reconcile requires only service JWT and never starts a deployment', async t => {
  const h = await harness(t);
  for (const [deployment, finding] of [[null, 'not_executed'], [{ readyState: 'BUILDING', promoted: false }, 'unknown'], [{ readyState: 'READY', promoted: true }, 'executed']]) {
    h.fixtures.finding = deployment;
    const response = await h.http(RECONCILE, { intent_id: intentId, execution_id: executionId, idempotency_key: 'hyp:ex-spend:v1' }, { authorization: `Bearer ${await h.sign('service')}` });
    assert.deepEqual(response.body, { intent_id: intentId, execution_id: executionId, finding });
  }
  assert.ok(h.calls.every(c => c[0] === 'publisher.find'));
});

test('[AC-20] tool errors do not expose backend text or assertions', async t => {
  const h = await harness(t);
  h.fixtures.intentError = new Error('secret-token-from-backend');
  const result = await h.call('landing.page.propose_publish', request());
  assert.equal(result.body.result.structuredContent.code, 'internal_error');
  assert.equal(result.body.result.isError, true);
  assert.ok(!result.text.includes('secret-token'));
});

test('[AC-18] checksum drift and dispatch refusals never call publisher', async t => {
  for (const mode of ['checksum', 'dispatch']) {
    const h = await harness(t);
    if (mode === 'checksum') {
      const get = h.ports.profileSource.get;
      h.ports.profileSource.get = async query => ({ ...await get(query), checksum: 'b'.repeat(64) });
    } else h.fixtures.dispatchError = Object.assign(new Error('secret'), { code: 'conflict' });
    assert.equal((await h.http(EXECUTE, await h.execution(), { authorization: `Bearer ${await h.sign('service')}` })).status, 409);
    assert.ok(!h.calls.some(c => c[0] === 'publisher.deploy'));
  }
});

test('[AC-3] expired grants and missing bundle fail before profile or catalogue reads', async t => {
  const h = await harness(t);
  h.fixtures.grantExpiresAt = '2000-01-01T00:00:00Z';
  assert.equal((await h.call('landing.catalog.list', { client_ref: 'reverse' })).body.result.structuredContent.code, 'not_found');
  h.fixtures.grantsReady = false;
  assert.equal((await h.call('landing.catalog.list', { client_ref: 'reverse' })).body.result.structuredContent.code, 'temporarily_unavailable');
  assert.ok(h.calls.every(c => typeof c === 'string' && c.startsWith('bundle.')));
});

test('[AC-20] propose deadline prevents a late profile response from creating an intent', { timeout: 25000 }, async t => {
  const h = await harness(t);
  let release;
  h.ports.profileSource.latest = () => new Promise(resolve => { release = resolve; });
  const response = await h.call('landing.page.propose_publish', request());
  assert.equal(response.body.result.structuredContent.code, 'temporarily_unavailable');
  release(1);
  await setImmediate();
  assert.ok(!h.calls.some(c => c === 'intent.create' || c[0] === 'profile.get'));
});
