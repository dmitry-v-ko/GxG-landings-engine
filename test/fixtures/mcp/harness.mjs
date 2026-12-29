import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { generateKeyPair, exportJWK, calculateJwkThumbprint, SignJWT } from 'jose';
import { HubCredentials, MemoryReplayStore } from '../../../src/adapters/hub/credentials.mjs';
import { HubAccess } from '../../../src/adapters/hub/access.mjs';
import { createLandingServer } from '../../../src/mcp/server.mjs';
import { canonicalHash } from '../../../src/core/canonical.mjs';
import { MemoryBundleStore } from '../../../src/bundles.mjs';
import { posthogPairMetrics } from '../../../src/adapters/posthog/pair-metrics.mjs';

export const request = () => JSON.parse(readFileSync(new URL('../core/request.json', import.meta.url)));
export const catalogueData = () => JSON.parse(readFileSync(new URL('../core/catalogue.json', import.meta.url)));
export const EXECUTE = '/internal/v1/execute/landing.page.execute';
export const RECONCILE = '/internal/v1/reconcile/landing.page.execute';
export const intentId = '11111111-1111-4111-8111-111111111111';
export const executionId = '22222222-2222-4222-8222-222222222222';
export const identity = { tenant_id: 't-pilot', principal: 'agent:t-pilot:test' };
export const rid = 'landing:landing-pilot/client/reverse';
export const rawHash = args => {
  const sort = value => Array.isArray(value) ? value.map(sort) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sort(value[key])])) : value;
  return createHash('sha256').update(JSON.stringify(sort(args))).digest('hex');
};

export async function harness(t, options = {}) {
  const key = await generateKeyPair('EdDSA', { extractable: true });
  const wrong = await generateKeyPair('EdDSA', { extractable: true });
  const jwk = await exportJWK(key.publicKey);
  jwk.kid = await calculateJwkThumbprint(jwk);
  jwk.alg = 'EdDSA';
  const gatewayToken = randomBytes(32).toString('hex');
  const calls = [];
  const jwksCalls = [];
  const fixtures = { grantsReady: true, backend: true, approval: true, jwks: true, serviceKind: 'executor', serviceTenants: ['t-pilot'], grant: options.grant ?? ['read', 'propose'], intentError: null, deployError: null, finding: null,
    // PostHog stub: totals for the totals query, rows for the breakdown query.
    posthog: body => Response.json(/ AS versions\n/.test(body.query.query)
      ? { columns: ['landing_views', 'cta_clicks', 'leads_saved', 'versions'], results: [[200, 40, 5, 2]] }
      : { columns: ['version', 'landing_views', 'cta_clicks', 'leads_saved'], results: [['budget', 120, 30, 4], ['goals', 80, 10, 1]] }) };
  const bundleData = { tenants: { 't-pilot': { grants: {
    tenant: 't-pilot', connections: [{ id: 'landing-pilot', domain: 'landing' }],
    principals: { agents: [{ id: identity.principal }] },
    grants: [{ subjects: [identity.principal], actions: fixtures.grant, resources: [rid] }],
  } } } };
  const access = new HubAccess({ clients: [{ tenant: 't-pilot', clientId: 'reverse', connectionId: 'landing-pilot', baseUrl: 'https://example.test' }], bundle: {
    ready: async () => { calls.push('bundle.ready'); return fixtures.grantsReady; },
    current: async () => {
      calls.push('bundle.current');
      if (fixtures.grantExpiresAt) bundleData.tenants['t-pilot'].grants.grants[0].expires_at = fixtures.grantExpiresAt;
      return fixtures.grantsReady ? bundleData : null;
    },
  } });
  const credentials = new HubCredentials({ gatewayToken, hubJwksUrl: 'https://hub.test/identity', executorJwksUrl: 'https://hub.test/execution',
    serviceRegistry: async () => ({ services: [{ id: 'executor', kind: fixtures.serviceKind, public_keys: [`ed25519:${jwk.x}`], tenants: fixtures.serviceTenants }] }),
    replayStore: options.replayStore ?? new MemoryReplayStore(),
    fetch: async (url, init) => {
      jwksCalls.push({ url, redirect: init.redirect });
      if (!fixtures.jwks) throw new Error('secret-jwks-failure');
      return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
    },
  });
  const profile = { client_id: 'reverse', version: 1, locales: ['ru', 'en'], images: [{ id: 'hero-phone', kind: 'screen' }], tokens: {}, fonts: [], logo: options.logo === undefined ? null : options.logo };
  let created;
  const ports = {
    profileSource: {
      latest: async () => { calls.push('profile.latest'); return 1; },
      get: async query => { calls.push(['profile.get', query]); return { profile, checksum: 'a'.repeat(64), files: async path => Buffer.from(path) }; },
    },
    catalogue: { list: async () => { calls.push('catalogue.list'); const data = catalogueData(); return { version: data.catalogue_version, layouts: data.layouts, blocks: data.types }; }, budgetMs: options.budgetMs, build: async (input, { deadline } = {}) => { calls.push(['catalogue.build', input]); options.buildDeadlines?.push(deadline); if (options.buildDelayMs) await new Promise(r => setTimeout(r, options.buildDelayMs)); return options.buildOutput ?? { 'index.html': Buffer.from('safe') }; } },
    intentStore: {
      create: async intent => { calls.push('intent.create'); if (fixtures.intentError) throw fixtures.intentError; created = intent; return { intent_id: intentId, status: 'approved' }; },
      dispatch: async (id, token) => { calls.push(['intent.dispatch', id, token]); if (fixtures.dispatchError) throw fixtures.dispatchError; return { dispatch_deadline: new Date(Date.now() + 180000).toISOString() }; },
    },
    publisher: {
      deploy: async input => { calls.push(['publisher.deploy', input]); if (fixtures.deployError) throw fixtures.deployError; return { deploymentId: 'dpl_test', urls: ['https://example.test/h/ex-spend/a/'] }; },
      findByIntent: async id => { calls.push(['publisher.find', id]); if (fixtures.findError) throw fixtures.findError; return fixtures.finding; },
      // Live page files of the client (path -> Buffer); unset means the publisher state cannot be read.
      liveSet: async ({ clientId }) => { calls.push(['publisher.liveSet', clientId]); if (!fixtures.liveFiles) throw new Error('no state'); return { files: fixtures.liveFiles }; },
    },
  };
  const store = new MemoryBundleStore();
  ports.bundles = options.bundles === false ? undefined : {
    store: { findPair: (...a) => { calls.push('store.findPair'); return fixtures.storeError ? Promise.reject(fixtures.storeError) : store.findPair(...a); },
      findHypothesis: (...a) => { calls.push('store.findHypothesis'); return fixtures.storeError ? Promise.reject(fixtures.storeError) : store.findHypothesis(...a); },
      list: (...a) => { calls.push('store.list'); return fixtures.storeError ? Promise.reject(fixtures.storeError) : store.list(...a); },
      insert: row => { calls.push(['store.insert', row]); return fixtures.storeError ? Promise.reject(fixtures.storeError) : store.insert(row); } },
    // The real PostHog reader with a stubbed HTTP call: fixtures.posthog(body) returns the response.
    ...(options.metrics === false ? {} : { metrics: posthogPairMetrics({ key: 'phx_secret_read_key', projects: { reverse: 4242 },
      request: async (url, init) => { const body = JSON.parse(init.body); calls.push(['posthog.query', url, body]); return fixtures.posthog(body); } }) }),
  };
  if (options.waitlist) ports.waitlist = options.waitlist;
  if (options.analytics) ports.analytics = options.analytics;
  const server = createLandingServer({ credentials, access, ...ports, readiness: {
    backend: async () => { calls.push('backend.ready'); return fixtures.backend; },
    approval: async () => { calls.push('approval.ready'); return fixtures.approval; },
  } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function sign(kind, changes = {}, signingKey = key.privateKey, header = {}) {
    const now = Math.floor(Date.now() / 1000);
    const defaults = kind === 'identity' ? { iss: 'gxg-identity-adapter', sub: identity.principal, tenant_id: identity.tenant_id }
      : { iss: kind === 'service' ? 'executor' : 'gxg-executor' };
    return new SignJWT({ ...defaults, aud: 'landing', iat: now, exp: now + 60, jti: randomUUID(), ...changes })
      .setProtectedHeader({ alg: 'EdDSA', typ: `gxg-${kind === 'execution' ? 'exec' : kind === 'service' ? 'svc' : 'identity'}+jwt`, kid: jwk.kid, ...header }).sign(signingKey);
  }
  async function http(path, body, headers = {}, method = 'POST') {
    const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, text };
  }
  const gateway = { authorization: `Bearer ${gatewayToken}` };
  async function call(name, args, claims = {}) {
    const assertion = await sign('identity', { tool: name, ahs: rawHash(args), ...claims });
    return http('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { ...gateway, 'x-gxg-identity': assertion });
  }
  async function execution(changes = {}) {
    const args = { ...request(), profile_version: 1, profile_checksum: 'a'.repeat(64), catalogue_version: catalogueData().catalogue_version };
    delete args.idempotency_key;
    const claims = { sub: intentId, jti: executionId, ten: identity.tenant_id, req: identity.principal, tool: 'landing.page.propose_publish@1.0.0', con: 'landing-pilot', res: rid, idk: 'hyp:ex-spend:v1',
      ahs: canonicalHash({ tool_key: 'landing.page.propose_publish', tool_version: '1.0.0', tenant_id: identity.tenant_id, connection_id: 'landing-pilot', resource_id: rid, args }), ...changes };
    return { intent_id: intentId, execution_id: executionId, args, execution_token: await sign('execution', claims) };
  }
  // Execution of an approved bundle intent, as Hub's Executor would send it.
  async function effectExecution(toolKey, args, idk = 'agent-key-0001', changes = {}) {
    const claims = { sub: intentId, jti: executionId, ten: identity.tenant_id, req: identity.principal, tool: `${toolKey}@1.0.0`, con: 'landing-pilot', res: rid, idk,
      ahs: canonicalHash({ tool_key: toolKey, tool_version: '1.0.0', tenant_id: identity.tenant_id, connection_id: 'landing-pilot', resource_id: rid, args }), ...changes };
    return { intent_id: intentId, execution_id: claims.jti, args, execution_token: await sign('execution', claims) };
  }
  return { base, http, call, sign, execution, effectExecution, gateway, key, wrong, jwk, calls, jwksCalls, fixtures, ports, credentials, store, created: () => created };
}
