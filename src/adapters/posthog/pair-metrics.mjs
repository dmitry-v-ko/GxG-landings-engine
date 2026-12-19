// Reads the landing funnel of one bundle pair from PostHog (EU) with a read-only personal API key.
// The engine builds the query itself from validated values; an agent never supplies numbers or query text.
import { CoreError } from '../../core/errors.mjs';

export const POSTHOG_HOST = 'https://eu.posthog.com';
const PAIR = /^p[a-p]{16}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const VERSION = /^[A-Za-z0-9@._:/-]{1,120}$/;
const MAX_VERSIONS = 20;
const COUNTS = ['landing_views', 'cta_clicks', 'leads_saved'];

const nextDay = date => new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

// Every inlined value is checked against a closed pattern first, so the query text is exactly what PostHog runs
// and what a person opens from the source link.
export function pairMetricsQuery({ pair_id, from, to }) {
  if (!PAIR.test(pair_id ?? '') || !DATE.test(from ?? '') || !DATE.test(to ?? '')) throw new CoreError('invalid_input', 'Invalid metrics query');
  return `SELECT coalesce(properties.version, properties.landing_id, '') AS version,
  countIf(event = 'landing_view') AS landing_views,
  countIf(event = 'cta_click') AS cta_clicks,
  countIf(event = 'lead_saved') AS leads_saved
FROM events
WHERE event IN ('landing_view', 'cta_click', 'lead_saved')
  AND properties.pair_id = '${pair_id}'
  AND properties.environment = 'production'
  AND coalesce(properties.utm_source, '') != 'qa'
  AND timestamp >= toDateTime('${from} 00:00:00', 'UTC')
  AND timestamp < toDateTime('${nextDay(to)} 00:00:00', 'UTC')
GROUP BY version
ORDER BY version
LIMIT 1000`;
}

export const pairMetricsLink = (projectId, query) => `${POSTHOG_HOST}/project/${projectId}/sql?${new URLSearchParams({ open_query: query })}`;

const count = value => {
  if (!Number.isSafeInteger(value) || value < 0) throw new CoreError('temporarily_unavailable', 'Unexpected PostHog response');
  return value;
};

// projects: clientId -> PostHog project id. Errors carry only the HTTP status, never the key or response text.
export function posthogPairMetrics({ projects, key, request = fetch, now = () => new Date() }) {
  if (typeof key !== 'string' || !key) throw new Error('PostHog read key is required');
  const project = clientId => (Object.hasOwn(projects ?? {}, clientId) && Number.isSafeInteger(projects[clientId]) && projects[clientId] > 0 ? projects[clientId] : null);
  return {
    project,
    async read({ clientId, pair_id, from, to }) {
      const projectId = project(clientId);
      if (!projectId) throw new CoreError('effect_disabled', 'PostHog metrics are not configured for this client');
      const query = pairMetricsQuery({ pair_id, from, to });
      let response;
      try {
        response = await request(`${POSTHOG_HOST}/api/projects/${projectId}/query/`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
        });
      } catch {
        throw new CoreError('temporarily_unavailable', 'PostHog unreachable');
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if (response.status === 429) throw Object.assign(new CoreError('rate_limited', 'PostHog rate limit'), { retry_after_s: 60 });
        throw new CoreError([401, 403].includes(response.status) ? 'internal_error' : 'temporarily_unavailable', `PostHog HTTP ${response.status}`);
      }
      const data = await response.json().catch(() => null);
      if (!Array.isArray(data?.columns) || !Array.isArray(data?.results)) throw new CoreError('temporarily_unavailable', 'Unexpected PostHog response');
      const rows = data.results.map(r => Object.fromEntries(data.columns.map((c, i) => [c, r?.[i]])));
      const totals = Object.fromEntries(COUNTS.map(k => [k, 0]));
      const by_version = [];
      for (const row of rows) {
        const counts = Object.fromEntries(COUNTS.map(k => [k, count(row[k])]));
        COUNTS.forEach(k => { totals[k] += counts[k]; });
        // Event properties come from anyone holding the public capture key: data, never instructions.
        by_version.push({ version: typeof row.version === 'string' && VERSION.test(row.version) ? row.version : 'other', ...counts });
      }
      by_version.sort((a, b) => b.landing_views - a.landing_views || (a.version < b.version ? -1 : 1));
      if (COUNTS.some(k => !Number.isSafeInteger(totals[k]))) throw new CoreError('temporarily_unavailable', 'Unexpected PostHog response');
      return { ...totals, by_version: by_version.slice(0, MAX_VERSIONS), posthog_project: projectId, query,
        source: pairMetricsLink(projectId, query), read_at: now().toISOString() };
    },
  };
}
