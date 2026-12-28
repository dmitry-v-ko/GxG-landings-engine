import { CoreError } from '../core/errors.mjs';
import { preparePublication, proposePublish } from '../core/publish.mjs';
import { canonicalHash } from '../core/canonical.mjs';
import { reserveLanding, approvedLanding, landingScope } from '../app/landing-identity.mjs';
import { waitlistFiles } from '../waitlist.mjs';

const pick = (object = {}, keys) => Object.fromEntries(keys.filter(k => object[k] !== undefined).map(k => [k, object[k]]));

export async function catalogueMetadata(catalogue) {
  const { version, layouts, blocks } = await catalogue.list();
  if (typeof version !== 'string' || !Array.isArray(layouts) || !Array.isArray(blocks)) throw new CoreError('internal_error', 'Invalid catalogue port response');
  return { catalogue_version: version, layouts, types: blocks };
}

const refuseDisabled = publisher => {
  if (publisher.disabled) throw new CoreError('effect_disabled', 'Landing publication is disabled on this engine');
};

export async function propose(args, identity, binding, ports, signal) {
  refuseDisabled(ports.publisher);
  const query = { tenant: identity.tenant_id, clientId: binding.clientId };
  const loadContext = async () => {
    signal?.throwIfAborted();
    const version = args.profile_version ?? await ports.profileSource.latest(query);
    signal?.throwIfAborted();
    const snapshot = await ports.profileSource.get({ ...query, version });
    signal?.throwIfAborted();
    const catalogue = await catalogueMetadata(ports.catalogue);
    signal?.throwIfAborted();
    return { profile: snapshot.profile, profileChecksum: snapshot.checksum, catalogue };
  };
  if (args.operation !== undefined) {
    const record = await reserveLanding(args, identity, binding, ports.identities, loadContext);
    signal?.throwIfAborted();
    const { intent, ...plan } = record.plan;
    const { intent_id, status } = await ports.intentStore.create({ ...intent, requester: { ...identity } }, { signal });
    await ports.identities.rememberIntent(landingScope(identity, binding), record.input.idempotency_key, intent_id);
    const result = { intent_id, status, ...plan };
    if (ports.publisher.confirmedPublication) {
      try {
        if (await ports.publisher.confirmedPublication({ clientId: binding.clientId, intentId: intent_id,
          inputs: intent.canonical_args, plannedUrls: plan.planned_urls })) result.live_utm_urls = plan.planned_utm_urls;
      } catch { /* A stored plan or unavailable verification is never a live claim. */ }
    }
    return result;
  }
  return proposePublish(args, { ...await loadContext(),
    identity, connectionId: binding.connectionId, binding, intentStore: { create: intent => {
      signal?.throwIfAborted();
      return ports.intentStore.create(intent, { signal });
    } } });
}

async function buildFiles(args, snapshot, catalogue, tracking) {
  const { profile } = snapshot;
  const paths = new Set();
  for (const font of Object.values(profile.tokens.font ?? {})) {
    for (const file of font.files) paths.add(file.path);
    paths.add(font.licence.path);
  }
  for (const image of profile.images ?? []) if (image.path) paths.add(image.path);
  for (const key of ['primary', 'on_dark']) if (profile.logo?.[key]) paths.add(profile.logo[key]);
  for (const key of ['icon', 'apple_touch_icon']) if (profile.favicon?.[key]) paths.add(profile.favicon[key]);
  const assets = { images: profile.images ?? [], logo: profile.logo, ...(profile.favicon ? { favicon: profile.favicon } : {}), ...(profile.footer ? { footer: profile.footer } : {}), files: Object.fromEntries(await Promise.all([...paths].map(async path => [path, await snapshot.files(path)]))) };
  const files = {};
  // One deadline for the whole publication: every variant's build shares it.
  const deadline = catalogue.budgetMs ? Date.now() + catalogue.budgetMs : undefined;
  for (const page of args.variants) {
    const output = await catalogue.build({ page, tokens: profile.tokens, assets, ...(tracking ? { tracking } : {}) }, { deadline });
    for (const [path, bytes] of Object.entries(output)) {
      if (path.startsWith('/') || path.split('/').some(part => !part || part === '.' || part === '..')) throw new CoreError('invalid_input', 'Invalid build path');
      // Only static page files may come from a build; platform files at the project root are the engine's alone.
      if (path !== 'index.html' && !/^_(?:astro|assets|tracking)\//.test(path)) throw new CoreError('invalid_input', 'Invalid build path');
      const page_path = args.page_codes ? args.page_codes[page.key] : `h/${args.route_key ?? args.hypothesis.key}/${page.key}`;
      const target = path === 'index.html' ? `${page_path}/index.html` : path;
      if (Object.hasOwn(files, target) && !Buffer.from(files[target]).equals(Buffer.from(bytes))) throw new CoreError('conflict', 'Conflicting build assets');
      files[target] = bytes;
    }
  }
  // Last, right before the build is accepted for publication.
  if (deadline !== undefined && Date.now() > deadline) throw new CoreError('temporarily_unavailable', 'Build deadline exceeded');
  return files;
}

export async function execute(body, claims, access, ports) {
  refuseDisabled(ports.publisher);
  const identity = { tenant_id: claims.ten, principal: claims.req };
  const binding = await access.resolve(identity, body.args.client_ref, 'propose');
  if (binding.connectionId !== claims.con || binding.resourceId !== claims.res) throw new CoreError('permission_denied', 'Target mismatch');
  const record = body.args.operation !== undefined ? await approvedLanding(body, claims, binding, ports.identities) : null;
  const { profile_checksum, catalogue_version, ...args } = body.args;
  if (!Number.isSafeInteger(args.profile_version) || args.profile_version < 1 || !/^[a-f0-9]{64}$/.test(profile_checksum ?? '')) throw new CoreError('invalid_input', 'Missing pinned profile');
  const snapshot = await ports.profileSource.get({ tenant: claims.ten, clientId: binding.clientId, version: args.profile_version, pinnedChecksum: profile_checksum });
  if (snapshot.checksum !== profile_checksum) throw new CoreError('conflict', 'Profile checksum changed');
  const catalogue = await catalogueMetadata(ports.catalogue);
  if (catalogue.catalogue_version !== catalogue_version) throw new CoreError('conflict', 'Catalogue version changed');
  const plan = preparePublication(record ? record.input : { ...args, idempotency_key: claims.idk }, { identity, binding, connectionId: binding.connectionId, profile: snapshot.profile, profileChecksum: snapshot.checksum, catalogue,
    ...(record ? { publication: record.publication } : {}) });
  if (canonicalHash(plan.intent.canonical_args) !== canonicalHash(body.args)) throw new CoreError('conflict', 'Canonical arguments changed');
  // Without landing settings the page stays in demo mode and no lead is written.
  const settings = await ports.waitlist?.settings?.() ?? { demoMode: true, utmKnown: [] };
  const buildId = canonicalHash(body.args);
  const tracking = ports.analytics && {
    ...await ports.analytics.trackingConfig({ tenant: claims.ten, clientId: binding.clientId }),
    client_id: binding.clientId, hypothesis_key: body.args.hypothesis.key,
    intent_id: body.intent_id, build_id: buildId, demo: settings.demoMode,
    // Only the trusted settings list: channel values and campaigns from the request may carry free text,
    // so the links keep them for Loops while analytics reports them as "other" unless listed.
    utm_known: settings.utmKnown,
    ab: body.args.analytics.ab, theme: snapshot.profile.client_id, environment: 'production',
    // The client's third-party ids (Meta Pixel, GA, GTM) come from its pinned profile, never from the request.
    ...pick(snapshot.profile.analytics, ['meta_pixel_id', 'ga_measurement_id', 'gtm_container_id', 'consent_banner']),
    ...(record ? { landing_id: body.args.landing_id, utm_campaign: body.args.utm_campaign, variant_content: body.args.variant_content } : {}),
  };
  // The page form posts to /api/subscribe on its own origin, so every publication carries the client's handler.
  const leadDelivery = await ports.waitlist?.delivery(binding.clientId);
  const campaign = (record ? body.args.utm_campaign : undefined) ?? body.args.hypothesis.key;
  // Each page is recorded with the consent text version in force now, so later config changes never relabel it.
  const pages = Object.fromEntries(body.args.variants.map(page => [`${buildId}/${body.args.hypothesis.key}-${page.key}`,
    { campaign, consentTextVersion: leadDelivery?.consentTextVersion ?? '' }]));
  const files = { ...await buildFiles(body.args, snapshot, ports.catalogue, tracking),
    ...await waitlistFiles({ source: 'hub', leadDelivery, demoMode: settings.demoMode, pages, allowedHosts: settings.allowedHosts ?? [] }) };
  await access.resolve(identity, body.args.client_ref, 'propose');
  await ports.intentStore.dispatch(body.execution_id, body.execution_token);
  try {
    await ports.publisher.deploy({ clientId: binding.clientId, files, intentId: body.intent_id, plannedUrls: plan.planned_urls,
      ...(record ? { inputs: body.args } : {}) });
    return { operation_id: body.intent_id, status: 'succeeded', reconciliation_required: false };
  } catch {
    return { operation_id: body.intent_id, status: 'outcome_unknown', reconciliation_required: true };
  }
}

export async function reconcile(body, publisher) {
  let finding = 'unknown';
  try {
    const result = await publisher.findByIntent(body.intent_id);
    finding = !result ? 'not_executed' : result.readyState === 'READY' && result.promoted === true ? 'executed' : 'unknown';
  } catch { /* The provider cannot prove the outcome. */ }
  return { intent_id: body.intent_id, execution_id: body.execution_id, finding };
}
