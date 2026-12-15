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
import catalogInput from '../../schemas/landing-catalog.input.json' with { type: 'json' };
import catalogOutput from '../../schemas/landing-catalog.output.json' with { type: 'json' };
import publishInput from '../../schemas/landing-publish.input.json' with { type: 'json' };
import publishOutput from '../../schemas/landing-publish.output.json' with { type: 'json' };

const tools = [
  { name: 'landing.catalog.list', description: 'List the block catalogue available to a granted client.', inputSchema: catalogInput, outputSchema: catalogOutput, annotations: { readOnlyHint: true } },
  { name: 'landing.page.propose_publish', description: 'Validate landing pages and create a publication intent for approval.', inputSchema: publishInput, outputSchema: publishOutput, annotations: { readOnlyHint: false, destructiveHint: false } },
];
const discovery = new Set(['initialize', 'notifications/initialized', 'ping', 'tools/list']);
const executePath = '/internal/v1/execute/landing.page.execute';
const reconcilePath = '/internal/v1/reconcile/landing.page.execute';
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

export function createLandingServer({ credentials, access, profileSource, catalogue, analytics, intentStore, publisher, identities, readiness }) {
  if (!credentials || !access || !profileSource || !catalogue || !intentStore || !publisher || !readiness?.backend || !readiness?.approval) throw new Error('All engine ports and readiness probes are required');
  const ports = { profileSource, catalogue, analytics, intentStore, publisher, identities };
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
      if (req.method === 'POST' && [executePath, reconcilePath].includes(req.url)) {
        const service = await credentials.service(req.headers.authorization);
        const body = await readBody(req);
        const claims = req.url === executePath ? await credentials.execution(body, service) : null;
        const allowed = req.url === executePath ? ['intent_id', 'execution_id', 'execution_token', 'args'] : ['intent_id', 'execution_id', 'idempotency_key', 'provider_operation_id'];
        if (!body || Array.isArray(body) || !uuid.test(body.intent_id) || !uuid.test(body.execution_id) || Object.keys(body).some(k => !allowed.includes(k))
          || (!claims && (typeof body.idempotency_key !== 'string' || body.idempotency_key.length < 8 || body.idempotency_key.length > 256
            || (body.provider_operation_id !== undefined && (typeof body.provider_operation_id !== 'string' || body.provider_operation_id.length > 256))))) {
          return json(res, 422, safeError({ code: 'invalid_input' }));
        }
        const result = claims ? await execute(body, claims, access, ports) : await reconcile(body, publisher);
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
            const binding = await access.resolve(identity, args.client_ref, name === 'landing.catalog.list' ? 'read' : 'propose');
            controller.signal.throwIfAborted();
            let result;
            if (name === 'landing.catalog.list') {
              validateSchema(args, catalogInput);
              result = await catalogueMetadata(catalogue);
            } else result = await propose(args, identity, binding, ports, controller.signal);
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
