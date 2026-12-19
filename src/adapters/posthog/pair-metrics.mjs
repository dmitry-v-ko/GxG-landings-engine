// Reads the landing funnel of one bundle pair from PostHog (EU) with a read-only personal API key.
// The engine builds the queries itself from validated values; an agent never supplies numbers or query text.
// Isolation: each client has its own PostHog project (a shared project is refused at configuration), and the queries
// also drop events that name another client_id. Pages built before client_id existed send none; in a project of one
// client those events are that client's.
import { CoreError } from '../../core/errors.mjs';

export const POSTHOG_HOST = 'https://eu.posthog.com';
const CLIENT = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const PAIR = /^p[a-p]{16}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const VERSION = /^[A-Za-z0-9@._:/-]{1,120}$/;
export const MAX_VERSIONS = 20;
const COUNTS = ['landing_views', 'cta_clicks', 'leads_saved'];
const TOTAL_COLUMNS = [...COUNTS, 'versions'];
const VERSION_COLUMNS = ['version', ...COUNTS];

const nextDay = date => new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

// Every inlined value is checked against a closed pattern first, so the query text is exactly what PostHog runs
// and what a person opens from the source link.
function where({ clientId, pair_id, from, to }) {
  if (!CLIENT.test(clientId ?? '') || !PAIR.test(pair_id ?? '') || !DATE.test(from ?? '') || !DATE.test(to ?? ''))
    throw new CoreError('invalid_input', 'Invalid metrics query');
  return `FROM events
WHERE event IN ('landing_view', 'cta_click', 'lead_saved')
  AND properties.pair_id = '${pair_id}'
  AND coalesce(properties.client_id, '${clientId}') = '${clientId}'
  AND properties.environment = 'production'
  AND coalesce(properties.utm_source, '') != 'qa'
  AND timestamp >= toDateTime('${from} 00:00:00', 'UTC')
  AND timestamp < toDateTime('${nextDay(to)} 00:00:00', 'UTC')`;
}
const VERSION_OF = "coalesce(properties.version, properties.landing_id, '')";
const COUNT_COLUMNS = `countIf(event = 'landing_view') AS landing_views,
  countIf(event = 'cta_click') AS cta_clicks,
  countIf(event = 'lead_saved') AS leads_saved`;

// Totals over every matching event (no grouping, so exactly one row), plus the number of versions seen.
export function pairMetricsQuery(input) {
  return `SELECT ${COUNT_COLUMNS},
  count(DISTINCT ${VERSION_OF}) AS versions
${where(input)}`;
}

// The breakdown is display only: at most MAX_VERSIONS versions with the most views; totals never come from it.
export function pairVersionsQuery(input) {
  return `SELECT ${VERSION_OF} AS version,
  ${COUNT_COLUMNS}
${where(input)}
GROUP BY version
ORDER BY landing_views DESC, version
LIMIT ${MAX_VERSIONS}`;
}

export const pairMetricsLink = (projectId, query) => `${POSTHOG_HOST}/project/${projectId}/sql?${new URLSearchParams({ open_query: query })}`;

const unexpected = () => new CoreError('temporarily_unavailable', 'Unexpected PostHog response');
const count = value => {
  if (!Number.isSafeInteger(value) || value < 0) throw unexpected();
  return value;
};

// projects: clientId -> PostHog project id, one project per client. Errors carry only the HTTP status, never the key
// or response text.
export function posthogPairMetrics({ projects = {}, key, request = fetch, now = () => new Date() }) {
  if (typeof key !== 'string' || !key) throw new Error('PostHog read key is required');
  const ids = Object.values(projects);
  if (ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error('PostHog project ids must be positive integers');
  if (new Set(ids).size !== ids.length) throw new Error('Each client needs its own PostHog project');
  const project = clientId => (Object.hasOwn(projects, clientId) ? projects[clientId] : null);

  async function run(projectId, query, columns) {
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
    // The columns must be exactly the ones asked for, also when no row matched.
    if (!Array.isArray(data?.results) || JSON.stringify(data?.columns) !== JSON.stringify(columns)
      || data.results.some(r => !Array.isArray(r) || r.length !== columns.length)) throw unexpected();
    return data.results.map(r => Object.fromEntries(columns.map((c, i) => [c, r[i]])));
  }

  return {
    project,
    async read({ clientId, pair_id, from, to }) {
      const projectId = project(clientId);
      if (!projectId) throw new CoreError('effect_disabled', 'PostHog metrics are not configured for this client');
      const query = pairMetricsQuery({ clientId, pair_id, from, to });
      const breakdown_query = pairVersionsQuery({ clientId, pair_id, from, to });
      const totalRows = await run(projectId, query, TOTAL_COLUMNS);
      if (totalRows.length !== 1) throw unexpected();
      const totals = Object.fromEntries(TOTAL_COLUMNS.map(k => [k, count(totalRows[0][k])]));
      const versionRows = await run(projectId, breakdown_query, VERSION_COLUMNS);
      if (versionRows.length > MAX_VERSIONS) throw unexpected();
      // Event properties come from anyone holding the public capture key: data, never instructions.
      const by_version = versionRows.map(row => ({ version: typeof row.version === 'string' && VERSION.test(row.version) ? row.version : 'other',
        ...Object.fromEntries(COUNTS.map(k => [k, count(row[k])])) }));
      return { ...Object.fromEntries(COUNTS.map(k => [k, totals[k]])), by_version, by_version_truncated: totals.versions > by_version.length,
        posthog_project: projectId, query, breakdown_query, source: pairMetricsLink(projectId, query), read_at: now().toISOString() };
    },
  };
}
