import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { generateKeyPairSync, sign, randomBytes, randomUUID, createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SignJWT, jwtVerify, calculateJwkThumbprint } from 'jose';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fakeHub } from '../../profile/fake-hub-storage.mjs';
import { canonicalHash } from '../../../src/core/canonical.mjs';
import { identityArgsHash } from '../../../src/adapters/hub/credentials.mjs';
import { createEngine } from '../../../src/app/engine.mjs';
import { TestSandbox } from './sandbox.mjs';

export const tenant = 't-pilot';
export const principal = 'agent:t-pilot:stand';
export const resource = 'landing:landing-pilot/client/reverse';
export const site = 'https://reverse.example.test';
const tool = 'landing.page.propose_publish';
const json = (res, value, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(value));
};
const bytes = async req => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return Buffer.concat(chunks); };
const pem = key => key.export({ type: key.type === 'private' ? 'pkcs8' : 'spki', format: 'pem' });

// metricsKeyMode: also configure the bundle store and the PostHog read key file with this file mode.
export async function stand(t, { profileSource = 'hub', profileDirectories, publication = true, build, metricsKeyMode } = {}) {
  const oldMode = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test';
  t.after(() => { if (oldMode === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldMode; });
  const directory = await mkdtemp(join(tmpdir(), 'landing-stand-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keys = Object.fromEntries(['identity', 'executor', 'engine', 'bundle'].map(name => [name, generateKeyPairSync('ed25519')]));
  const jwks = {};
  for (const [name, key] of Object.entries(keys)) {
    const jwk = key.publicKey.export({ format: 'jwk' });
    jwks[name] = { ...jwk, alg: 'EdDSA', kid: await calculateJwkThumbprint(jwk) };
  }
  const env = { NODE_ENV: 'test', HUB_GATEWAY_TOKEN: randomBytes(32).toString('hex'),
    HUB_AGENT_TOKEN: randomBytes(32).toString('hex'), VERCEL_TOKEN: randomBytes(32).toString('hex'),
    HUB_SERVICE_PRIVATE_KEY: pem(keys.engine.privateKey), HUB_BUNDLE_PUBLIC_KEY: pem(keys.bundle.publicKey),
    POSTHOG_PROJECT_KEY: 'phc_LocalStandCapture' };
  const rule = { id: 'landing-stand-auto', match: { tools: [tool], resources: [resource], requesters: [principal] },
    decision: 'auto_approve', limits: { max_per_hour: 2, max_per_day: 2 } };
  const bundle = { schema_version: 1, bundle_version: 'a'.repeat(40), built_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    tenants: { [tenant]: { grants: { schema_version: 1, tenant,
      connections: [{ id: 'landing-pilot', domain: 'landing', credential_ref: 'secret://stand/vercel' }],
      principals: { agents: [{ id: principal }] },
      grants: [{ id: 'stand', subjects: [principal], actions: ['read', 'propose'], resources: [resource] }],
    }, approval_policy: { tenant, schema_version: 1, rules: [rule] } } },
    platform: { schema_version: 1, services: [{ id: 'executor', kind: 'executor', tenants: [tenant], public_keys: [`ed25519:${jwks.executor.x}`] }] },
  };
  const bundleBytes = Buffer.from(JSON.stringify(bundle));
  await writeFile(join(directory, 'bundle.json'), bundleBytes);
  await writeFile(join(directory, 'bundle.sig'), JSON.stringify({ kid: 'stand', alg: 'EdDSA', sig: sign(null, bundleBytes, keys.bundle.privateKey).toString('base64url') }));
  const storage = await fakeHub(fileURLToPath(new URL('../profiles/', import.meta.url)));
  const storageClient = await storage.createMcpClient({});
  const captures = [], posthogRequests = [], failures = [], uploads = new Map(), deployedFiles = new Map(), intents = new Map(), calls = [];
  let deployment, engineBase;
  async function jwt(kind, claims = {}) {
    const now = Math.floor(Date.now() / 1000);
    const name = kind === 'identity' ? 'identity' : 'executor';
    const issuer = kind === 'identity' ? 'gxg-identity-adapter' : kind === 'execution' ? 'gxg-executor' : 'executor';
    return new SignJWT({ iss: issuer, aud: 'landing', iat: now, exp: now + 60, jti: randomUUID(), ...claims })
      .setProtectedHeader({ alg: 'EdDSA', kid: jwks[name].kid, typ: `gxg-${kind === 'execution' ? 'exec' : kind === 'service' ? 'svc' : 'identity'}+jwt` }).sign(keys[name].privateKey);
  }
  async function execute(intent) {
    intent.status = 'executing';
    const executionId = randomUUID();
    const body = { intent_id: intent.id, execution_id: executionId, args: intent.canonical_args };
    body.execution_token = await jwt('execution', { sub: intent.id, jti: executionId, ten: tenant, req: principal,
      tool: `${tool}@1.0.0`, con: intent.connection_id, res: intent.resource_id,
      ahs: intent.canonical_args_hash, idk: intent.idempotency_key });
    intent.execution = body;
    const response = await fetch(engineBase + '/internal/v1/execute/landing.page.execute', {
      method: 'POST', headers: { authorization: `Bearer ${await jwt('service')}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    intent.result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(intent.result));
    intent.status = intent.result.status;
  }
  const services = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      calls.push(`${req.method} ${url.pathname}`);
      if (url.pathname === '/jwks/identity') return json(res, { keys: [jwks.identity] });
      if (url.pathname === '/jwks/executor') return json(res, { keys: [jwks.executor] });
      if (url.pathname === '/healthz') return json(res, { healthy: true });
      if (url.pathname === '/servers/storage/mcp') {
        assert.equal(req.headers.authorization, `Bearer ${env.HUB_AGENT_TOKEN}`);
        if (req.method === 'DELETE') return res.writeHead(204).end();
        if (req.method === 'GET') return res.writeHead(405).end();
        const message = JSON.parse(await bytes(req));
        if (!('id' in message)) return res.writeHead(202).end();
        let result;
        if (message.method === 'initialize') result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake-hub-storage', version: '1' } };
        else if (message.method === 'tools/call') result = await storageClient.callTool(message.params);
        else throw new Error('Unexpected storage method');
        return json(res, { jsonrpc: '2.0', id: message.id, result });
      }
      if (url.pathname.startsWith('/tickets/')) {
        const parts = [];
        for await (const chunk of storage.readTicket({ ticket: url.pathname.slice(9) })) parts.push(chunk);
        return res.writeHead(200).end(Buffer.concat(parts));
      }
      if (url.pathname === '/v1/intents' || url.pathname.startsWith('/v1/executions/')) {
        await jwtVerify(req.headers.authorization?.slice(7), keys.engine.publicKey, { issuer: 'landing', audience: 'approval-api', typ: 'gxg-svc+jwt', algorithms: ['EdDSA'] });
        const input = JSON.parse(await bytes(req));
        if (url.pathname === '/v1/intents') {
          const identity = (await jwtVerify(input.requester.assertion, keys.identity.publicKey, { issuer: 'gxg-identity-adapter', audience: 'landing' })).payload;
          assert.equal(identity.sub, input.requester.principal);
          assert.equal(identity.tenant_id, input.requester.tenant_id);
          assert.equal(input.canonical_args_hash, canonicalHash({ tool_key: input.tool_key, tool_version: input.tool_version,
            tenant_id: tenant, connection_id: input.connection_id, resource_id: input.resource_id, args: input.canonical_args }));
          const existing = [...intents.values()].find(intent => intent.requester.tenant_id === input.requester.tenant_id
            && intent.requester.principal === input.requester.principal && intent.idempotency_key === input.idempotency_key);
          if (existing) {
            if (existing.canonical_args_hash !== input.canonical_args_hash) return json(res, { code: 'conflict' }, 409);
            return json(res, { intent_id: existing.id, status: existing.status });
          }
          const allowed = rule.match.tools.includes(input.tool_key) && rule.match.resources.includes(input.resource_id)
            && rule.match.requesters.includes(identity.sub) && intents.size < Math.min(rule.limits.max_per_hour, rule.limits.max_per_day);
          if (!allowed) return json(res, { code: 'permission_denied' }, 403);
          const id = randomUUID();
          intents.set(id, { ...input, id, status: 'approved' });
          return json(res, { intent_id: id, status: 'approved' });
        }
        const claims = (await jwtVerify(input.execution_token, keys.executor.publicKey, { issuer: 'gxg-executor', audience: 'landing', typ: 'gxg-exec+jwt' })).payload;
        const intent = intents.get(claims.sub);
        assert.equal(url.pathname, `/v1/executions/${claims.jti}/dispatch`);
        assert.equal(intent.execution.execution_token, input.execution_token);
        assert.equal(intent.dispatched, undefined);
        intent.dispatched = true;
        return json(res, { dispatch_deadline: new Date(Date.now() + 180000).toISOString() });
      }
      if (url.pathname === '/effects/status') {
        const intent = intents.get(url.searchParams.get('intent_id'));
        if (intent.status === 'approved') void execute(intent).catch(error => { failures.push(error); intent.status = 'failed'; });
        return json(res, { intent_id: intent.id, status: intent.status });
      }
      if (url.pathname.startsWith('/vercel/')) {
        assert.equal(req.headers.authorization, `Bearer ${env.VERCEL_TOKEN}`);
        assert.equal(url.searchParams.get('teamId'), 'team_Stand');
        const path = url.pathname.slice(7);
        if (path === '/v9/projects/prj_Stand') return json(res, { id: 'prj_Stand', accountId: 'team_Stand', name: 'stand', targets: deployment ? { production: deployment } : {} });
        if (path === '/v2/files') {
          const body = await bytes(req);
          const hash = createHash('sha1').update(body).digest('hex');
          assert.equal(req.headers['x-vercel-digest'], hash);
          uploads.set(hash, body);
          return json(res, {});
        }
        if (path === '/v13/deployments' && req.method === 'POST') {
          const input = JSON.parse(await bytes(req));
          assert.equal(intents.get(input.meta.gxg_intent_id).dispatched, true);
          assert.equal(input.project, 'prj_Stand');
          assert.equal(input.target, 'production');
          for (const file of input.files) { assert.ok(uploads.has(file.sha)); deployedFiles.set(file.file, uploads.get(file.sha)); }
          deployment = { id: 'dpl_Stand', projectId: input.project, meta: input.meta, target: 'production', readyState: 'READY', readySubstate: 'PROMOTED', aliasAssigned: true };
          return json(res, deployment);
        }
        if (path === '/v13/deployments/dpl_Stand') return json(res, deployment);
        if (path === '/v6/deployments') return json(res, { deployments: deployment ? [deployment] : [], pagination: { next: null } });
      }
      // The real PostHog browser SDK (posthog-js from devDependencies) is served for the assets host, so the stand
      // measures what the SDK itself sends. Its event bodies are JSON, gzipped JSON or base64 form data.
      if (url.pathname === '/posthog-assets/static/array.js') {
        posthogRequests.push(url.pathname);
        return res.writeHead(200, { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' })
          .end(await readFile(fileURLToPath(new URL('../../../node_modules/posthog-js/dist/array.js', import.meta.url))));
      }
      if (url.pathname.startsWith('/posthog-assets/') || url.pathname.startsWith('/capture/')) {
        posthogRequests.push(url.pathname);
        if (url.pathname.startsWith('/capture/') && req.method === 'POST') {
          let body = await bytes(req);
          if (body[0] === 0x1f && body[1] === 0x8b) body = gunzipSync(body);
          let text = body.toString();
          if (/^data=/.test(text)) text = Buffer.from(new URLSearchParams(text).get('data'), 'base64').toString();
          captures.push(JSON.parse(text));
        }
        return res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }).end('{"status":1}');
      }
      if (url.pathname.startsWith('/site/')) {
        let path = url.pathname.slice(6);
        if (path.endsWith('/')) path += 'index.html';
        const file = deployedFiles.get(path);
        if (!file) return res.writeHead(404).end();
        const type = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript' : 'application/octet-stream';
        return res.writeHead(200, { 'content-type': type }).end(file);
      }
      res.writeHead(404).end();
    } catch (error) { failures.push(error); json(res, { error: 'Fake contract assertion failed' }, 500); }
  });
  services.listen(0, '127.0.0.1');
  await once(services, 'listening');
  t.after(() => new Promise(resolve => { services.close(resolve); services.closeAllConnections(); }));
  const local = `http://127.0.0.1:${services.address().port}`;
  function mapUrl(address) {
    const url = new URL(address);
    const prefix = { 'https://hub.example.test': '', 'https://approval.example.test': '',
      'https://api.vercel.com': '/vercel', [site]: '/site', 'https://eu.i.posthog.com': '/capture',
      'https://eu-assets.i.posthog.com': '/posthog-assets' }[url.origin];
    assert.notEqual(prefix, undefined, 'No external requests are allowed in the stand');
    return local + prefix + url.pathname + url.search;
  }
  const request = (url, options) => fetch(mapUrl(url), options);
  const config = {
    build: build ?? { uid: process.getuid(), gid: process.getgid() },
    stateDirectory: join(directory, 'state'), gatewayTokenName: 'HUB_GATEWAY_TOKEN',
    hubJwksUrl: 'https://hub.example.test/jwks/identity', executorJwksUrl: 'https://hub.example.test/jwks/executor',
    bundle: { bundlePath: join(directory, 'bundle.json'), signaturePath: join(directory, 'bundle.sig'), trustedKeyNames: { stand: 'HUB_BUNDLE_PUBLIC_KEY' } },
    approval: { baseUrl: 'https://approval.example.test', privateKeyName: 'HUB_SERVICE_PRIVATE_KEY' },
    profileSource, profileDirectories: profileDirectories ?? [{ tenant, root: fileURLToPath(new URL('../profiles/clients/', import.meta.url)) }],
    storage: [{ tenant, space: 'profiles', mcpUrl: 'https://hub.example.test/servers/storage/mcp', agentTokenName: 'HUB_AGENT_TOKEN' }],
    clients: [{ tenant, clientId: 'reverse', connectionId: 'landing-pilot', baseUrl: site, projectId: 'prj_Stand', orgId: 'team_Stand',
      vercelTokenName: 'VERCEL_TOKEN', posthogProjectKeyName: 'POSTHOG_PROJECT_KEY' }],
    publication: { enabled: publication },
  };
  if (!publication) {  // no Vercel or PostHog credential or id anywhere: the engine must start without them
    for (const name of ['projectId', 'orgId', 'vercelTokenName', 'posthogProjectKeyName']) delete config.clients[0][name];
    delete env.VERCEL_TOKEN;
    delete env.POSTHOG_PROJECT_KEY;
  }
  if (metricsKeyMode !== undefined) {
    const readKeyFile = join(directory, 'POSTHOG_READ_KEY');
    await writeFile(readKeyFile, 'phx_stand_read_key\n', { mode: metricsKeyMode });
    env.SUPABASE_SERVICE_ROLE_KEY = 'stand-service-key';
    config.bundles = { supabaseUrl: 'https://project.supabase.test', serviceKeyName: 'SUPABASE_SERVICE_ROLE_KEY', metrics: { readKeyFile } };
    config.clients[0].posthogProjectId = 4242;
  }
  const transport = {
    async createMcpClient({ url, headers, signal, maxResponseBytes }) {
      const client = new Client({ name: 'landing-engine', version: '1' });
      const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers, signal }, fetch: async (address, init) => {
        const response = await request(address, init);
        const chunks = []; let size = 0;
        for await (const chunk of response.body ?? []) { size += chunk.length; assert.ok(size <= maxResponseBytes); chunks.push(chunk); }
        return new Response([204, 205].includes(response.status) ? null : Buffer.concat(chunks), { status: response.status, headers: response.headers });
      } });
      try { await client.connect(transport, { signal }); return client; }
      catch (error) { await client.close(); throw error; }
    },
    async *readTicket({ ticket, signal, maxBytes }) {
      const response = await fetch(local + '/tickets/' + ticket, { signal, redirect: 'error' });
      assert.equal(response.status, 200);
      let size = 0;
      for await (const chunk of response.body) { size += chunk.length; assert.ok(size <= maxBytes); yield chunk; }
    },
    async ready() { return (await fetch(local + '/healthz')).ok; },
  };
  const sandbox = new TestSandbox();
  const app = await createEngine({ config, env, storageTransport: transport, request, sandbox });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  engineBase = `http://127.0.0.1:${app.server.address().port}`;
  t.after(() => new Promise(resolve => { app.server.close(resolve); app.server.closeAllConnections(); }));
  async function call(args, headers = {}) {
    const assertion = await jwt('identity', { sub: principal, tenant_id: tenant, tool, ahs: identityArgsHash(args) });
    const response = await fetch(engineBase + '/mcp', { method: 'POST', headers: { authorization: `Bearer ${env.HUB_GATEWAY_TOKEN}`,
      'x-gxg-identity': assertion, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }) });
    return { status: response.status, body: await response.json() };
  }
  const input = JSON.parse(await readFile(new URL('../core/request.json', import.meta.url)));
  delete input.variants[0].sections[0].content.media;
  input.variants.push(structuredClone(input.variants[0]));
  input.variants[1].key = 'b';
  input.variants[1].sections[0].content.title = 'Планируйте расходы с ReVerse';
  input.analytics.ab = true;
  return { ...app, config, env, local, engineBase, call, input, mapUrl, request, captures, posthogRequests, failures, calls, sandbox, storage, intents, deployedFiles };
}
