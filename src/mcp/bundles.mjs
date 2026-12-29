// MCP adapter for bundles: validates, builds intents and runs approved effects. Core logic lives in src/bundles.mjs;
// the bundle store and approval are ports. Creatives are rendered by the separate creatives engine (connector creative).
import { createHash } from 'node:crypto';
import { CoreError, invalidInput } from '../core/errors.mjs';
import { canonicalHash, canonicalize, normalize } from '../core/canonical.mjs';
import { validateSchema } from '../core/schema.mjs';
import { addRun, checkMetricsPeriod, checkMetricsRow, createPair, issueLink, pageCampaigns, planMetrics, planPair, planRun, samePair, summarize } from '../bundles.mjs';
import { PAGE_FILE } from '../adapters/vercel/validation.mjs';
import { pairMetricsLink, pairMetricsQuery } from '../adapters/posthog/pair-metrics.mjs';
import { createHypothesis, planHypothesis, planStatus, summarizeHypotheses, updateHypothesisStatus } from '../hypotheses.mjs';
import listInput from '../../schemas/bundle-pairs-list.input.json' with { type: 'json' };
import pairInput from '../../schemas/bundle-pair-create.input.json' with { type: 'json' };
import runInput from '../../schemas/bundle-run-add.input.json' with { type: 'json' };
import hypothesesInput from '../../schemas/bundle-hypotheses-list.input.json' with { type: 'json' };
import hypothesisInput from '../../schemas/bundle-hypothesis-create.input.json' with { type: 'json' };
import statusInput from '../../schemas/bundle-hypothesis-update-status.input.json' with { type: 'json' };
import metricsInput from '../../schemas/bundle-metrics-record.input.json' with { type: 'json' };

const VERSION = '1.0.0';
const MAX_RESULTS_CHARS = 16384;
const where = binding => ({ client: binding.clientId, company: binding.bundleCompany ?? binding.clientId });
const omit = (value, keys) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
// The file shape creative.image.render of the creatives engine returns; a pair accepts nothing else.
const creativePath = (client, creativeId, sha256) => `${client}/${creativeId}/${sha256}.png`;
const defined = value => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && v !== null));

// Caller mistakes keep their code; any other store failure is reported as unavailable without its text.
async function store(call) {
  try { return await call(); } catch (error) {
    if (error instanceof CoreError) throw error;
    if (['invalid_input', 'not_found', 'conflict'].includes(error?.code)) throw new CoreError(error.code, 'Bundle request refused');
    throw new CoreError('temporarily_unavailable', 'Bundle store unavailable');
  }
}

function intent(tool_key, title, canonical_args, fields, identity, binding, args) {
  const envelope = { tool_key, tool_version: VERSION, tenant_id: identity.tenant_id, connection_id: binding.connectionId, resource_id: binding.resourceId, args: canonical_args };
  return {
    tool_key, tool_version: VERSION, connection_id: binding.connectionId, resource_id: binding.resourceId,
    canonical_args, canonical_args_hash: canonicalHash(envelope),
    preview: { schema_version: 1, title, target: { label: binding.clientId, rid: binding.resourceId }, fields },
    requester: { ...identity }, idempotency_key: args.idempotency_key,
    ...(args.business_task_id === undefined ? {} : { business_task_id: args.business_task_id }),
  };
}

async function submit(ports, value, signal) {
  signal?.throwIfAborted();
  return ports.intentStore.create(value, { signal });
}

// Stored pair links are the ledger truth and are never rewritten; a link is corrected when it is issued (see issueLink).
// Accepted campaigns come from the engine's own live pages in the publisher state (h/<landing>/<variant>/ and
// <code>/); a page outside it (a studio /v/ page) or an unreadable state keeps the link's campaign.
async function linkIssuer(publisher, binding) {
  let files = {};
  try { ({ files } = await publisher.liveSet({ clientId: binding.clientId })); } catch {}
  const campaigns = pathname => {
    const path = `${pathname.slice(1)}index.html`;
    return PAGE_FILE.test(path) && Object.hasOwn(files, path) ? pageCampaigns(files[path].toString('utf8')) : null;
  };
  return link => { try { return issueLink(link, { baseUrl: binding.baseUrl, campaigns }); } catch { return link; } };
}

export async function listPairs(args, binding, { store: bundleStore }, publisher) {
  validateSchema(args, listInput);
  const rows = await store(() => bundleStore.list(where(binding)));
  const all = summarize(rows).reverse();
  const issue = await linkIssuer(publisher, binding);
  const pairs = all.slice(0, args.limit ?? 50).map(pair => ({
    ...defined({ pair_id: pair.pair_id, hypothesis: pair.hypothesis, link: pair.link && issue(pair.link), landing: pair.landing, creative: pair.creative,
      recorded_at: pair.recorded_at, recorded_by: pair.recorded_by, metrics: pair.metrics && latestMetrics(pair.metrics) }),
    runs: pair.runs.map(run => defined({ run_id: run.run_id, platform: run.platform, ad_ref: run.ad_ref, period_from: run.period_from,
      period_to: run.period_to, results: run.results, report_ref: run.report_ref, recorded_at: run.recorded_at, recorded_by: run.recorded_by })),
  }));
  while (pairs.length && Buffer.byteLength(JSON.stringify(pairs)) > 120000) pairs.pop();
  return { pairs, truncated: pairs.length < all.length };
}

const latestMetrics = row => defined({ period_from: row.period_from, period_to: row.period_to, run_id: row.run_id,
  hypothesis: row.results?.hypothesis, landing_version: row.results?.landing_version,
  landing_views: row.results?.landing_views, cta_clicks: row.results?.cta_clicks, leads_saved: row.results?.leads_saved,
  by_version: row.results?.by_version, by_version_truncated: row.results?.by_version_truncated, source: row.report_ref, read_at: row.results?.read_at, recorded_at: row.recorded_at, recorded_by: row.recorded_by });

// Pair -------------------------------------------------------------------------------------------------------------

function pairPlan(canonical, binding, principal) {
  if (new URL(canonical.landing.url).origin !== new URL(binding.baseUrl).origin) invalidInput('landing.url', 'landing must be on the client site');
  canonical.creative.files.forEach((file, i) => {
    if (file.path !== creativePath(binding.clientId, canonical.creative.id, file.sha256)) invalidInput(`creative.files[${i}].path`, 'expected <client>/<creative_id>/<sha256>.png');
  });
  return planPair({ ...where(binding), hypothesis: canonical.hypothesis, landing: canonical.landing, creative: canonical.creative, recorded_by: principal });
}

// createPair refuses an unrecorded hypothesis too; checking here refuses it before an intent and before dispatch.
async function assertHypothesis(bundleStore, binding, hypothesis) {
  if (!await store(() => bundleStore.findHypothesis(where(binding), hypothesis)))
    throw new CoreError('not_found', 'Hypothesis not recorded for this client; create it with bundle.hypothesis.create', 'hypothesis');
}

// The stored pair is the truth: same content returns its link, different content under the same id is a conflict.
async function storedPair(bundleStore, binding, row) {
  const existing = await store(() => bundleStore.findPair(where(binding), row.pair_id));
  if (existing && !samePair(existing, row)) throw new CoreError('conflict', 'Pair already stored with different content', 'hypothesis');
  return existing;
}

export async function proposePair(args, identity, binding, ports, signal) {
  validateSchema(args, pairInput);
  const canonical = normalize(omit(args, ['idempotency_key', 'business_task_id']));
  const row = pairPlan(canonical, binding, identity.principal);
  await assertHypothesis(ports.bundles.store, binding, canonical.hypothesis);
  const existing = await storedPair(ports.bundles.store, binding, row);
  if (existing) row.link = existing.link;
  row.link = (await linkIssuer(ports.publisher, binding))(row.link);
  const fields = [
    { label: 'Hypothesis', value: canonical.hypothesis, kind: 'identifier' },
    { label: 'Landing', value: `${canonical.landing.url}\n${canonical.landing.version}`, kind: 'multiline' },
    { label: 'Creative', value: [canonical.creative.id, ...canonical.creative.files.map(f => `${f.path} ${f.sha256}`)].join('\n'), kind: 'multiline' },
    { label: 'Ad link', value: row.link, kind: 'text' },
  ];
  const { intent_id, status } = await submit(ports, intent('bundle.pair.create', 'Save landing and creative pair', canonical, fields, identity, binding, args), signal);
  return { intent_id, status, pair_id: row.pair_id, link: row.link };
}

export async function preparePair(args, binding, claims, ports) {
  validateSchema({ ...args, idempotency_key: claims.idk }, pairInput);
  const row = pairPlan(structuredClone(args), binding, claims.req);
  await assertHypothesis(ports.bundles.store, binding, row.hypothesis);
  await storedPair(ports.bundles.store, binding, row);
  return async () => (await createPair(ports.bundles.store, row)).pair_id;
}

// Run --------------------------------------------------------------------------------------------------------------

function runPlan(canonical, binding, principal, idempotency_key) {
  if (canonical.results !== undefined && canonicalize(canonical.results).length > MAX_RESULTS_CHARS) invalidInput('results', 'results exceed 16384 characters');
  return planRun({ ...where(binding), pair_id: canonical.pair_id, run: canonical.run, platform: canonical.platform, ad_ref: canonical.ad_ref,
    from: canonical.from, to: canonical.to, results: canonical.results, report_ref: canonical.report_ref, idempotency_key, recorded_by: principal });
}

async function assertRunTarget(bundleStore, binding, canonical) {
  const scope = where(binding);
  if (!await store(() => bundleStore.findPair(scope, canonical.pair_id))) throw new CoreError('not_found', 'Pair not found', 'pair_id');
  if (canonical.run !== undefined && !(await store(() => bundleStore.list(scope)))
    .some(r => r.kind === 'run' && r.pair_id === canonical.pair_id && r.run_id === canonical.run)) throw new CoreError('not_found', 'Run not found', 'run');
}

export async function proposeRun(args, identity, binding, ports, signal) {
  validateSchema(args, runInput);
  const canonical = normalize({ platform: 'meta', ...omit(args, ['idempotency_key', 'business_task_id']) });
  const row = runPlan(canonical, binding, identity.principal, args.idempotency_key);
  await assertRunTarget(ports.bundles.store, binding, canonical);
  const fields = [
    { label: 'Pair', value: row.pair_id, kind: 'identifier' },
    { label: 'Run', value: row.run_id, kind: 'identifier' },
    ...['platform', 'ad_ref', 'from', 'to', 'report_ref'].filter(k => canonical[k] !== undefined).map(k => ({ label: k, value: canonical[k], kind: 'text' })),
    ...(canonical.results === undefined ? [] : [{ label: 'Results', value: canonicalize(canonical.results), kind: 'multiline' }]),
  ];
  const { intent_id, status } = await submit(ports, intent('bundle.run.add', 'Record an ad run', canonical, fields, identity, binding, args), signal);
  return { intent_id, status, pair_id: row.pair_id, run_id: row.run_id };
}

export async function prepareRun(args, binding, claims, ports) {
  validateSchema({ ...args, idempotency_key: claims.idk }, runInput);
  const row = runPlan(args, binding, claims.req, claims.idk);
  await assertRunTarget(ports.bundles.store, binding, args);
  return async () => (await addRun(ports.bundles.store, { ...where(binding), pair_id: row.pair_id, run: args.run, platform: row.platform,
    ad_ref: args.ad_ref, from: args.from, to: args.to, results: args.results, report_ref: args.report_ref, idempotency_key: claims.idk, recorded_by: claims.req })).run_id;
}

// Metrics ----------------------------------------------------------------------------------------------------------
// The agent names a pair and a period; the engine reads the numbers from PostHog at execution, before dispatch,
// and stores them with the exact query and a PostHog link. No argument carries a number.

function metricsSource(bundles, binding) {
  const projectId = bundles.metrics?.project(binding.clientId);
  if (!projectId) throw new CoreError('effect_disabled', 'PostHog metrics are not configured for this client');
  return projectId;
}

function metricsPeriod(args) {
  try { checkMetricsPeriod({ from: args.from, to: args.to, today: new Date().toISOString().slice(0, 10) }); }
  catch (error) { throw new CoreError('invalid_input', error.message, 'to'); }
}

async function metricsRows(bundleStore, binding, args) {
  const rows = await store(() => bundleStore.list(where(binding)));
  if (!rows.some(r => r.kind === 'pair' && r.pair_id === args.pair_id)) throw new CoreError('not_found', 'Pair not found', 'pair_id');
  if (args.run !== undefined && !rows.some(r => r.kind === 'run' && r.pair_id === args.pair_id && r.run_id === args.run))
    throw new CoreError('not_found', 'Run not found', 'run');
  return rows;
}

export async function proposeMetrics(args, identity, binding, ports, signal) {
  validateSchema(args, metricsInput);
  const canonical = normalize(omit(args, ['idempotency_key', 'business_task_id']));
  const projectId = metricsSource(ports.bundles, binding);
  metricsPeriod(canonical);
  await metricsRows(ports.bundles.store, binding, canonical);
  const query = pairMetricsQuery({ clientId: binding.clientId, ...canonical });
  const source = pairMetricsLink(projectId, query);
  const fields = [
    { label: 'Pair', value: canonical.pair_id, kind: 'identifier' },
    ...(canonical.run === undefined ? [] : [{ label: 'Run', value: canonical.run, kind: 'identifier' }]),
    { label: 'Period (UTC)', value: `${canonical.from} .. ${canonical.to}`, kind: 'text' },
    { label: 'Source', value: `PostHog project ${projectId}, read by the engine at execution`, kind: 'text' },
    { label: 'Query', value: query, kind: 'multiline' },
  ];
  const { intent_id, status } = await submit(ports, intent('bundle.metrics.record', 'Record PostHog metrics of a pair', canonical, fields, identity, binding, args), signal);
  return { intent_id, status, pair_id: canonical.pair_id, ...(canonical.run === undefined ? {} : { run: canonical.run }), from: canonical.from, to: canonical.to, source };
}

// Hub keeps idempotency keys per requester, so a journal write never stores the agent's key: it stores
// <prefix>:sha256(tool, tenant, requester, client, company, agent key). Another requester's operation never matches,
// and the stored value always fits the table's key format. A stored row under this key is a replay only when it holds
// the same operation; anything else is a conflict before dispatch.
const operationKey = (prefix, tool) => ({ tenant, requester, client, company, idempotency_key }) => `${prefix}:`
  + createHash('sha256').update(JSON.stringify([tool, tenant, requester, client, company, idempotency_key])).digest('hex');
export const metricsOperationKey = operationKey('metrics', 'bundle.metrics.record');
export const hypothesisOperationKey = operationKey('hypothesis', 'bundle.hypothesis.create');
export const statusOperationKey = operationKey('hypothesis_status', 'bundle.hypothesis.update_status');
const keyOf = (make, binding, claims) => make({ tenant: claims.ten, requester: claims.req, ...where(binding), idempotency_key: claims.idk });

// The row this operation key already wrote, or null. The unique index spans every row kind of a client and company,
// so a row of any other kind or operation under the key is a conflict before dispatch.
function sameKey(rows, kind, key, same) {
  const existing = rows.find(r => r.idempotency_key === key);
  if (existing && (existing.kind !== kind || !same(existing))) throw new CoreError('conflict', 'Idempotency key already used for another operation', 'idempotency_key');
  return existing ?? null;
}
const replayed = async (bundleStore, binding, kind, key, same) => sameKey(await store(() => bundleStore.list(where(binding))), kind, key, same);

export async function prepareMetrics(args, binding, claims, ports) {
  validateSchema({ ...args, idempotency_key: claims.idk }, metricsInput);
  metricsSource(ports.bundles, binding);
  metricsPeriod(args);
  const rows = await metricsRows(ports.bundles.store, binding, args);
  const ref = row => `${row.pair_id}:${row.period_from}..${row.period_to}`;
  const key = keyOf(metricsOperationKey, binding, claims);
  // Only the same operation is a replay: same requester, client, pair, period and run. It returns the stored entry
  // without a new read; anything else under this key is a conflict, refused before dispatch.
  const existing = sameKey(rows, 'metrics', key, row => row.recorded_by === claims.req && row.pair_id === args.pair_id
    && row.period_from === args.from && row.period_to === args.to && (row.run_id ?? undefined) === args.run);
  if (existing) return async () => ref(existing);
  // Every value the table constrains is checked here, before the PostHog read and before dispatch.
  checkMetricsRow({ ...where(binding), pair_id: args.pair_id, run: args.run, idempotency_key: key, recorded_by: claims.req });
  const reading = await ports.bundles.metrics.read({ clientId: binding.clientId, pair_id: args.pair_id, from: args.from, to: args.to });
  const pair = rows.find(r => r.kind === 'pair' && r.pair_id === args.pair_id);
  const row = planMetrics({ ...where(binding), pair_id: args.pair_id, run: args.run, from: args.from, to: args.to, reading, idempotency_key: key, recorded_by: claims.req,
    hypothesis: pair.hypothesis, landing_version: pair.landing?.version });
  return async () => ref(await ports.bundles.store.insert(row));
}

// Hypothesis -------------------------------------------------------------------------------------------------------

export async function listHypotheses(args, binding, { store: bundleStore }) {
  validateSchema(args, hypothesesInput);
  const all = summarizeHypotheses(await store(() => bundleStore.list(where(binding))))
    .filter(h => args.status === undefined || h.status === args.status);
  const hypotheses = all.slice(0, args.limit ?? 50).map(h => defined({ hypothesis: h.hypothesis, statement: h.statement, target_metric: h.target_metric,
    expected_change: h.expected_change, status: h.status, pair_ids: h.pair_ids, created_at: h.created_at, created_by: h.created_by,
    recorded_at: h.recorded_at, recorded_by: h.recorded_by }));
  while (hypotheses.length && Buffer.byteLength(JSON.stringify(hypotheses)) > 120000) hypotheses.pop();
  return { hypotheses, truncated: hypotheses.length < all.length };
}

async function assertNewHypothesis(bundleStore, binding, hypothesis) {
  if (await store(() => bundleStore.findHypothesis(where(binding), hypothesis))) throw new CoreError('conflict', 'Hypothesis already recorded', 'hypothesis');
}

export async function proposeHypothesis(args, identity, binding, ports, signal) {
  validateSchema(args, hypothesisInput);
  const canonical = normalize(omit(args, ['idempotency_key', 'business_task_id']));
  planHypothesis({ ...where(binding), ...canonical, recorded_by: identity.principal });
  await assertNewHypothesis(ports.bundles.store, binding, canonical.hypothesis);
  const fields = [
    { label: 'Hypothesis', value: canonical.hypothesis, kind: 'identifier' },
    { label: 'Statement', value: canonical.statement, kind: 'multiline' },
    { label: 'Target metric', value: canonical.target_metric, kind: 'text' },
    { label: 'Expected change', value: canonical.expected_change, kind: 'text' },
  ];
  const { intent_id, status } = await submit(ports, intent('bundle.hypothesis.create', 'Record a hypothesis', canonical, fields, identity, binding, args), signal);
  return { intent_id, status, hypothesis: canonical.hypothesis, hypothesis_status: 'draft' };
}

export async function prepareHypothesis(args, binding, claims, ports) {
  validateSchema({ ...args, idempotency_key: claims.idk }, hypothesisInput);
  const input = { ...where(binding), ...args, recorded_by: claims.req, idempotency_key: keyOf(hypothesisOperationKey, binding, claims) };
  planHypothesis(input);
  const done = await replayed(ports.bundles.store, binding, 'hypothesis', input.idempotency_key, row => row.recorded_by === claims.req
    && row.status === 'draft' && ['hypothesis', 'statement', 'target_metric', 'expected_change'].every(k => row[k] === args[k]));
  if (done) return async () => done.hypothesis;
  await assertNewHypothesis(ports.bundles.store, binding, args.hypothesis);
  return async () => (await createHypothesis(ports.bundles.store, input)).hypothesis;
}

async function currentHypothesis(bundleStore, binding, hypothesis) {
  const current = await store(() => bundleStore.findHypothesis(where(binding), hypothesis));
  if (!current) throw new CoreError('not_found', 'Hypothesis not found', 'hypothesis');
  return current;
}

// A status the current record cannot move to is refused at propose and again before dispatch.
const checkStatus = (current, status, recorded_by) => {
  try { return planStatus(current, { status, recorded_by }); } catch (error) { throw new CoreError(error.code, 'Status change not allowed from ' + current.status, 'status'); }
};

export async function proposeStatus(args, identity, binding, ports, signal) {
  validateSchema(args, statusInput);
  const canonical = normalize(omit(args, ['idempotency_key', 'business_task_id']));
  const current = await currentHypothesis(ports.bundles.store, binding, canonical.hypothesis);
  checkStatus(current, canonical.status, identity.principal);
  const fields = [
    { label: 'Hypothesis', value: canonical.hypothesis, kind: 'identifier' },
    { label: 'Status', value: `${current.status} → ${canonical.status}`, kind: 'text' },
  ];
  const { intent_id, status } = await submit(ports, intent('bundle.hypothesis.update_status', 'Change hypothesis status', canonical, fields, identity, binding, args), signal);
  return { intent_id, status, hypothesis: canonical.hypothesis, hypothesis_status: canonical.status };
}

export async function prepareStatus(args, binding, claims, ports) {
  validateSchema({ ...args, idempotency_key: claims.idk }, statusInput);
  const key = keyOf(statusOperationKey, binding, claims);
  const done = await replayed(ports.bundles.store, binding, 'hypothesis', key,
    row => row.recorded_by === claims.req && row.hypothesis === args.hypothesis && row.status === args.status);
  if (done) return async () => `${done.hypothesis}:${done.status}`;
  checkStatus(await currentHypothesis(ports.bundles.store, binding, args.hypothesis), args.status, claims.req);
  return async () => {
    const row = await updateHypothesisStatus(ports.bundles.store, { ...where(binding), hypothesis: args.hypothesis, status: args.status, recorded_by: claims.req, idempotency_key: key });
    return `${row.hypothesis}:${row.status}`;
  };
}

// Shared execution: grants and target are rechecked, all validation and rendering happen before dispatch,
// and any failure after dispatch is reported as unknown without retry.
export async function executeEffect(body, claims, access, ports, prepare) {
  const identity = { tenant_id: claims.ten, principal: claims.req };
  // recorded_by is the requester; the table holds 1-120 characters, so a longer principal is refused before dispatch.
  if (typeof claims.req !== 'string' || claims.req.length < 1 || claims.req.length > 120) throw new CoreError('invalid_input', 'Requester id too long for the journal');
  const binding = await access.resolve(identity, body.args.client_ref, 'propose');
  if (binding.connectionId !== claims.con || binding.resourceId !== claims.res) throw new CoreError('permission_denied', 'Target mismatch');
  const effect = await prepare(body.args, binding, claims, ports);
  await access.resolve(identity, body.args.client_ref, 'propose');
  await ports.intentStore.dispatch(body.execution_id, body.execution_token);
  try {
    const effect_ref = await effect();
    return { operation_id: body.intent_id, status: 'succeeded', reconciliation_required: false, effect_ref };
  } catch {
    return { operation_id: body.intent_id, status: 'outcome_unknown', reconciliation_required: true };
  }
}

export const BUNDLE_EFFECTS = {
  'bundle.pair.execute': { tool: 'bundle.pair.create', prepare: preparePair },
  'bundle.run.execute': { tool: 'bundle.run.add', prepare: prepareRun },
  'bundle.hypothesis.execute': { tool: 'bundle.hypothesis.create', prepare: prepareHypothesis },
  'bundle.hypothesis_status.execute': { tool: 'bundle.hypothesis.update_status', prepare: prepareStatus },
  'bundle.metrics.execute': { tool: 'bundle.metrics.record', prepare: prepareMetrics },
};
