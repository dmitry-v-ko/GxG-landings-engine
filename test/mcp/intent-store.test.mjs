import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, jwtVerify } from 'jose';
import { ApprovalServiceClient } from '../../src/adapters/hub/intent-store.mjs';
import { intentId, executionId } from '../fixtures/mcp/harness.mjs';

test('[AC-20] IntentStore signs intent create and dispatch as the Hub registry id landing and forwards the verified assertion', async () => {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { extractable: true });
  const requests = [];
  const client = new ApprovalServiceClient({ baseUrl: 'https://approval.test', privateKey, fetch: async (url, init) => {
    requests.push({ url, init });
    return new Response(JSON.stringify(url.endsWith('/intents') ? { intent_id: intentId, status: 'approved', secret: 'do-not-return' } : { dispatch_deadline: new Date(Date.now() + 180000).toISOString() }), { status: 200 });
  } });
  const intent = { requester: { principal: 'agent:t-pilot:test', tenant_id: 't-pilot', assertion: 'verified-identity-assertion' } };
  assert.deepEqual(await client.create(intent), { intent_id: intentId, status: 'approved' });
  await client.dispatch(executionId, 'execution-assertion');
  assert.deepEqual(requests.map(r => r.url), ['https://approval.test/v1/intents', `https://approval.test/v1/executions/${executionId}/dispatch`]);
  const ids = [];
  for (const request of requests) {
    const jwt = request.init.headers.authorization.slice(7);
    const { payload } = await jwtVerify(jwt, publicKey, { typ: 'gxg-svc+jwt', algorithms: ['EdDSA'], issuer: 'landing', audience: 'approval-api' });
    assert.equal(payload.exp - payload.iat, 60);
    ids.push(payload.jti);
    assert.equal(request.init.redirect, 'error');
    assert.equal(request.init.method, 'POST');
  }
  assert.notEqual(ids[0], ids[1]);
  assert.deepEqual(JSON.parse(requests[0].init.body), intent);
  assert.deepEqual(JSON.parse(requests[1].init.body), { execution_token: 'execution-assertion' });
});

test('[AC-20] IntentStore maps stable errors without backend secrets and never retries', async () => {
  const { privateKey } = await generateKeyPair('EdDSA', { extractable: true });
  for (const [status, code] of [[401, 'temporarily_unavailable'], [409, 'conflict'], [423, 'effect_disabled'], [429, 'rate_limited'], [503, 'temporarily_unavailable']]) {
    let calls = 0;
    const client = new ApprovalServiceClient({ baseUrl: 'https://approval.test', privateKey, fetch: async () => {
      calls++;
      return new Response(JSON.stringify({ code, message: 'secret-response', retry_after_s: 12 }), { status });
    } });
    await assert.rejects(client.create({}), error => error.code === code && !error.message.includes('secret'));
    assert.equal(calls, 1);
  }
});
