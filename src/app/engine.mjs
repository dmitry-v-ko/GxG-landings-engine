import { lstat, mkdir, readFile } from 'node:fs/promises';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BuildRunner, LinuxSandbox } from '../build-runner/index.mjs';
import { prepareBuildDirectory } from '../build-runner/directory.mjs';
import { ContainerBuilder } from '../build-runner/container.mjs';
import { AstroCatalogue } from '../adapters/catalogue/astro-catalogue.mjs';
import { HubCredentials } from '../adapters/hub/credentials.mjs';
import { FileReplayStore } from '../adapters/hub/replay-store.mjs';
import { SignedBundle } from '../adapters/hub/bundle.mjs';
import { HubAccess } from '../adapters/hub/access.mjs';
import { ApprovalServiceClient } from '../adapters/hub/intent-store.mjs';
import { HubStorageProfileSource } from '../adapters/profile/hub-storage-profile-source.mjs';
import { DirectoryProfileSource } from '../adapters/profile/directory-profile-source.mjs';
import { VercelPublisher } from '../adapters/vercel/http.mjs';
import { PostHogTracking } from '../adapters/posthog/tracking.mjs';
import { posthogPairMetrics } from '../adapters/posthog/pair-metrics.mjs';
import { createLandingServer } from '../mcp/server.mjs';
import { LandingIdentityStore } from '../adapters/landing-identity.mjs';
import { supabaseBundleStore } from '../adapters/bundles/supabase.mjs';
import { validateLeadDelivery } from '../loops.mjs';
import { landingSettings } from '../waitlist.mjs';
import { CoreError } from '../core/errors.mjs';

function namedValue(env, name) {
  if (!/^[A-Z][A-Z0-9_]*$/.test(name ?? '') || typeof env[name] !== 'string' || !env[name])
    throw new Error('Required named configuration value is missing');
  return env[name];
}

// A secret file: regular, not a symlink, not readable by group or others; the value is never logged.
async function secretFile(path) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || (info.mode & 0o077)) throw new Error();
    const value = (await readFile(path, 'utf8')).trim();
    if (!value) throw new Error();
    return value;
  } catch { throw new Error('Required secret file is missing or unsafe'); }
}

function profileSources(config, env, storageTransport) {
  const sources = new Map();
  if (config.profileSource === 'directory') {
    if (!Array.isArray(config.profileDirectories)) throw new Error('Profile directories are required');
    const directories = config.profileDirectories.map(({ tenant, root }) => {
      const source = new DirectoryProfileSource({ root, tenant,
        clients: config.clients.filter(client => client.tenant === tenant).map(client => client.clientId) });
      sources.set(tenant, source);
      return source;
    });
    if (config.clients.some(client => !sources.has(client.tenant))) throw new Error('Every client needs its profile directory');
    return { sources, ready: async () => (await Promise.all(directories.map(d => d.ready()))).every(Boolean) };
  }
  if (config.profileSource !== 'hub') throw new Error('profileSource must be "directory" or "hub"');
  if (!storageTransport?.createMcpClient || !storageTransport?.readTicket || !storageTransport?.ready)
    throw new Error('Hub storage transports and readiness probe are required');
  for (const storage of config.storage) sources.set(storage.tenant, new HubStorageProfileSource({
    ...storage, config: { get HUB_AGENT_TOKEN() { return namedValue(env, storage.agentTokenName); } },
    createMcpClient: storageTransport.createMcpClient, readTicket: storageTransport.readTicket,
  }));
  return { sources, ready: storageTransport.ready };
}

// Client profiles come from a mounted directory (profileSource "directory") or, later, from Hub storage ("hub"),
// where transports implement the provisional Hub storage boundary. No fallback between them.
export async function createEngine({ config, env = process.env, storageTransport, request = fetch, sandbox }) {
  if (sandbox && env.NODE_ENV !== 'test') throw new Error('Non-production sandbox requires NODE_ENV=test');
  if (!Array.isArray(config.clients) || !config.clients.length) throw new Error('Client configuration is required');
  // Publication must be switched explicitly with a JSON boolean: a missing section or flag, 0, "false" or null must
  // not open it (or look closed to an operator check).
  if (typeof config.publication?.enabled !== 'boolean') throw new Error('publication.enabled must be true or false');
  const clientIds = new Set();
  for (const client of config.clients) {
    // Publisher state is keyed by client ID; reject cross-tenant collisions.
    if (clientIds.has(client.clientId)) throw new Error('Client IDs must be unique across tenants');
    validateLeadDelivery(client.leadDelivery, client.clientId);
    clientIds.add(client.clientId);
  }
  const { sources, ready } = profileSources(config, env, storageTransport);
  // A mounted directory must already hold every configured client, or the engine would report ready and answer not_found.
  if (config.profileSource === 'directory') for (const { tenant, clientId } of config.clients) {
    try { await sources.get(tenant).latest({ tenant, clientId }); }
    catch { throw new Error('Every client needs its profile directory with a valid latest.json'); }
  }
  await mkdir(config.stateDirectory, { recursive: true, mode: 0o700 });
  const bundle = new SignedBundle({ ...config.bundle,
    highWaterPath: join(config.stateDirectory, 'bundle-high-water'),
    trustedKeys: Object.fromEntries(Object.entries(config.bundle.trustedKeyNames).map(([kid, name]) => [kid, createPublicKey(namedValue(env, name))])),
  });
  const credentials = new HubCredentials({
    gatewayToken: namedValue(env, config.gatewayTokenName),
    hubJwksUrl: config.hubJwksUrl, executorJwksUrl: config.executorJwksUrl,
    serviceRegistry: async () => (await bundle.current())?.platform,
    replayStore: new FileReplayStore(join(config.stateDirectory, 'replay')), fetch: request,
  });
  const access = new HubAccess({ clients: config.clients, bundle });
  const source = query => {
    const value = sources.get(query.tenant);
    if (!value) throw new Error('Tenant storage is not configured');
    return value;
  };
  const profileSource = { latest: query => source(query).latest(query), get: query => source(query).get(query) };
  // config.publication.enabled false: no Vercel token, ids or PostHog key are needed; landing.page.propose_publish
  // and its execute refuse with effect_disabled before any intent, build or Vercel call. Pairs and the catalogue work.
  const publication = config.publication.enabled;
  // bundles.metrics.readKeyFile: PostHog personal API key with query:read only; each client's project is posthogProjectId.
  const metricsKey = config.bundles?.metrics ? await secretFile(config.bundles.metrics.readKeyFile) : null;
  const secretValues = [...[config.gatewayTokenName, config.approval.privateKeyName,
    ...(config.profileSource === 'hub' ? config.storage.map(s => s.agentTokenName) : []), ...(publication ? config.clients.map(c => c.vercelTokenName) : []),
    ...(config.bundles ? [config.bundles.serviceKeyName] : [])].map(name => namedValue(env, name)), ...(metricsKey ? [metricsKey] : [])];
  // runner "container": the engine never runs catalogue code; a separate unprivileged builder container does.
  let runBuild, budgetMs;
  if (config.build?.runner === 'container') {
    const builder = new ContainerBuilder(config.build);
    runBuild = input => builder.runBuild(input);
    budgetMs = builder.waitMs + builder.timeoutMs;
  } else {
    const runner = new BuildRunner({ sandbox: sandbox ?? new LinuxSandbox(config.build), secretValues });
    runBuild = async ({ root }) => {
      await prepareBuildDirectory(root, config.build);
      await runner.run({ command: process.execPath,
        args: [fileURLToPath(new URL('../adapters/catalogue/worker.mjs', import.meta.url)), root],
        cwd: root, outputDirectory: join(root, 'dist') });
    };
  }
  const catalogue = new AstroCatalogue({ env: {}, secretValues, runBuild, budgetMs });
  const analytics = {
    trackingConfig({ tenant, clientId }) {
      const client = config.clients.find(c => c.tenant === tenant && c.clientId === clientId);
      const capture = new PostHogTracking({ clients: client ? { [clientId]: {
        host: client.posthogHost, projectKey: namedValue(env, client.posthogProjectKeyName),
      } } : {} }).trackingConfig({ clientId });
      // consentPrompt false: pages do not ask for analytics consent, so they send nothing (owner 2026-12-23, temporary).
      return client?.consentPrompt === false ? { ...capture, consent_prompt: false } : capture;
    },
  };
  const intentStore = new ApprovalServiceClient({ baseUrl: config.approval.baseUrl,
    privateKey: createPrivateKey(namedValue(env, config.approval.privateKeyName)), fetch: request });
  const publisher = publication ? new VercelPublisher({ stateDirectory: join(config.stateDirectory, 'publisher'),
    bindings: Object.fromEntries(config.clients.map(c => [c.clientId, {
      baseUrl: c.baseUrl, projectId: c.projectId, orgId: c.orgId, tokenName: c.vercelTokenName,
    }])), token: binding => namedValue(env, binding.tokenName), request,
  }) : {
    disabled: true,
    deploy() { throw new CoreError('effect_disabled', 'Landing publication is disabled on this engine'); },
    findByIntent: async () => null, // nothing is ever published, so a reconcile finds not_executed
  };
  const identities = new LandingIdentityStore(join(config.stateDirectory, 'publisher', 'identities'));
  // Optional: bundle tools need the platform Supabase (table landing_creative_bundles).
  const bundles = config.bundles && {
    store: supabaseBundleStore({ url: config.bundles.supabaseUrl, key: namedValue(env, config.bundles.serviceKeyName), fetch: request }),
    ...(metricsKey ? { metrics: posthogPairMetrics({ key: metricsKey, request,
      projects: Object.fromEntries(config.clients.filter(c => c.posthogProjectId !== undefined).map(c => [c.clientId, c.posthogProjectId])) }) } : {}),
  };
  // Waitlist delivery for published pages: the client's own optional leadDelivery in engine config.
  // Demo mode and known UTM identifiers come from the landing settings, read at each publication.
  const waitlist = { delivery: async clientId => config.clients.find(c => c.clientId === clientId)?.leadDelivery,
    settings: async () => landingSettings(await readFile(new URL('../../data/settings.json', import.meta.url), 'utf8')) };
  const server = createLandingServer({ credentials, access, profileSource, catalogue, analytics, intentStore, publisher, identities, bundles, waitlist,
    readiness: { backend: ready, approval: async () => {
      try { return (await request(new URL('/healthz', config.approval.baseUrl), { redirect: 'error', signal: AbortSignal.timeout(3000) })).ok; }
      catch { return false; }
    } },
  });
  return { server, bundle, catalogue, analytics, publisher };
}
