// MCP adapter for bundles and creatives: validates, builds intents and runs approved effects. Core logic lives in
// src/bundles.mjs and src/creatives.mjs; storage, rendering and approval are ports.
import { CoreError, invalidInput } from '../core/errors.mjs';
import { canonicalHash, canonicalize, normalize } from '../core/canonical.mjs';
import { validateSchema } from '../core/schema.mjs';
import { addRun, createPair, planPair, planRun, samePair, summarize } from '../bundles.mjs';
import { creativeBrand, creativeId, creativeInput, creativePath, renderCreative } from '../creatives.mjs';
import listInput from '../../schemas/bundle-pairs-list.input.json' with { type: 'json' };
import pairInput from '../../schemas/bundle-pair-create.input.json' with { type: 'json' };
import runInput from '../../schemas/bundle-run-add.input.json' with { type: 'json' };
import creativeSchema from '../../schemas/creative-image-render.input.json' with { type: 'json' };

const VERSION = '1.0.0';
const MAX_RESULTS_CHARS = 16384;
const where = binding => ({ client: binding.clientId, company: binding.bundleCompany ?? binding.clientId });
const omit = (value, keys) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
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

export async function listPairs(args, binding, { store: bundleStore }) {
  validateSchema(args, listInput);
  const rows = await store(() => bundleStore.list(where(binding)));
  const all = summarize(rows).reverse();
  const pairs = all.slice(0, args.limit ?? 50).map(pair => ({
    ...defined({ pair_id: pair.pair_id, hypothesis: pair.hypothesis, link: pair.link, landing: pair.landing, creative: pair.creative,
      recorded_at: pair.recorded_at, recorded_by: pair.recorded_by }),
    runs: pair.runs.map(run => defined({ run_id: run.run_id, platform: run.platform, ad_ref: run.ad_ref, period_from: run.period_from,
      period_to: run.period_to, results: run.results, report_ref: run.report_ref, recorded_at: run.recorded_at, recorded_by: run.recorded_by })),
  }));
  while (pairs.length && Buffer.byteLength(JSON.stringify(pairs)) > 120000) pairs.pop();
  return { pairs, truncated: pairs.length < all.length };
}

// Pair -------------------------------------------------------------------------------------------------------------

function pairPlan(canonical, binding, principal) {
  if (new URL(canonical.landing.url).origin !== new URL(binding.baseUrl).origin) invalidInput('landing.url', 'landing must be on the client site');
  canonical.creative.files.forEach((file, i) => {
    if (file.path !== creativePath(binding.clientId, canonical.creative.id, file.sha256)) invalidInput(`creative.files[${i}].path`, 'expected <client>/<creative_id>/<sha256>.png');
  });
  return planPair({ ...where(binding), hypothesis: canonical.hypothesis, landing: canonical.landing, creative: canonical.creative, recorded_by: principal });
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
  const existing = await storedPair(ports.bundles.store, binding, row);
  if (existing) row.link = existing.link;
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

// Creative ---------------------------------------------------------------------------------------------------------

async function renderFor(input, snapshot, ports, signal) {
  const brand = await creativeBrand(snapshot);
  signal?.throwIfAborted();
  return renderCreative(input, { renderer: ports.bundles.renderer, brand });
}

export async function proposeCreative(args, identity, binding, ports, signal) {
  validateSchema(args, creativeSchema);
  const input = creativeInput(args);
  const query = { tenant: identity.tenant_id, clientId: binding.clientId };
  const version = args.profile_version ?? await ports.profileSource.latest(query);
  signal?.throwIfAborted();
  const snapshot = await ports.profileSource.get({ ...query, version });
  signal?.throwIfAborted();
  const { png, sha256 } = await renderFor(input, snapshot, ports, signal);
  const creative_id = creativeId(input);
  const path = creativePath(binding.clientId, creative_id, sha256);
  const canonical = normalize({ client_ref: args.client_ref, ...input, creative_id, sha256, profile_version: version, profile_checksum: snapshot.checksum });
  const fields = [
    { label: 'Headline', value: input.headline, kind: 'multiline' },
    ...(input.subline ? [{ label: 'Subline', value: input.subline, kind: 'text' }] : []),
    ...(input.cta ? [{ label: 'Button', value: input.cta, kind: 'text' }] : []),
    { label: 'Style', value: input.style, kind: 'identifier' },
    { label: 'File', value: path, kind: 'identifier' },
  ];
  const value = intent('creative.image.render', 'Render and store an ad creative', canonical, fields, identity, binding, args);
  value.preview.attachments = [{ name: `${creative_id}.png`, sha256, size_bytes: png.length, mime: 'image/png' }];
  const { intent_id, status } = await submit(ports, value, signal);
  return { intent_id, status, creative_id, files: [{ path, sha256 }] };
}

// Execution re-renders from the pinned profile; Chromium output is deterministic, and any drift refuses before the effect.
export async function prepareCreative(args, binding, claims, ports) {
  const { creative_id, sha256, profile_version, profile_checksum, ...rest } = args;
  validateSchema({ ...rest, profile_version, idempotency_key: claims.idk }, creativeSchema);
  const input = creativeInput(rest);
  if (creative_id !== creativeId(input) || !/^[a-f0-9]{64}$/.test(sha256 ?? '') || !/^[a-f0-9]{64}$/.test(profile_checksum ?? ''))
    throw new CoreError('invalid_input', 'Invalid creative arguments');
  const snapshot = await ports.profileSource.get({ tenant: claims.ten, clientId: binding.clientId, version: profile_version, pinnedChecksum: profile_checksum });
  if (snapshot.checksum !== profile_checksum) throw new CoreError('conflict', 'Profile checksum changed');
  const rendered = await renderFor(input, snapshot, ports);
  if (rendered.sha256 !== sha256) throw new CoreError('conflict', 'Creative render changed');
  const path = creativePath(binding.clientId, creative_id, sha256);
  return async () => { await ports.bundles.storage.put(path, rendered.png); return path; };
}

// Shared execution: grants and target are rechecked, all validation and rendering happen before dispatch,
// and any failure after dispatch is reported as unknown without retry.
export async function executeEffect(body, claims, access, ports, prepare) {
  const identity = { tenant_id: claims.ten, principal: claims.req };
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
  'creative.image.execute': { tool: 'creative.image.render', prepare: prepareCreative },
};
