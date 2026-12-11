import { CoreError } from '../core/errors.mjs';
import { preparePublication, proposePublish } from '../core/publish.mjs';
import { canonicalHash } from '../core/canonical.mjs';

export async function catalogueMetadata(catalogue) {
  const { version, layouts, blocks } = await catalogue.list();
  if (typeof version !== 'string' || !Array.isArray(layouts) || !Array.isArray(blocks)) throw new CoreError('internal_error', 'Invalid catalogue port response');
  return { catalogue_version: version, layouts, types: blocks };
}

export async function propose(args, identity, binding, ports, signal) {
  const query = { tenant: identity.tenant_id, clientId: binding.clientId };
  signal?.throwIfAborted();
  const version = args.profile_version ?? await ports.profileSource.latest(query);
  signal?.throwIfAborted();
  const snapshot = await ports.profileSource.get({ ...query, version });
  signal?.throwIfAborted();
  const catalogue = await catalogueMetadata(ports.catalogue);
  signal?.throwIfAborted();
  return proposePublish(args, { profile: snapshot.profile, profileChecksum: snapshot.checksum, catalogue,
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
  const assets = { images: profile.images ?? [], logo: profile.logo, files: Object.fromEntries(await Promise.all([...paths].map(async path => [path, await snapshot.files(path)]))) };
  const files = {};
  for (const page of args.variants) {
    const output = await catalogue.build({ page, tokens: profile.tokens, assets, ...(tracking ? { tracking } : {}) });
    for (const [path, bytes] of Object.entries(output)) {
      if (path.startsWith('/') || path.split('/').some(part => !part || part === '.' || part === '..')) throw new CoreError('invalid_input', 'Invalid build path');
      const target = path === 'index.html' ? `h/${args.hypothesis.key}/${page.key}/index.html` : path;
      if (Object.hasOwn(files, target) && !Buffer.from(files[target]).equals(Buffer.from(bytes))) throw new CoreError('conflict', 'Conflicting build assets');
      files[target] = bytes;
    }
  }
  return files;
}

export async function execute(body, claims, access, ports) {
  const identity = { tenant_id: claims.ten, principal: claims.req };
  const binding = await access.resolve(identity, body.args.client_ref, 'propose');
  if (binding.connectionId !== claims.con || binding.resourceId !== claims.res) throw new CoreError('permission_denied', 'Target mismatch');
  const { profile_checksum, catalogue_version, ...args } = body.args;
  if (!Number.isSafeInteger(args.profile_version) || args.profile_version < 1 || !/^[a-f0-9]{64}$/.test(profile_checksum ?? '')) throw new CoreError('invalid_input', 'Missing pinned profile');
  const snapshot = await ports.profileSource.get({ tenant: claims.ten, clientId: binding.clientId, version: args.profile_version, pinnedChecksum: profile_checksum });
  if (snapshot.checksum !== profile_checksum) throw new CoreError('conflict', 'Profile checksum changed');
  const catalogue = await catalogueMetadata(ports.catalogue);
  if (catalogue.catalogue_version !== catalogue_version) throw new CoreError('conflict', 'Catalogue version changed');
  const plan = preparePublication({ ...args, idempotency_key: claims.idk }, { identity, binding, connectionId: binding.connectionId, profile: snapshot.profile, profileChecksum: snapshot.checksum, catalogue });
  if (canonicalHash(plan.intent.canonical_args) !== canonicalHash(body.args)) throw new CoreError('conflict', 'Canonical arguments changed');
  const tracking = ports.analytics && {
    ...await ports.analytics.trackingConfig({ tenant: claims.ten, clientId: binding.clientId }),
    client_id: binding.clientId, hypothesis_key: body.args.hypothesis.key,
    intent_id: body.intent_id, build_id: canonicalHash(body.args),
    ab: body.args.analytics.ab, theme: snapshot.profile.client_id, environment: 'production',
  };
  const files = await buildFiles(body.args, snapshot, ports.catalogue, tracking);
  await access.resolve(identity, body.args.client_ref, 'propose');
  await ports.intentStore.dispatch(body.execution_id, body.execution_token);
  try {
    await ports.publisher.deploy({ clientId: binding.clientId, files, intentId: body.intent_id, plannedUrls: plan.planned_urls });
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
