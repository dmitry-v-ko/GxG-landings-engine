import { readFileSync } from 'node:fs';
import { trackingPath } from '../../../src/adapters/posthog/tracking.mjs';
import { once } from 'node:events';
import { propose, execute, reconcile } from '../../../src/mcp/publication.mjs';
import { LandingIdentityStore } from '../../../src/adapters/landing-identity.mjs';
import { Publisher } from '../../../src/adapters/vercel/publisher.mjs';
import { canonicalHash } from '../../../src/core/canonical.mjs';

process.send({ ready: true, pid: process.pid });
const [config] = await once(process, 'message');
const fixture = name => JSON.parse(readFileSync(new URL(`../core/${name}.json`, import.meta.url)));
const identity = config.identity ?? { tenant_id: 't-pilot', principal: 'agent:t-pilot:test', assertion: `fresh-${process.pid}` };
const binding = { clientId: 'reverse', connectionId: 'landing-pilot', resourceId: 'landing:landing-pilot/client/reverse', baseUrl: 'https://example.test' };
async function rpc(method, args) {
  const response = await fetch(`${config.service}/rpc`, { method: 'POST', body: JSON.stringify({ method, args }) });
  const result = await response.json();
  if (!response.ok) throw Object.assign(Error(result.message), { code: result.code });
  return result;
}
const publisher = new Publisher({ stateDirectory: config.directory, bindings: { reverse: { ...binding, projectId: 'prj_test', orgId: 'team_test' } }, provider: {
  production: () => rpc('production'),
  createDeployment: async (_client, _binding, { files, meta }) => {
    if (config.crash === 'fence') process.exit(73);
    const result = await rpc('deploy', { files: Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, Buffer.from(bytes).toString('base64')])), meta });
    if (config.crash === 'effect') process.exit(73);
    if (config.loseResponse) throw Error('lost response after accepted POST');
    return result;
  },
  waitUntilReady: async () => {},
  findByIntent: (_client, _binding, intentId) => rpc('find', { intentId }),
  verify: async url => {
    const response = await fetch(config.service + new URL(url).pathname);
    if (!response.ok) throw Error('not live');
    return true;
  },
} });
// Accelerate only lock aging; the real dead-PID check and recovery algorithm remain active.
if (config.fastRecovery) publisher.state.staleAfterMs = 1;
const ports = {
  identities: new LandingIdentityStore(config.directory), publisher,
  profileSource: {
    latest: async () => { if (config.latestUnavailable) throw Error('latest moved'); return config.latest ?? 1; },
    get: async ({ version }) => ({ profile: { client_id: 'reverse', version, locales: ['ru', 'en'], images: [{ id: 'hero-phone', kind: 'screen' }], tokens: {} }, checksum: 'a'.repeat(64), files: async () => Buffer.from('asset') }),
  },
  catalogue: {
    list: async () => { const data = fixture('catalogue'); return { version: data.catalogue_version, layouts: data.layouts, blocks: data.types }; },
    build: async ({ page, tracking }) => ({ 'index.html': Buffer.from(`<body data-posthog-key="phc_public" data-posthog-host="https://eu.i.posthog.com" data-landing-id="${tracking.landing_id}"><script src="${trackingPath}"></script><div class="analytics-consent"></div><h1>${page.seo.title}</h1></body>`), [trackingPath.slice(1)]: Buffer.from('// synthetic tracker') }),
  },
  analytics: { trackingConfig: async () => ({ host: 'https://eu.i.posthog.com', projectKey: 'phc_public' }) },
  intentStore: {
    create: async intent => {
      const result = await rpc('intent', intent);
      if (config.crash === 'hub') process.exit(73);
      return result;
    },
    dispatch: async (executionId, token) => rpc('dispatch', { executionId, token }),
  },
};
try {
  const input = config.input;
  if (config.reconcile) {
    process.send({ result: await reconcile({ intent_id: config.reconcile, execution_id: 'exec' }, publisher), pid: process.pid });
  } else {
    const result = await propose(input, identity, binding, ports);
    let outcome;
    if (config.execute) {
      const record = await ports.identities.approved({ tenant: identity.tenant_id, principal: identity.principal, client: binding.clientId, connection: binding.connectionId, baseUrl: binding.baseUrl }, input.idempotency_key);
      outcome = await execute({ args: record.plan.intent.canonical_args, intent_id: result.intent_id, execution_id: canonicalHash([result.intent_id, config.execution ?? 'one']), execution_token: 'synthetic-executor-token' },
        { ten: identity.tenant_id, req: identity.principal, con: binding.connectionId, res: binding.resourceId, idk: input.idempotency_key }, { resolve: async () => binding }, ports);
    }
    process.send({ result, outcome, pid: process.pid });
  }
  process.exit(0);
} catch (error) {
  process.send({ error: { code: error.code, message: error.message }, pid: process.pid });
  process.exit(0);
}
