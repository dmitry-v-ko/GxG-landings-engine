import { readFileSync } from 'node:fs';
import { canonicalHash } from '../../src/core/canonical.mjs';
import { createMemoryRequestStore, prepareProductRequest } from '../../src/app/product-intake.mjs';

export const fixtureRecords = () => JSON.parse(readFileSync(new URL('../fixtures/product-intake/cards.json', import.meta.url), 'utf8'));
const fail = code => { throw Object.assign(new Error('secret source details client-b'), { code }); };
const key = ({ tenant, card }) => JSON.stringify([tenant, card.client_id, card.product_id, card.version]);

export function mapSource(log, records = fixtureRecords()) {
  const rows = new Map(records.map(row => [key(row), row]));
  return sourcePort(log, query => rows.get(JSON.stringify([query.tenant, query.clientId, query.productId, query.version])),
    query => [...rows.values()].filter(row => matches(row, query)), row => rows.set(key(row), row));
}

export function arraySource(log, records = fixtureRecords()) {
  const rows = [...records];
  return sourcePort(log, query => rows.find(row => matches(row, query) && row.card.version === query.version),
    query => rows.filter(row => matches(row, query)), row => {
      const index = rows.findIndex(existing => key(existing) === key(row));
      if (index < 0) rows.push(row); else rows[index] = row;
    });
}

function matches(row, query) {
  return row.tenant === query.tenant && row.card.client_id === query.clientId && row.card.product_id === query.productId;
}

function sourcePort(log, find, list, upsert) {
  return {
    upsert,
    port: {
      async latest(query) {
        log.push({ method: 'latest', ...query });
        const versions = list(query).map(row => row.card.version);
        if (!versions.length) fail('not_found');
        return Math.max(...versions);
      },
      async get(query) {
        log.push({ method: 'get', ...query });
        const row = find(query);
        if (!row) fail('not_found');
        const checksum = canonicalHash(row.card);
        if (query.pinnedChecksum && query.pinnedChecksum !== checksum) fail('conflict');
        return { card: row.card, version: row.card.version, checksum };
      },
    },
  };
}

export const request = (changes = {}) => ({
  client_ref: 'client-a', product_ref: 'prod-a1', task: 'Test the sample product',
  hypothesis: { key: 'sample-interest', statement: 'Sample teams want reminders' },
  offer: { summary: 'Explore the sample planner', price: { amount: 4900, currency: 'EUR' } },
  test_description: 'Measure sample interest', locale: 'en', idempotency_key: 'k1', ...changes,
});

export function harness(sourceFactory = mapSource) {
  const log = [], committed = new Map(), backing = createMemoryRequestStore();
  const source = sourceFactory(log);
  const policy = { code: null };
  const ports = {
    identity: { tenant_id: 'tenant-a', principal: 'agent-1' },
    async authorize(identity, clientRef) {
      log.push({ method: 'authorize', identity, clientRef });
      if (policy.code) fail(policy.code);
      if (!['client-a', 'client-c'].includes(clientRef)) fail('not_found');
    },
    productSource: source.port,
    requestStore: {
      reserve(scope, fingerprint) {
        log.push({ method: 'reserve', scope });
        const reservation = backing.reserve(scope, fingerprint);
        if (!reservation.owner) return reservation;
        return {
          owner: true,
          commit(result) {
            log.push({ method: 'commit' });
            reservation.commit(result);
            committed.set(scope, result);
          },
          release(error) {
            log.push({ method: 'release' });
            reservation.release(error);
          },
        };
      },
    },
    clock: () => '2026-12-14T12:00:00.000Z',
  };
  return { log, committed, source, policy, ports, prepare: input => prepareProductRequest(input, ports) };
}

export function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
