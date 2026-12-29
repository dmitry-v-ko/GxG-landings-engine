import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { harness, request, EXECUTE, RECONCILE, intentId, executionId } from '../fixtures/mcp/harness.mjs';

const schema = name => JSON.parse(readFileSync(new URL(`../fixtures/mcp/${name}.schema.json`, import.meta.url)));
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addFormat('uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
ajv.addSchema(schema('preview'));
const validators = Object.fromEntries(['gxg-manifest', 'intent-create', 'effect-result', 'reconcile-result'].map(name => [name, ajv.compile(schema(name))]));
const valid = (name, value) => assert.ok(validators[name](value), `${name}: ${JSON.stringify(validators[name].errors)}`);

test('[AC-17] manifest validates against the unmodified Hub schema', () => {
  valid('gxg-manifest', JSON.parse(readFileSync(new URL('../../gxg-manifest.yaml', import.meta.url))));
});

test('[AC-20] [AC-18] actual intent, execute and reconcile envelopes match Hub schemas', async t => {
  const h = await harness(t);
  await h.call('landing.page.propose_publish', request());
  valid('intent-create', h.created());
  const executed = await h.http(EXECUTE, await h.execution(), { authorization: `Bearer ${await h.sign('service')}` });
  valid('effect-result', executed.body);
  const reconciled = await h.http(RECONCILE, { intent_id: intentId, execution_id: executionId, idempotency_key: 'hyp:ex-spend:v1' }, { authorization: `Bearer ${await h.sign('service')}` });
  valid('reconcile-result', reconciled.body);
});

test('[AC-17] successful tool results validate against the advertised output schemas', async t => {
  const h = await harness(t);
  const listed = (await h.http('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, h.gateway)).body.result.tools;
  await h.store.insert({ client: 'reverse', company: 'reverse', kind: 'pair', pair_id: 'paaaaaaaaaaaaaaaa', hypothesis: 'h', link: 'https://example.test/?utm_content=paaaaaaaaaaaaaaaa',
    landing: { url: 'https://example.test/', version: 'v1' }, creative: { id: 'c', files: [{ path: 'c.png', sha256: 'a'.repeat(64) }] }, recorded_by: 'test' });
  await h.store.insert({ client: 'reverse', company: 'reverse', kind: 'hypothesis', hypothesis: 'budget', statement: 's', target_metric: 'm', expected_change: '+1', status: 'draft', recorded_by: 'test' });
  const args = {
    'landing.catalog.list': { client_ref: 'reverse' },
    'landing.published.search': { client_ref: 'reverse' },
    'landing.page.propose_publish': request(),
    'bundle.pairs.list': { client_ref: 'reverse' },
    'bundle.pair.create': { client_ref: 'reverse', hypothesis: 'budget', landing: { url: 'https://example.test/h/budget/a/', version: 'budget@1' },
      creative: { id: 'cr-1', files: [{ path: `reverse/cr-1/${'b'.repeat(64)}.png`, sha256: 'b'.repeat(64) }] }, idempotency_key: 'pair-key-0001' },
    'bundle.run.add': { client_ref: 'reverse', pair_id: 'paaaaaaaaaaaaaaaa', results: { spend: '12.50' }, idempotency_key: 'run-key-0001' },
    'bundle.hypotheses.list': { client_ref: 'reverse' },
    'bundle.hypothesis.create': { client_ref: 'reverse', hypothesis: 'goals', statement: 'Goal framing lifts signups', target_metric: 'signup conversion', expected_change: '+20%', idempotency_key: 'hyp-key-0001' },
    'bundle.hypothesis.update_status': { client_ref: 'reverse', hypothesis: 'budget', status: 'running', idempotency_key: 'hyp-key-0002' },
    'bundle.metrics.record': { client_ref: 'reverse', pair_id: 'paaaaaaaaaaaaaaaa', from: '2026-01-01', to: '2026-01-31', idempotency_key: 'metrics-key-0001' },
  };
  for (const tool of listed) {
    const result = await h.call(tool.name, args[tool.name]);
    assert.ok(!result.body.result.isError, `${tool.name}: ${result.text}`);
    const validate = ajv.compile(tool.outputSchema);
    assert.ok(validate(result.body.result.structuredContent), JSON.stringify(validate.errors));
  }
});
