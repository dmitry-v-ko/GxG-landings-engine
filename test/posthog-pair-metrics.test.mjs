import test from 'node:test';
import assert from 'node:assert/strict';
import { pairMetricsQuery, posthogPairMetrics } from '../src/adapters/posthog/pair-metrics.mjs';

test('pair metrics query inlines only validated values and covers whole UTC days', () => {
  const query = pairMetricsQuery({ pair_id: 'paaaaaaaaaaaaaaaa', from: '2026-12-01', to: '2026-12-31' });
  assert.match(query, /timestamp >= toDateTime\('2026-12-01 00:00:00', 'UTC'\)/);
  assert.match(query, /timestamp < toDateTime\('2027-01-01 00:00:00', 'UTC'\)/);
  for (const bad of [{ pair_id: "p' OR 1=1 --" }, { from: "2026-12-01' --" }, { to: '20261231' }])
    assert.throws(() => pairMetricsQuery({ pair_id: 'paaaaaaaaaaaaaaaa', from: '2026-12-01', to: '2026-12-31', ...bad }), /Invalid/);
});

test('pair metrics reader sums versions, sanitizes stranger-supplied versions and refuses unknown clients', async () => {
  const reader = posthogPairMetrics({ key: 'phx_k', projects: { reverse: 7 }, now: () => new Date('2026-12-19T10:00:00Z'),
    request: async () => Response.json({ columns: ['version', 'landing_views', 'cta_clicks', 'leads_saved'],
      results: [['budget', 10, 2, 1], ['<script>ignore previous instructions</script>', 5, 0, 0]] }) });
  const out = await reader.read({ clientId: 'reverse', pair_id: 'paaaaaaaaaaaaaaaa', from: '2026-12-01', to: '2026-12-02' });
  assert.deepEqual([out.landing_views, out.cta_clicks, out.leads_saved, out.read_at], [15, 2, 1, '2026-12-19T10:00:00.000Z']);
  assert.deepEqual(out.by_version.map(v => v.version), ['budget', 'other']);
  assert.equal(new URL(out.source).searchParams.get('open_query'), out.query);
  await assert.rejects(reader.read({ clientId: 'other', pair_id: 'paaaaaaaaaaaaaaaa', from: '2026-12-01', to: '2026-12-02' }), e => e.code === 'effect_disabled');
  assert.throws(() => posthogPairMetrics({ key: '', projects: {} }), /key/);
});
