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
  for (const tool of listed) {
    const result = await h.call(tool.name, tool.name === 'landing.catalog.list' ? { client_ref: 'reverse' } : request());
    const validate = ajv.compile(tool.outputSchema);
    assert.ok(validate(result.body.result.structuredContent), JSON.stringify(validate.errors));
  }
});
