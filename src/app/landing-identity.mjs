import { canonicalHash } from '../core/canonical.mjs';
import { CoreError } from '../core/errors.mjs';
import { normalizePublishInput, preparePublication } from '../core/publish.mjs';

export function landingScope(identity, binding) {
  return { tenant: identity.tenant_id, principal: identity.principal, client: binding.clientId,
    connection: binding.connectionId, baseUrl: binding.baseUrl };
}

function requireStore(store) {
  if (!store) throw new CoreError('temporarily_unavailable', 'Durable landing identity storage is required');
  return store;
}

// Port: lookup/reserve/rememberIntent/approved. Only the adapter allocates IDs and persists records.
export async function reserveLanding(input, identity, binding, store, loadContext) {
  const args = normalizePublishInput(input), scope = landingScope(identity, binding);
  requireStore(store);
  const old = await store.lookup(scope, args);
  if (old) return old;
  const context = await loadContext();
  return store.reserve(scope, args, publication => preparePublication(args, {
    ...context, identity: { tenant_id: identity.tenant_id, principal: identity.principal },
    binding, connectionId: binding.connectionId, publication,
  }));
}

export async function approvedLanding(body, claims, binding, store) {
  const record = await requireStore(store).approved(landingScope({ tenant_id: claims.ten, principal: claims.req }, binding), claims.idk);
  if (canonicalHash(record.plan.intent.canonical_args) !== canonicalHash(body.args)
    || (record.intentId && record.intentId !== body.intent_id)) throw new CoreError('conflict', 'Approved publication differs from durable reservation');
  return record;
}
