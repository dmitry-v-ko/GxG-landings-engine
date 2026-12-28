// Operator re-render of a client's live engine pages after a tracking change. Live pages are immutable for the
// engine, so a change of public/landing.js or of the client's analytics ids reaches them only through this step:
// every live page file (h/<landing>/<variant>/index.html or <code>/index.html) gets the current content-addressed tracking script, the client's
// third-party ids (Meta Pixel, GA, GTM, consent banner) and the client's favicon links from the given profile; nothing else in the pages
// changes. The favicon files are read from the profile's version folder (profile.json's directory) and added content-addressed.
// Runs inside the engine container, under the publisher's client lock, as one recorded attempt:
//   node scripts/operator-refresh-tracking.mjs <engine config> <client id> <profile.json> <intent id> [--dry-run]
// The client's Vercel token is read from the env name its config gives; the script never prints it.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VercelPublisher } from '../src/adapters/vercel/http.mjs';
import { encodeFiles, decodeFiles, pageUrls, PAGE_FILE } from '../src/adapters/vercel/validation.mjs';
import { canonicalHash } from '../src/core/canonical.mjs';
import { trackingScript, trackingPath, trackingAttributes } from '../src/adapters/posthog/tracking.mjs';
import { CLIENT_ANALYTICS } from '../src/client-analytics.mjs';
import { faviconAssets, applyFavicon } from '../src/favicon.mjs';

const vendorNames = Object.values(CLIENT_ANALYTICS).map(r => r.attribute);
const FAVICON_PATH = /^favicon\/[a-z0-9]+(?:-[a-z0-9]+)*\.png$/;

// The client's tracker attributes and favicon from its profile; profileDirectory holds the favicon files.
export async function refreshInputs(clientId, profile, profileDirectory) {
  if (profile.client_id !== clientId) throw Error('The profile belongs to another client');
  // The same validation and attribute names as a new publication.
  const base = { host: 'https://eu.i.posthog.com', projectKey: 'phc_operator', client_id: clientId, hypothesis_key: 'operator', build_id: 'operator', intent_id: 'operator', ab: false, theme: clientId };
  const ids = Object.fromEntries(Object.values(CLIENT_ANALYTICS).filter(r => profile.analytics?.[r.bundle] !== undefined).map(r => [r.bundle, profile.analytics[r.bundle]]));
  const vendor = Object.entries(trackingAttributes({ ...base, ...ids }, { key: 'operator', sections: [] }))
    .filter(([name]) => Object.values(CLIENT_ANALYTICS).some(r => r.attribute === name));
  const { favicon } = profile;
  if (favicon !== undefined && (!favicon || typeof favicon !== 'object' || typeof favicon.icon !== 'string' ||
      Object.entries(favicon).some(([role, path]) => !['icon', 'apple_touch_icon'].includes(role) || typeof path !== 'string' || !FAVICON_PATH.test(path))))
    throw Error('The profile favicon is invalid');
  return { vendor, favicon: await faviconAssets(favicon, path => readFile(join(profileDirectory, path))) };
}

function refresh(html, vendor) {
  const script = /(<script\b[^>]*\bsrc=")\/_tracking\/[a-f0-9]{64}\.js("[^>]*\bdata-catalogue-tracker\b[^>]*>)/;
  if (!script.test(html)) throw Error('A live page has no catalogue tracking script');
  const body = /<body\b([^>]*)>/;
  if (!body.test(html)) throw Error('A live page has no body tag');
  return html.replace(script, `$1${trackingPath}$2`).replace(body, (_, attrs) => {
    const kept = attrs.replace(new RegExp(`\\s(?:${vendorNames.join('|')})="[^"]*"`, 'g'), '');
    return `<body${kept}${vendor.map(([name, value]) => ` ${name}="${value}"`).join('')}>`;
  });
}

// Live files (path -> bytes) after the refresh: pages re-rendered, tracker and favicon files added. Idempotent.
export function refreshFiles(live, { vendor, favicon }) {
  const files = { ...live };
  const pages = Object.keys(files).filter(path => PAGE_FILE.test(path));
  for (const path of pages) {
    const html = refresh(files[path].toString('utf8'), vendor);
    files[path] = Buffer.from(favicon.html ? applyFavicon(html, favicon.html) : html);
  }
  files[trackingPath.slice(1)] = trackingScript;
  Object.assign(files, favicon.files);
  return { files, pages };
}

async function main() {
  const [configPath, clientId, profilePath, intentId, flag] = process.argv.slice(2);
  if (!configPath || !clientId || !profilePath || !/^operator-[a-z0-9-]{1,80}$/.test(intentId ?? '')) {
    console.error('usage: operator-refresh-tracking.mjs <engine config> <client id> <profile.json> <operator-… intent id> [--dry-run]');
    process.exit(2);
  }
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  const client = config.clients.find(c => c.clientId === clientId);
  if (!client) throw Error('Unknown client');
  const { vendor, favicon } = await refreshInputs(clientId, JSON.parse(await readFile(profilePath, 'utf8')), dirname(profilePath));

  const binding = { baseUrl: client.baseUrl, projectId: client.projectId, orgId: client.orgId, tokenName: client.vercelTokenName };
  const publisher = new VercelPublisher({ stateDirectory: join(config.stateDirectory, 'publisher'), bindings: { [clientId]: binding },
    token: b => process.env[b.tokenName], request: fetch });

  await publisher.state.lock(clientId, async () => {
    const state = await publisher.state.read(clientId);
    if (state.attempts.some(a => !a.result)) throw Error('An attempt is unfinished: reconcile it first');
    if (state.attempts.some(a => a.intentId === intentId)) throw Error('This intent id was used before');
    const production = await publisher.provider.production(clientId, binding);
    if (production?.id !== state.live.deploymentId || production?.meta?.gxg_build_id !== state.live.buildId)
      throw Error('Production changed outside the engine; reconcile first');
    const { files, pages } = refreshFiles(decodeFiles(state.live.files), { vendor, favicon });
    const encoded = encodeFiles(files);
    const urls = pageUrls(encoded, binding.baseUrl);
    const changed = Object.keys(encoded).filter(path => encoded[path] !== state.live.files[path]);
    console.log(JSON.stringify({ pages: pages.length, changed, vendor: Object.fromEntries(vendor), trackingPath, favicon: favicon.links.map(link => link.href), dryRun: flag === '--dry-run' }));
    if (flag === '--dry-run') return;
    const fingerprint = canonicalHash({ files: encoded, inputs: null });
    const buildId = canonicalHash({ intentId, fingerprint, previousBuild: state.live.buildId });
    const candidate = { buildId, deploymentId: null, files: encoded, landings: state.live.landings };
    const attempt = { intentId, fingerprint, inputsHash: canonicalHash(null), candidate };
    state.attempts.push(attempt);
    await publisher.state.write(clientId, state);
    const deployed = await publisher.provider.createDeployment(clientId, binding, { files: decodeFiles(encoded), meta: { gxg_intent_id: intentId, gxg_build_id: buildId } });
    candidate.deploymentId = deployed.id;
    await publisher.state.write(clientId, state);
    await publisher.provider.waitUntilReady(clientId, binding, deployed.id);
    const current = await publisher.provider.production(clientId, binding);
    if (current?.id !== deployed.id || current?.meta?.gxg_build_id !== buildId) throw Error('The new deployment is not production; reconcile');
    await publisher.verify(urls);
    attempt.result = { deploymentId: deployed.id, buildId, urls };
    state.live = candidate;
    delete attempt.candidate;
    await publisher.state.write(clientId, state);
    console.log(JSON.stringify({ deploymentId: deployed.id, buildId, urls }));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
