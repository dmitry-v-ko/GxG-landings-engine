import test from 'node:test';
import assert from 'node:assert/strict';
import { harness, request, EXECUTE, RECONCILE, rawHash, intentId, executionId } from '../fixtures/mcp/harness.mjs';
import { identityArgsHash, MemoryReplayStore } from '../../src/adapters/hub/credentials.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SignJWT, generateKeyPair } from 'jose';

const rpc = (method, params) => ({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) });
const tool = 'landing.page.propose_publish';

test('[AC-1] [AC-25] every route rejects missing and invalid credentials before any port', async t => {
  const h = await harness(t);
  const expired = { iat: Math.floor(Date.now() / 1000) - 120, exp: Math.floor(Date.now() / 1000) - 60 };
  const requests = [
    ['/mcp', rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } })],
    ['/mcp', rpc('tools/list')], ['/mcp', rpc('tools/call', { name: tool, arguments: request() })],
    [EXECUTE, await h.execution()], [RECONCILE, { intent_id: intentId, execution_id: executionId, idempotency_key: 'hyp:ex-spend:v1' }],
    ['/unknown', {}], ['/readyz', null, 'GET'], ['/healthz', {}, 'POST'],
  ];
  for (const [path, body, method] of requests) {
    for (const mode of ['none', 'wrong-bearer', 'wrong-key', 'expired', 'wrong-audience']) {
      const token = mode === 'wrong-bearer' ? 'wrong' : await h.sign('service', mode === 'expired' ? expired : mode === 'wrong-audience' ? { aud: 'other' } : {}, mode === 'wrong-key' ? h.wrong.privateKey : undefined);
      const result = await h.http(path, body, mode === 'none' ? {} : { authorization: `Bearer ${token}` }, method);
      assert.equal(result.status, 401, `${path} ${mode}`);
      assert.equal(result.body.code, 'unauthenticated');
      assert.deepEqual(h.calls, []);
    }
  }
  assert.equal((await h.http('/healthz', null, {}, 'GET')).status, 200);
  assert.deepEqual(h.calls, []);
});

test('[AC-25] gateway-only discovery works but cannot call tools or unlisted methods', async t => {
  const h = await harness(t);
  for (const body of [rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } }), rpc('ping'), rpc('tools/list')]) {
    const result = await h.http('/mcp', body, h.gateway);
    assert.equal(result.status, 200);
    assert.ok(result.body.result);
  }
  assert.equal((await h.http('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, h.gateway)).status, 202);
  for (const body of [rpc('tools/call', { name: tool, arguments: request() }), rpc('resources/read'), rpc('prompts/get'), rpc('landing.page.execute'), [rpc('tools/list')]]) {
    assert.equal((await h.http('/mcp', body, h.gateway)).status, 401);
  }
  assert.deepEqual(h.calls, []);
});

test('[AC-25] rejects identity signature, time, audience, binding, principal, type and key attacks', async t => {
  const h = await harness(t);
  const args = request();
  const body = rpc('tools/call', { name: tool, arguments: args });
  const now = Math.floor(Date.now() / 1000);
  // Lifetime cases pin iat: sign() would otherwise take a later second and turn exp: now + 61 into a valid 60 s token.
  for (const [changes, key, header] of [
    [{}, h.wrong.privateKey], [{ aud: 'other' }], [{ iss: 'other' }], [{ iat: now - 120, exp: now - 60 }],
    [{ iat: now + 30, exp: now + 60 }], [{ iat: now, exp: now + 61 }], [{ tool: 'landing.catalog.list' }], [{ ahs: '0'.repeat(64) }],
    [{ tenant_id: 'other' }], [{ sub: 'agent:t-pilot:' }], [{ jti: '' }], [{ exp: undefined }],
    [{}, undefined, { kid: 'unknown' }], [{}, undefined, { typ: 'gxg-svc+jwt' }],
    [{}, undefined, { jku: 'https://attacker.test/jwks' }], [{}, undefined, { jwk: h.jwk }],
  ]) {
    const token = await h.sign('identity', { tool, ahs: rawHash(args), ...changes }, key, header);
    assert.equal((await h.http('/mcp', body, { ...h.gateway, 'x-gxg-identity': token })).status, 401);
    assert.deepEqual(h.calls, []);
  }
  const token = await h.sign('identity', { tool, ahs: rawHash(args) });
  const [head, payload, signature] = token.split('.');
  const changed = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), tool: 'different' })).toString('base64url');
  assert.equal((await h.http('/mcp', body, { ...h.gateway, 'x-gxg-identity': `${head}.${changed}.${signature}` })).status, 401);
  assert.deepEqual(h.calls, []);
  assert.ok(h.jwksCalls.every(c => c.url.startsWith('https://hub.test/') && c.redirect === 'manual'));
});

test('[AC-25] identity is checked on every request and replay does not enter a handler', async t => {
  const h = await harness(t);
  const args = { client_ref: 'reverse' };
  const token = await h.sign('identity', { tool: 'landing.catalog.list', ahs: rawHash(args) });
  const body = rpc('tools/call', { name: 'landing.catalog.list', arguments: args });
  const headers = { ...h.gateway, 'x-gxg-identity': token };
  assert.equal((await h.http('/mcp', body, headers)).status, 200);
  h.calls.length = 0;
  assert.equal((await h.http('/mcp', body, headers)).status, 401);
  assert.equal((await h.http('/mcp', body, h.gateway)).status, 401);
  assert.deepEqual(h.calls, []);
  assert.equal(h.jwksCalls.length, 1, 'JWKS cached across requests');
});

test('[AC-18] execution rejects expired, audience, replay and hash mismatch before any port', async t => {
  const h = await harness(t);
  const now = Math.floor(Date.now() / 1000);
  for (const changes of [{ iat: now - 120, exp: now - 60 }, { aud: 'other' }, { ahs: '0'.repeat(64) }, { sub: 'other' }, { jti: 'other' }]) {
    const result = await h.http(EXECUTE, await h.execution(changes), { authorization: `Bearer ${await h.sign('service')}` });
    assert.ok([401, 422].includes(result.status));
    assert.deepEqual(h.calls, []);
  }
  const body = await h.execution();
  assert.equal((await h.http(EXECUTE, body, { authorization: `Bearer ${await h.sign('service')}` })).status, 200);
  assert.ok(h.calls.some(c => c[0] === 'publisher.deploy'));
  h.calls.length = 0;
  assert.equal((await h.http(EXECUTE, body, { authorization: `Bearer ${await h.sign('service')}` })).status, 401);
  assert.deepEqual(h.calls, []);
});

test('[AC-25] EdDSA allowlist rejects HS256 and ES256 identities before ports', async t => {
  const h = await harness(t);
  const ec = await generateKeyPair('ES256');
  const now = Math.floor(Date.now() / 1000);
  for (const [alg, key] of [['HS256', new TextEncoder().encode('not-an-eddsa-key')], ['ES256', ec.privateKey]]) {
    const token = await new SignJWT({ iss: 'gxg-identity-adapter', aud: 'landing', sub: 'agent:t-pilot:test', tenant_id: 't-pilot', iat: now, exp: now + 60, jti: alg, tool, ahs: rawHash(request()) })
      .setProtectedHeader({ alg, kid: h.jwk.kid, typ: 'gxg-identity+jwt' }).sign(key);
    assert.equal((await h.http('/mcp', rpc('tools/call', { name: tool, arguments: request() }), { ...h.gateway, 'x-gxg-identity': token })).status, 401);
    assert.deepEqual(h.calls, []);
  }
});

test('[AC-25] SEC-03 hash preserves decomposed text, integer keys and Unicode ordering', () => {
  // Python json.dumps(sort_keys=True, separators=(',', ':'), ensure_ascii=False).
  const value = { '2': 'e\u0301', '10': 'é', '\u{10000}': 1, '\ue000': 2 };
  assert.equal(identityArgsHash(value), 'ff10698d717fc3de880da720b03e20aa8f89f3c8a246fe91842fe1b83fe9b50d');
});

test('[AC-25] replay consumption is atomic across concurrent requests and shared servers', async t => {
  const replayStore = new MemoryReplayStore();
  const h = await harness(t, { replayStore });
  const args = { client_ref: 'reverse' };
  const claims = { tool: 'landing.catalog.list', ahs: rawHash(args), jti: 'shared-replay-test' };
  const assertion = await h.sign('identity', claims);
  const send = () => h.http('/mcp', rpc('tools/call', { name: 'landing.catalog.list', arguments: args }), { ...h.gateway, 'x-gxg-identity': assertion });
  assert.deepEqual((await Promise.all([send(), send()])).map(r => r.status).sort(), [200, 401]);
  assert.equal(h.calls.filter(c => c === 'catalogue.list').length, 1);
  const second = await harness(t, { replayStore });
  const token = await second.sign('identity', claims);
  assert.equal((await second.http('/mcp', rpc('tools/call', { name: 'landing.catalog.list', arguments: args }), { ...second.gateway, 'x-gxg-identity': token })).status, 401);
  assert.deepEqual(second.calls, []);
});

test('[AC-25] internal requests require Executor registry kind, tenant and service thumbprint', async t => {
  for (const mode of ['kind', 'tenant', 'thumbprint', 'issuer']) {
    const h = await harness(t);
    if (mode === 'kind') h.fixtures.serviceKind = 'connector';
    if (mode === 'tenant') h.fixtures.serviceTenants = ['other'];
    const token = await h.sign('service', mode === 'issuer' ? { iss: 'gxg-executor' } : {}, undefined, mode === 'thumbprint' ? { kid: 'unknown' } : {});
    const response = await h.http(EXECUTE, await h.execution(), { authorization: `Bearer ${token}` });
    assert.equal(response.status, 401);
    assert.deepEqual(h.calls, []);
  }
});

test('[AC-25] hidden internal tools and malformed authenticated bodies do not enter ports', async t => {
  const h = await harness(t);
  for (const name of ['landing.page.execute', 'landing.page.reconcile']) {
    assert.equal((await h.call(name, { client_ref: 'reverse' })).body.result.structuredContent.code, 'not_found');
    assert.deepEqual(h.calls, []);
  }
  for (const path of ['/mcp?x=1', '/internal/v1/execute/unknown', '/readyz/', '/healthz?probe=1']) {
    assert.equal((await h.http(path, {}, h.gateway)).status, 401);
  }
  const response = await fetch(h.base + '/mcp', { method: 'POST', headers: { ...h.gateway, 'content-type': 'application/json' }, body: '{"method":"tools/list","method":"tools/call"}' });
  assert.equal(response.status, 401);
  assert.deepEqual(h.calls, []);
});

test('[AC-25] replay store outage fails closed without port calls', async t => {
  const h = await harness(t, { replayStore: { consume: async () => { throw new Error('secret-store'); } } });
  const response = await h.call('landing.catalog.list', { client_ref: 'reverse' });
  assert.equal(response.status, 401);
  assert.deepEqual(h.calls, []);
  assert.ok(!response.text.includes('secret-store'));
});

test('[AC-17] official SDK client initializes and lists the stateless Streamable HTTP server', async t => {
  const h = await harness(t);
  const client = new Client({ name: 'contract-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(h.base + '/mcp'), { requestInit: { headers: h.gateway } });
  t.after(() => client.close());
  await client.connect(transport);
  assert.deepEqual((await client.listTools()).tools.map(t => t.name), ['landing.catalog.list', 'landing.page.propose_publish', 'landing.published.search', 'bundle.pairs.list',
    'bundle.hypotheses.list', 'bundle.hypothesis.create', 'bundle.hypothesis.update_status', 'bundle.pair.create', 'bundle.run.add', 'bundle.metrics.record']);
  assert.deepEqual(h.calls, []);
});
