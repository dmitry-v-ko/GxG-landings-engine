import { createServer } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { parseCanonicalJSON } from '../core/canonical.mjs';
import { validateSchema } from '../core/schema.mjs';
import { CoreError } from '../core/errors.mjs';
import { AuthenticationError } from '../adapters/hub/credentials.mjs';
import { safeError, toolResult } from './errors.mjs';
import { propose, execute, reconcile, catalogueMetadata } from './publication.mjs';
import { BUNDLE_EFFECTS, executeEffect, listHypotheses, listPairs, proposeHypothesis, proposeMetrics, proposePair, proposeRun, proposeStatus } from './bundles.mjs';
import catalogInput from '../../schemas/landing-catalog.input.json' with { type: 'json' };
import catalogOutput from '../../schemas/landing-catalog.output.json' with { type: 'json' };
import publishInput from '../../schemas/landing-publish.input.json' with { type: 'json' };
import publishedSearchInput from '../../schemas/landing-published-search.input.json' with { type: 'json' };
import publishedSearchOutput from '../../schemas/landing-published-search.output.json' with { type: 'json' };
import publishOutput from '../../schemas/landing-publish.output.json' with { type: 'json' };
import pairsInput from '../../schemas/bundle-pairs-list.input.json' with { type: 'json' };
import pairsOutput from '../../schemas/bundle-pairs-list.output.json' with { type: 'json' };
import pairInput from '../../schemas/bundle-pair-create.input.json' with { type: 'json' };
import pairOutput from '../../schemas/bundle-pair-create.output.json' with { type: 'json' };
import runInput from '../../schemas/bundle-run-add.input.json' with { type: 'json' };
import runOutput from '../../schemas/bundle-run-add.output.json' with { type: 'json' };
import hypothesesInput from '../../schemas/bundle-hypotheses-list.input.json' with { type: 'json' };
import hypothesesOutput from '../../schemas/bundle-hypotheses-list.output.json' with { type: 'json' };
import hypothesisInput from '../../schemas/bundle-hypothesis-create.input.json' with { type: 'json' };
import hypothesisOutput from '../../schemas/bundle-hypothesis-create.output.json' with { type: 'json' };
import statusInput from '../../schemas/bundle-hypothesis-update-status.input.json' with { type: 'json' };
import statusOutput from '../../schemas/bundle-hypothesis-update-status.output.json' with { type: 'json' };
import metricsInput from '../../schemas/bundle-metrics-record.input.json' with { type: 'json' };
import metricsOutput from '../../schemas/bundle-metrics-record.output.json' with { type: 'json' };

const write = { readOnlyHint: false, destructiveHint: false };
const landingTools = [
  { name: 'landing.catalog.list', description: 'List the block catalogue available to a granted client.', inputSchema: catalogInput, outputSchema: catalogOutput, annotations: { readOnlyHint: true } },
  { name: 'landing.page.propose_publish', description: 'Validate landing pages and create a publication intent for approval.', inputSchema: publishInput, outputSchema: publishOutput, annotations: write },
  { name: 'landing.published.search', description: 'Find live landing links for a granted client, newest publication first. Omit query and set limit to 1 to find the latest, even with no creative pair.', inputSchema: publishedSearchInput, outputSchema: publishedSearchOutput, annotations: { readOnlyHint: true } },
];
const bundleTools = [
  { name: 'bundle.pairs.list', description: 'List landing and creative pairs with their latest ad run results for a granted client, newest first.', inputSchema: pairsInput, outputSchema: pairsOutput, annotations: { readOnlyHint: true } },
  { name: 'bundle.hypotheses.list', description: 'List the hypotheses journal of a granted client: current status, target metric, expected change and the pairs that test each hypothesis, newest first.', inputSchema: hypothesesInput, outputSchema: hypothesesOutput, annotations: { readOnlyHint: true } },
  { name: 'bundle.hypothesis.create', description: 'Record a new hypothesis of a client as a draft: key (later the pair utm_campaign), statement, target metric and expected change. Executes after the intent is approved.', inputSchema: hypothesisInput, outputSchema: hypothesisOutput, annotations: write },
  { name: 'bundle.hypothesis.update_status', description: 'Move a hypothesis forward: draft to running or rejected, running to confirmed or rejected. Executes after the intent is approved.', inputSchema: statusInput, outputSchema: statusOutput, annotations: write },
  { name: 'bundle.pair.create', description: 'Save one landing version and one creative version as a pair for a recorded hypothesis; returns the pair id and the ad link with UTM tags. Executes after the intent is approved.', inputSchema: pairInput, outputSchema: pairOutput, annotations: write },
  { name: 'bundle.run.add', description: 'Record one ad launch of a pair, or correct a run with results and a report link. Executes after the intent is approved.', inputSchema: runInput, outputSchema: runOutput, annotations: write },
  { name: 'bundle.metrics.record', description: 'Record landing views, CTA clicks and saved leads of a pair over a period (UTC days, at most 92, not in the future), optionally for one run. The engine reads the numbers from PostHog itself and stores them with the query and a PostHog link; no number is passed in. Executes after the intent is approved.', inputSchema: metricsInput, outputSchema: metricsOutput, annotations: write },
];
const handlers = {
  'landing.catalog.list': { action: 'read', run: ({ args, ports }) => { validateSchema(args, catalogInput); return catalogueMetadata(ports.catalogue); } },
  'landing.page.propose_publish': { action: 'propose', run: ({ args, identity, binding, ports, signal }) => propose(args, identity, binding, ports, signal) },
  'landing.published.search': { action: 'read', run: ({ args, binding, ports }) => {
    validateSchema(args, publishedSearchInput);
    if (!ports.publisher.searchPublished) throw new CoreError('effect_disabled', 'Published landing search is disabled on this engine');
    const { query, limit, offset } = args;
    return ports.publisher.searchPublished({ clientId: binding.clientId, query, limit, offset });
  } },
  'bundle.pairs.list': { action: 'read', run: ({ args, binding, ports }) => listPairs(args, binding, ports.bundles) },
  'bundle.hypotheses.list': { action: 'read', run: ({ args, binding, ports }) => listHypotheses(args, binding, ports.bundles) },
  'bundle.hypothesis.create': { action: 'propose', run: ({ args, identity, binding, ports, signal }) => proposeHypothesis(args, identity, binding, ports, signal) },
  'bundle.hypothesis.update_status': { action: 'propose', run: ({ args, identity, binding, ports, signal }) => proposeStatus(args, identity, binding, ports, signal) },
  'bundle.pair.create': { action: 'propose', run: ({ args, identity, binding, ports, signal }) => proposePair(args, identity, binding, ports, signal) },
  'bundle.run.add': { action: 'propose', run: ({ args, identity, binding, ports, signal }) => proposeRun(args, identity, binding, ports, signal) },
  'bundle.metrics.record': { action: 'propose', run: ({ args, identity, binding, ports, signal }) => proposeMetrics(args, identity, binding, ports, signal) },
};
const discovery = new Set(['initialize', 'notifications/initialized', 'ping', 'tools/list']);
const effectPath = /^\/internal\/v1\/(execute|reconcile)\/([a-z][a-z0-9_.]*)$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unauthenticated = () => { throw new AuthenticationError(); };

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1048576) unauthenticated();
    chunks.push(chunk);
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    parseCanonicalJSON(text); // Reject ambiguous numbers and duplicate keys; preserve original strings for SEC-03.
    return JSON.parse(text);
  } catch { unauthenticated(); }
}

function json(res, status, value) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

// bundles = {store, metrics?} is optional; without it the bundle tools are not published. Without metrics (the PostHog
// reader) bundle.metrics.record refuses with effect_disabled.
export function createLandingServer({ credentials, access, profileSource, catalogue, analytics, intentStore, publisher, identities, bundles, waitlist, readiness }) {
  if (!credentials || !access || !profileSource || !catalogue || !intentStore || !publisher || !readiness?.backend || !readiness?.approval) throw new Error('All engine ports and readiness probes are required');
  if (bundles && (!bundles.store?.list || !bundles.store?.findPair || !bundles.store?.findHypothesis || !bundles.store?.insert)) throw new Error('Bundle store is required');
  if (bundles?.metrics && (!bundles.metrics.project || !bundles.metrics.read)) throw new Error('Bundle metrics reader is incomplete');
  const ports = { profileSource, catalogue, analytics, intentStore, publisher, identities, bundles, waitlist };
  const tools = bundles ? [...landingTools, ...bundleTools] : landingTools;
  const effects = {
    'landing.page.execute': { tool: 'landing.page.propose_publish', execute: (body, claims) => execute(body, claims, access, ports), reconcile: body => reconcile(body, publisher) },
    ...(bundles ? Object.fromEntries(Object.entries(BUNDLE_EFFECTS).map(([path, effect]) => [path, { tool: effect.tool,
      execute: (body, claims) => executeEffect(body, claims, access, ports, effect.prepare),
      // Rows carry no intent id, so a lost outcome cannot be proven either way; a human resolves it.
      reconcile: body => ({ intent_id: body.intent_id, execution_id: body.execution_id, finding: 'unknown' }) }])) : {}),
  };
  const server = createServer(async (req, res) => {
    try {
      // Exact paths and verbs: aliases, queries, batches and unlisted methods fail closed.
      if (req.method === 'GET' && req.url === '/healthz') return json(res, 200, { healthy: true });
      for (const name of ['authorization', 'x-gxg-identity']) {
        if (req.rawHeaders.filter((header, index) => index % 2 === 0 && header.toLowerCase() === name).length > 1) unauthenticated();
      }
      if (req.method === 'GET' && req.url === '/readyz') {
        credentials.gateway(req.headers.authorization);
        const probes = await Promise.allSettled([access.ready(), readiness.backend(), readiness.approval(), credentials.ready()]);
        const ready = probes.every(p => p.status === 'fulfilled' && p.value === true);
        return json(res, ready ? 200 : 503, { ready });
      }
      const [, phase, via] = effectPath.exec(req.url) ?? [];
      if (req.method === 'POST' && phase && Object.hasOwn(effects, via)) {
        const effect = effects[via];
        const service = await credentials.service(req.headers.authorization);
        const body = await readBody(req);
        const claims = phase === 'execute' ? await credentials.execution(body, service, effect.tool) : null;
        const allowed = claims ? ['intent_id', 'execution_id', 'execution_token', 'args'] : ['intent_id', 'execution_id', 'idempotency_key', 'provider_operation_id'];
        if (!body || Array.isArray(body) || !uuid.test(body.intent_id) || !uuid.test(body.execution_id) || Object.keys(body).some(k => !allowed.includes(k))
          || (!claims && (typeof body.idempotency_key !== 'string' || body.idempotency_key.length < 8 || body.idempotency_key.length > 256
            || (body.provider_operation_id !== undefined && (typeof body.provider_operation_id !== 'string' || body.provider_operation_id.length > 256))))) {
          return json(res, 422, safeError({ code: 'invalid_input' }));
        }
        const result = claims ? await effect.execute(body, claims) : await effect.reconcile(body);
        return json(res, 200, result);
      }
      if (req.method !== 'POST' || req.url !== '/mcp') unauthenticated();
      credentials.gateway(req.headers.authorization);
      const body = await readBody(req);
      if (!body || Array.isArray(body) || typeof body !== 'object') unauthenticated();
      let identity;
      if (body.method === 'tools/call') {
        const args = body.params?.arguments;
        if (!args || typeof args !== 'object' || Array.isArray(args) || typeof body.params?.name !== 'string') unauthenticated();
        identity = await credentials.identity(req.headers['x-gxg-identity'], body.params.name, args);
      } else if (!discovery.has(body.method)) unauthenticated();
      const mcp = new Server({ name: 'landing-engine', version: '1.0.0' }, { capabilities: { tools: {} } });
      mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
      mcp.setRequestHandler(CallToolRequestSchema, async request => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new CoreError('temporarily_unavailable', 'Tool deadline exceeded')), 19000);
        const deadline = new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }));
        try {
          return await Promise.race([deadline, (async () => {
            const { name, arguments: args } = request.params;
            if (!tools.some(tool => tool.name === name)) throw new CoreError('not_found', 'Unknown tool');
            const handler = handlers[name];
            const binding = await access.resolve(identity, args.client_ref, handler.action);
            controller.signal.throwIfAborted();
            const result = await handler.run({ args, identity, binding, ports, signal: controller.signal });
            if (Buffer.byteLength(JSON.stringify(result)) > 131072) throw new CoreError('internal_error', 'Response too large');
            return toolResult(result);
          })()]);
        } catch (error) { return toolResult(safeError(error), true); }
        finally { clearTimeout(timer); }
      });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.once('close', () => { void mcp.close().catch(() => {}); });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      const status = error instanceof AuthenticationError ? error.status : ({ conflict: 409, effect_disabled: 423, invalid_input: 422, not_found: 404, resource_forbidden: 403, permission_denied: 403, temporarily_unavailable: 503, rate_limited: 429 }[error?.code] ?? 500);
      json(res, status, safeError(error));
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return server;
}
