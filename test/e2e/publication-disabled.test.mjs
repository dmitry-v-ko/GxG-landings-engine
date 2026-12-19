import test from 'node:test';
import assert from 'node:assert/strict';
import { stand } from '../fixtures/e2e/stand.mjs';
import { execute, reconcile } from '../../src/mcp/publication.mjs';
import { createEngine } from '../../src/app/engine.mjs';

test('with publication disabled the engine starts without Vercel or PostHog credentials and ids, and is ready', async t => {
  const s = await stand(t, { profileSource: 'directory', publication: false });
  assert.equal(s.env.VERCEL_TOKEN, undefined);
  assert.equal(s.config.clients[0].projectId, undefined);
  const res = await fetch(s.engineBase + '/readyz', { headers: { authorization: `Bearer ${s.env.HUB_GATEWAY_TOKEN}` } });
  assert.equal(res.status, 200);
});

test('with publication disabled propose_publish refuses with effect_disabled: no intent, no build, no Vercel call', async t => {
  const s = await stand(t, { profileSource: 'directory', publication: false });
  const { status, body } = await s.call(s.input);
  assert.equal(status, 200);
  assert.equal(body.result.isError, true);
  assert.equal(body.result.structuredContent.code, 'effect_disabled');
  assert.equal(s.intents.size, 0);
  assert.deepEqual(s.calls.filter(c => c.includes('/vercel/') || c.includes('/v1/intents')), []);
  assert.deepEqual(s.failures, []);
});

test('with publication disabled an execute refuses before any dispatch and a reconcile finds not_executed', async () => {
  const publisher = { disabled: true, deploy() { throw new Error('never'); }, findByIntent: async () => null };
  const dispatched = [];
  const ports = { publisher, intentStore: { dispatch: (...a) => dispatched.push(a) } };
  await assert.rejects(execute({ args: {} }, { ten: 't-pilot', req: 'agent:t-pilot:x' }, { resolve: () => assert.fail('no access check') }, ports),
    error => error.code === 'effect_disabled');
  assert.deepEqual(dispatched, []);
  const id = '00000000-0000-4000-8000-000000000000';
  assert.deepEqual(await reconcile({ intent_id: id, execution_id: id }, publisher), { intent_id: id, execution_id: id, finding: 'not_executed' });
});

test('the engine starts with a private PostHog read key file and lists bundle.metrics.record; a group-readable key file stops startup', async t => {
  const s = await stand(t, { profileSource: 'directory', publication: false, metricsKeyMode: 0o600 });
  const res = await fetch(s.engineBase + '/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    headers: { authorization: `Bearer ${s.env.HUB_GATEWAY_TOKEN}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' } });
  assert.ok((await res.json()).result.tools.some(tool => tool.name === 'bundle.metrics.record'));
  await assert.rejects(stand(t, { profileSource: 'directory', publication: false, metricsKeyMode: 0o640 }), error => /secret file/.test(error.message) && !error.message.includes('phx_'));
});

test('the engine refuses to start when publication or its flag is missing or not a JSON boolean', async () => {
  const clients = [{ tenant: 't-pilot', clientId: 'reverse' }];
  await assert.rejects(createEngine({ config: { clients }, env: {} }), /publication\.enabled must be true or false/, 'no section');
  for (const publication of [{ enabled: 0 }, { enabled: 1 }, { enabled: 'false' }, { enabled: null }, {}, null])
    await assert.rejects(createEngine({ config: { clients, publication }, env: {} }), /publication\.enabled must be true or false/,
      JSON.stringify(publication));
});
