import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalHash } from '../../src/core/canonical.mjs';
import { CoreError } from '../../src/core/errors.mjs';
import { prepareProductRequest, createMemoryRequestStore } from '../../src/app/product-intake.mjs';
import { harness, request, fixtureRecords, mapSource, arraySource, deferred } from './fake-product-source.mjs';

const sourceCalls = h => h.log.filter(call => ['latest', 'get'].includes(call.method));
const card2 = () => fixtureRecords()[1].card;
const put = (h, changes, tenant = 'tenant-a') => {
  const card = { ...card2(), ...changes };
  h.source.upsert({ tenant, card });
  return card;
};
async function rejected(promise, code, message) {
  const error = await promise.then(() => assert.fail('Expected rejection'), error => error);
  assert.ok(error instanceof CoreError);
  assert.equal(error.code, code);
  if (message) assert.equal(error.message, message);
  assert.equal(error.details, undefined);
  assert.doesNotMatch(JSON.stringify(error) + error.message, /secret|client-b|prod-b1/);
  return error;
}
function missing(result, fields, version = 2, reason = 'missing') {
  assert.equal(result.status, 'needs_data');
  assert.equal(result.snapshot, undefined);
  assert.deepEqual(result.needs_data, fields.map(field => ({
    field, reason, source_ref: { client_id: 'client-a', product_id: 'prod-a1', product_version: version }, blocking: true,
  })));
}

test('[AC-1] complete product-only request pins the latest card and fingerprint', async () => {
  const h = harness(), result = await h.prepare(request());
  assert.equal(result.status, 'ready');
  assert.match(result.request_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(result.snapshot.card, card2());
  assert.equal(result.snapshot.tenant, 'tenant-a');
  assert.equal(result.snapshot.client_id, 'client-a');
  assert.equal(result.snapshot.product_id, 'prod-a1');
  assert.equal(result.snapshot.product_version, 2);
  assert.equal(result.snapshot.product_checksum, canonicalHash(card2()));
  assert.match(result.snapshot.request_fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(result.snapshot.prepared_at, '2026-12-14T12:00:00.000Z');
  assert.deepEqual(h.log.map(c => c.method), ['authorize', 'reserve', 'latest', 'get', 'commit']);
  assert.deepEqual(sourceCalls(h).map(({ method, ...query }) => query), [
    { tenant: 'tenant-a', clientId: 'client-a', productId: 'prod-a1' },
    { tenant: 'tenant-a', clientId: 'client-a', productId: 'prod-a1', version: 2 },
  ]);
});

test('[AC-2] returned results are recursively frozen and detached from source data', async () => {
  const h = harness(), upstream = put(h, {}), result = await h.prepare(request());
  assert.equal(result.status, 'ready');
  const original = structuredClone(result);
  for (const mutate of [() => { result.status = 'other'; }, () => { result.snapshot.product_version = 8; },
    () => { result.snapshot.card.name = 'changed'; }, () => result.snapshot.card.capabilities.push('new'),
    () => { result.snapshot.card.offer_terms.price.amount = 0; }]) assert.throws(mutate, TypeError);
  upstream.description = 'Changed upstream';
  upstream.capabilities.push('New source capability');
  upstream.offer_terms.price.amount = 0;
  assert.deepEqual(await h.prepare(request()), original);
  assert.equal(Object.isFrozen(upstream), false);
});

test('[AC-3] explicit version reads that version without resolving latest', async () => {
  const h = harness(), result = await h.prepare(request({ product_version: 1 }));
  assert.equal(result.snapshot.product_version, 1);
  assert.equal(result.snapshot.product_checksum, canonicalHash(fixtureRecords()[0].card));
  assert.deepEqual(sourceCalls(h).map(c => c.method), ['get']);
});

test('[AC-4] intake only uses authorization, read and request-state ports', async () => {
  const h = harness();
  assert.deepEqual(Object.keys(h.ports.productSource).sort(), ['get', 'latest']);
  assert.deepEqual(Object.keys(h.ports.requestStore), ['reserve']);
  await h.prepare(request());
  put(h, { description: '' });
  await h.prepare(request({ idempotency_key: 'k2' }));
  await rejected(h.prepare(request({ client_ref: 'client-b' })), 'not_found');
  assert.ok(h.log.every(c => ['authorize', 'latest', 'get', 'reserve', 'commit', 'release'].includes(c.method)));
});

test('[AC-5] missing description and capabilities return exactly the required gaps', async () => {
  const h = harness(); put(h, { description: '', capabilities: [] });
  missing(await h.prepare(request()), ['description', 'capabilities']);
});

test('[AC-6] unsupported request locale blocks preparation', async () => {
  missing(await harness().prepare(request({ locale: 'de' })), ['locales']);
});

test('[AC-7] price is required only when the caller states a structured price', async () => {
  const h = harness(); put(h, { offer_terms: {} });
  missing(await h.prepare(request()), ['offer_terms.price']);
  const result = await h.prepare(request({ idempotency_key: 'k2', offer: { summary: 'Invented free-text claim stays caller intent' } }));
  assert.equal(result.status, 'ready');
  assert.doesNotMatch(JSON.stringify(result.snapshot), /Invented/);
});

test('[AC-8] amount and currency contradictions block without inventing claims', async () => {
  for (const price of [{ amount: 3900, currency: 'EUR' }, { amount: 4900, currency: 'USD' }]) {
    const result = await harness().prepare(request({ offer: { summary: 'Offer', price } }));
    missing(result, ['offer_terms.price'], 2, 'contradicts_source');
    assert.doesNotMatch(JSON.stringify(result), /3900|USD/);
  }
});

test('[AC-9] malformed requests and identities fail before authorization or protected reads', async () => {
  const variants = [
    r => { delete r.product_ref; }, r => { delete r.idempotency_key; }, r => { r.extra = true; },
    r => { r.task = 'bad\u0007'; }, r => { r.hypothesis.extra = 'x'; }, r => { r.offer.price.extra = 1; },
    r => { r.offer.price.amount = 1.5; }, r => { r.offer.price.currency = 'eur'; },
    r => { r.offer.price.amount = -1; }, r => { r.client_ref = '../client-a'; },
    r => { r.hypothesis.key = 'bad/key'; }, r => { r.locale = 'EN'; },
    r => { r.product_version = 0; }, r => { r.product_checksum = 'a'.repeat(64); },
    r => { r.product_version = 1; r.product_checksum = 'A'.repeat(64); },
    r => { r.idempotency_key = 'x'.repeat(129); }, r => { r.task = ' '; },
    r => { r.test_description = 'x'.repeat(2001); }, r => { r.product_ref = 'bad\n'; },
    r => { r.task = '\ud800'; }, r => { r.offer = null; }, r => { r.task = r; },
  ];
  for (const mutate of variants) {
    const h = harness(), input = request(); mutate(input);
    await rejected(h.prepare(input), 'invalid_input'); assert.deepEqual(h.log, []);
  }
  for (const identity of [null, {}, { tenant_id: '', principal: 'agent-1' }, { tenant_id: 'tenant-a', principal: 'bad\u007f' }]) {
    const h = harness(); h.ports.identity = identity;
    await rejected(h.prepare(request()), 'invalid_input'); assert.deepEqual(h.log, []);
  }
  assert.equal((await harness().prepare(request({ task: 'Allowed\ntext' }))).status, 'ready');
});

test('[AC-10] missing-data references disclose only the requested product pin', async () => {
  const h = harness(); put(h, { description: '', capabilities: [], offer_terms: {} });
  const result = await h.prepare(request({ locale: 'de' }));
  missing(result, ['description', 'capabilities', 'locales', 'offer_terms.price']);
  assert.doesNotMatch(JSON.stringify(result.needs_data), /client-b|secret|token|Synthetic|sample/);
  assert.throws(() => { result.needs_data[0].source_ref.client_id = 'x'; }, TypeError);
});

for (const [ac, code] of [[11, 'not_found'], [12, 'resource_forbidden']]) {
  test(`[AC-${ac}] denied authorization prevents every source and store read`, async () => {
    const h = harness(); h.policy.code = code;
    await rejected(h.prepare(request()), code, code === 'not_found' ? 'Resource not found' : 'Action is not permitted');
    assert.deepEqual(h.log.map(c => c.method), ['authorize']);
  });
}

test('[AC-13] another client product and nonexistent product have identical safe errors', async () => {
  const h = harness();
  const errors = [];
  for (const product_ref of ['prod-b1', 'prod-zz']) errors.push(await rejected(h.prepare(request({ product_ref })), 'not_found', 'Resource not found'));
  assert.deepEqual(errors.map(e => [e.code, e.message, e.details]), Array(2).fill(['not_found', 'Resource not found', undefined]));
  assert.equal(h.committed.size, 0);
});

test('[AC-14] wrong-client, product and version bindings are hidden before card validation', async () => {
  for (const changes of [{ client_id: 'client-b' }, { product_id: 'prod-other' }, { version: 3 }]) {
    const h = harness();
    h.ports.productSource.get = async () => ({ card: { ...card2(), ...changes, secret: 'must not escape' }, version: 2, checksum: 'secret' });
    await rejected(h.prepare(request()), 'not_found', 'Resource not found');
    assert.equal(h.committed.size, 0);
  }
});

test('[AC-15] recomputes checksums instead of trusting the source or requested pin', async () => {
  for (const requested of [undefined, canonicalHash(card2())]) {
    const h = harness();
    h.ports.productSource.get = async () => ({ card: { ...card2(), description: 'Tampered facts' }, version: 2, checksum: canonicalHash(card2()) });
    const input = request({ product_version: 2 }); if (requested) input.product_checksum = requested;
    await rejected(h.prepare(input), 'conflict'); assert.equal(h.committed.size, 0);
  }
});

test('[AC-16] identical retry keeps the stored pin after upstream changes', async () => {
  const h = harness(), first = await h.prepare(request());
  assert.equal(first.snapshot.product_version, 2);
  put(h, { version: 3, description: 'New facts' }); put(h, { description: 'Mutated version 2' }); h.log.length = 0;
  assert.deepEqual(await h.prepare(request()), first);
  assert.equal(sourceCalls(h).length, 0);
});

test('[AC-17] changed intent conflicts under the same key without modifying the record', async () => {
  const h = harness(), first = await h.prepare(request()); h.log.length = 0;
  await rejected(h.prepare(request({ offer: { summary: 'Different offer' } })), 'conflict');
  assert.deepEqual([...h.committed.values()], [first]); assert.equal(sourceCalls(h).length, 0);
});

test('[AC-18] a new key pins the newer revision without rewriting the prior result', async () => {
  const h = harness(), first = await h.prepare(request()); put(h, { version: 3 });
  const next = await h.prepare(request({ idempotency_key: 'k2' }));
  assert.equal(next.snapshot.product_version, 3); assert.notEqual(next.request_id, first.request_id);
  assert.equal(next.snapshot.request_fingerprint, first.snapshot.request_fingerprint);
  assert.deepEqual(await h.prepare(request()), first);
});

test('[AC-19] identical keys are isolated by principal, client and tenant', async () => {
  const h = harness(), results = [await h.prepare(request())];
  h.ports.identity = { tenant_id: 'tenant-a', principal: 'agent-2' }; results.push(await h.prepare(request()));
  h.ports.identity = { tenant_id: 'tenant-a', principal: 'agent-1' }; put(h, { client_id: 'client-c' });
  results.push(await h.prepare(request({ client_ref: 'client-c' })));
  h.ports.identity = { tenant_id: 'tenant-b', principal: 'agent-1' }; put(h, { name: 'Other tenant planner' }, 'tenant-b');
  results.push(await h.prepare(request()));
  assert.equal(new Set(results.map(r => r.request_id)).size, 4);
  assert.equal(sourceCalls(h).filter(c => c.method === 'get').length, 4);
  assert.equal(results[3].snapshot.tenant, 'tenant-b');
  assert.equal(results[3].snapshot.card.name, 'Other tenant planner');
});

test('distinct Unicode spellings of a principal stay distinct through authorization and request scope', async () => {
  const h = harness(), composed = 'agent-\u00e9', decomposed = 'agent-e\u0301';
  h.ports.identity = { tenant_id: 'tenant-a', principal: composed };
  const first = await h.prepare(request());
  h.ports.identity = { tenant_id: 'tenant-a', principal: decomposed };
  const second = await h.prepare(request());
  assert.deepEqual(h.log.filter(c => c.method === 'authorize').map(c => c.identity.principal), [composed, decomposed]);
  const scopes = h.log.filter(c => c.method === 'reserve').map(c => c.scope);
  assert.notEqual(scopes[0], scopes[1]);
  assert.notEqual(first.request_id, second.request_id);
});

test('[AC-20] revocation denies a cached retry before touching request state', async () => {
  const h = harness(); await h.prepare(request()); h.policy.code = 'not_found'; h.log.length = 0;
  await rejected(h.prepare(request()), 'not_found'); assert.deepEqual(h.log.map(c => c.method), ['authorize']);
});

test('[AC-21] pinnedChecksum reaches the source and changed pinned bytes conflict', async () => {
  const h = harness(), first = await h.prepare(request({ product_version: 2 }));
  put(h, { description: 'Changed pinned bytes' });
  await rejected(h.prepare(request({ idempotency_key: 'k2', product_version: 2, product_checksum: first.snapshot.product_checksum })), 'conflict');
  assert.equal(sourceCalls(h).at(-1).pinnedChecksum, first.snapshot.product_checksum);
  assert.equal(h.committed.size, 1);
  // Even a source that ignores pinnedChecksum must not bypass the application check.
  const other = harness();
  other.ports.productSource.get = async () => ({ card: card2(), version: 2, checksum: canonicalHash(card2()) });
  await rejected(other.prepare(request({ product_version: 2, product_checksum: 'a'.repeat(64) })), 'conflict');
});

test('[AC-22] needs_data is stable on retry and a new key can use repaired facts', async () => {
  const h = harness(); put(h, { description: '' }); const first = await h.prepare(request());
  put(h, { version: 3 }); h.log.length = 0;
  assert.deepEqual(await h.prepare(request()), first); assert.equal(sourceCalls(h).length, 0);
  const next = await h.prepare(request({ idempotency_key: 'k2' }));
  assert.equal(next.status, 'ready'); assert.equal(next.snapshot.product_version, 3);
});

test('[AC-23] a newly bound use case over the same memory store retains the result', async () => {
  const h = harness(), firstUseCase = input => prepareProductRequest(input, { ...h.ports });
  const first = await firstUseCase(request()); h.log.length = 0;
  assert.equal(first.snapshot.product_version, 2);
  const secondUseCase = input => prepareProductRequest(input, { ...h.ports });
  assert.deepEqual(await secondUseCase(request()), first); assert.equal(sourceCalls(h).length, 0);
});

test('[AC-25] map and array ProductSource implementations preserve boundary outcomes', async () => {
  const summaries = [];
  for (const factory of [mapSource, arraySource]) {
    const h = harness(factory), ready = await h.prepare(request());
    put(h, { description: '', capabilities: [] });
    const gaps = await h.prepare(request({ idempotency_key: 'k2' }));
    const denied = await rejected(h.prepare(request({ client_ref: 'client-b' })), 'not_found');
    const foreign = await rejected(h.prepare(request({ product_ref: 'prod-b1', idempotency_key: 'k3' })), 'not_found');
    summaries.push([ready.status, ready.snapshot, gaps.status, gaps.needs_data, denied.code, foreign.code]);
  }
  assert.deepEqual(summaries[0], summaries[1]);
});

test('[AC-29] malformed matching source cards fail safely and leave no committed result', async () => {
  const malformed = [
    { ...card2(), description: 9 }, { ...card2(), secret: 'private source text' },
    { ...card2(), capabilities: [null] }, { ...card2(), locales: ['EN'] },
    { ...card2(), offer_terms: { price: { amount: 1.5, currency: 'EUR' } } },
    { ...card2(), name: 'x'.repeat(201) }, { ...card2(), description: 'x'.repeat(5001) },
    { ...card2(), capabilities: Array(51).fill('x') }, { ...card2(), locales: Array(21).fill('en') },
    { ...card2(), capabilities: Array(50).fill('😀'.repeat(151)), description: '😀'.repeat(2500) },
    { ...card2(), description: '\u0000private' }, null, [],
  ];
  const cyclic = card2(); cyclic.offer_terms = cyclic; malformed.push(cyclic);
  const getter = card2(); Object.defineProperty(getter, 'description', { enumerable: true, get() { throw new Error('secret'); } }); malformed.push(getter);
  for (const card of malformed) {
    const h = harness(); h.ports.productSource.get = async () => ({ card, version: 2, checksum: 'a'.repeat(64) });
    await rejected(h.prepare(request()), 'conflict', 'Product source returned an unusable card');
    assert.equal(h.committed.size, 0);
  }
});

test('[AC-30] simultaneous same-key calls share a result and conflicting work never reads', async () => {
  const h = harness(), started = deferred(), gate = deferred(), get = h.ports.productSource.get;
  h.ports.productSource.get = async query => { const value = await get(query); started.resolve(); await gate.promise; return value; };
  const first = h.prepare(request()); await started.promise;
  const second = h.prepare(request());
  await rejected(h.prepare(request({ task: 'Different intent' })), 'conflict');
  gate.resolve(); const results = await Promise.all([first, second]);
  assert.strictEqual(results[0], results[1]); assert.ok(Object.isFrozen(results[0].snapshot.card));
  assert.equal(sourceCalls(h).filter(c => c.method === 'get').length, 1);
  assert.equal(h.committed.size, 1);
});

test('[AC-31] failed shared preparation releases the reservation for an authorized retry', async () => {
  for (const code of ['temporarily_unavailable', 'conflict', 'not_found', 'invalid_input']) {
    const h = harness(), started = deferred(), gate = deferred(), get = h.ports.productSource.get;
    h.ports.productSource.get = async query => { await get(query); started.resolve(); await gate.promise; throw Object.assign(new Error('secret'), { code }); };
    const first = h.prepare(request()); await started.promise; const second = h.prepare(request());
    const settled = Promise.allSettled([first, second]); gate.resolve();
    const outcomes = await settled, expected = code === 'invalid_input' ? 'temporarily_unavailable' : code;
    assert.ok(outcomes.every(result => result.status === 'rejected' && result.reason.code === expected));
    assert.equal(outcomes[0].reason.message, outcomes[1].reason.message);
    assert.equal(h.committed.size, 0);
    h.ports.productSource.get = get;
    assert.equal((await h.prepare(request())).status, 'ready');
    assert.equal(sourceCalls(h).filter(c => c.method === 'get').length, 2);
  }
});

test('[AC-31] stale reservation handles cannot release or overwrite a newer attempt', async () => {
  const store = createMemoryRequestStore(), first = store.reserve('scope', 'fp');
  first.release(new CoreError('conflict', 'Conflict'));
  const second = store.reserve('scope', 'fp'), result = Object.freeze({ status: 'ready' });
  first.release(); first.commit({ status: 'stale' }); second.commit(result);
  assert.strictEqual(await store.reserve('scope', 'fp').settled, result);
  second.release(); second.commit({ status: 'replaced' });
  assert.strictEqual(await store.reserve('scope', 'fp').settled, result);
});

test('[AC-9] request and identity are detached before asynchronous authorization', async () => {
  const h = harness(), gate = deferred(), entered = deferred(), originalAuthorize = h.ports.authorize;
  h.ports.authorize = async (...args) => { await originalAuthorize(...args); entered.resolve(); await gate.promise; };
  const input = request(), pending = h.prepare(input); await entered.promise;
  input.client_ref = 'client-b'; input.offer.summary = 'Changed while waiting'; h.ports.identity.tenant_id = 'tenant-b';
  gate.resolve(); const result = await pending;
  assert.equal(result.snapshot.client_id, 'client-a'); assert.equal(result.snapshot.tenant, 'tenant-a');
});

test('[AC-29] source and authorization failures never expose external messages', async () => {
  for (const boundary of ['authorize', 'latest', 'get']) {
    for (const code of ['temporarily_unavailable', 'invalid_input', 'surprise']) {
      const h = harness(), failing = async () => { throw Object.assign(new Error('secret upstream client-b'), { code }); };
      if (boundary === 'authorize') h.ports.authorize = failing; else h.ports.productSource[boundary] = failing;
      const error = await rejected(h.prepare(request()), 'temporarily_unavailable', 'Service unavailable');
      assert.equal(error.retryable, true); assert.equal(h.committed.size, 0);
    }
  }
});

test('[AC-9] newline suffixes cannot bypass structured price or checksum validation', async () => {
  for (const input of [
    request({ offer: { summary: 'Offer', price: { amount: 4900, currency: 'EUR\n' } } }),
    request({ product_version: 2, product_checksum: `${'a'.repeat(64)}\n` }),
  ]) {
    const h = harness(); await rejected(h.prepare(input), 'invalid_input'); assert.deepEqual(h.log, []);
  }
});

test('[AC-29] source price control characters produce a fixed card-shape error', async () => {
  const h = harness(); put(h, { offer_terms: { price: { amount: 4900, currency: 'EUR\n' } } });
  await rejected(h.prepare(request()), 'conflict', 'Product source returned an unusable card');
  assert.equal(h.committed.size, 0);
});

test('[AC-29] malformed port errors cannot expose messages through a throwing code accessor', async () => {
  for (const boundary of ['authorize', 'get']) {
    const h = harness(), fail = async () => { throw { get code() { throw new Error('secret upstream message'); } }; };
    if (boundary === 'authorize') h.ports.authorize = fail; else h.ports.productSource.get = fail;
    await rejected(h.prepare(request()), 'temporarily_unavailable', 'Service unavailable');
    assert.equal(h.committed.size, 0);
  }
});

test('[AC-29] unusable latest versions fail without reading a product card', async () => {
  for (const version of [0, -1, 1.5, '2', null, Number.MAX_SAFE_INTEGER + 1]) {
    const h = harness(); h.ports.productSource.latest = async () => version;
    await rejected(h.prepare(request()), 'conflict');
    assert.equal(sourceCalls(h).filter(c => c.method === 'get').length, 0);
    assert.equal(h.committed.size, 0);
  }
});

test('[AC-5] whitespace-only name and capabilities remain missing facts', async () => {
  const h = harness(); put(h, { name: ' ', capabilities: [' ', ''] });
  missing(await h.prepare(request()), ['name', 'capabilities']);
});
