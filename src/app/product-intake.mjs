import { randomUUID } from 'node:crypto';
import { freezeTree, intakeError, missingProductFacts, requestBinding, validateIntake, validateProductSource } from '../core/product-intake.mjs';

/**
 * @typedef {{tenant: string, clientId: string, productId: string}} ProductRef
 * @typedef {object} ProductSource
 * @property {(ref: ProductRef) => Promise<number>} latest
 * @property {(ref: ProductRef & {version: number, pinnedChecksum?: string}) => Promise<{card: object, version: number, checksum: string}>} get
 *
 * Source errors use not_found, conflict, invalid_input or temporarily_unavailable.
 * Storage transports and the future prepare grant belong to composition, not this use case.
 */

async function callPort(operation, allowed) {
  try { return await operation(); }
  catch (error) {
    let code;
    try { code = error?.code; } catch { /* Malformed port errors are still unavailable. */ }
    throw intakeError(allowed.includes(code) ? code : 'temporarily_unavailable');
  }
}

/** Prepare facts only. Caller text is intent, never verified product content. */
export async function prepareProductRequest(input, { identity: caller, authorize, productSource, requestStore, clock = () => new Date().toISOString() }) {
  const { request, identity } = validateIntake(input, caller);
  await callPort(() => authorize(identity, request.client_ref), ['not_found', 'resource_forbidden', 'temporarily_unavailable']);
  const { scope, fingerprint } = requestBinding(request, identity);
  const reservation = requestStore.reserve(scope, fingerprint);
  if (!reservation.owner) {
    if (reservation.fingerprint !== fingerprint) throw intakeError('conflict');
    return await reservation.settled;
  }
  try {
    const ref = { tenant: identity.tenant_id, clientId: request.client_ref, productId: request.product_ref };
    const read = operation => callPort(operation, ['not_found', 'conflict', 'temporarily_unavailable']);
    const version = request.product_version ?? await read(() => productSource.latest({ ...ref }));
    if (!Number.isSafeInteger(version) || version < 1) throw intakeError('conflict');
    const query = { ...ref, version };
    if (request.product_checksum) query.pinnedChecksum = request.product_checksum;
    const response = await read(() => productSource.get(query));
    const { card, checksum } = validateProductSource(response, request, version);
    const needs_data = missingProductFacts(card, request);
    const request_id = randomUUID();
    const result = freezeTree(needs_data.length ? { status: 'needs_data', request_id, needs_data } : {
      status: 'ready', request_id, snapshot: {
        tenant: identity.tenant_id, client_id: request.client_ref, product_id: request.product_ref,
        product_version: version, product_checksum: checksum, card, request_fingerprint: fingerprint, prepared_at: clock(),
      },
    });
    reservation.commit(result);
    return result;
  } catch (error) {
    reservation.release(error);
    throw error;
  }
}

/**
 * Synchronous reserve(scope, fingerprint) owns one pending preparation or returns its settled promise.
 * An owner commits once, or releases(error) to reject all waiters with the sanitized failure.
 * shortcut: state lasts only for this store instance; add durable storage before process restart,
 * crash consistency or multi-host use is required.
 */
export function createMemoryRequestStore() {
  const entries = new Map();
  return {
    reserve(scope, fingerprint) {
      const existing = entries.get(scope);
      if (existing) return { owner: false, fingerprint: existing.fingerprint, settled: existing.settled };
      let resolve, reject;
      const settled = new Promise((yes, no) => { resolve = yes; reject = no; });
      // The owner handles the failure even when no duplicate request is waiting.
      settled.catch(() => {});
      const entry = { fingerprint, settled };
      entries.set(scope, entry);
      let pending = true;
      return {
        owner: true,
        commit(result) {
          if (!pending || entries.get(scope) !== entry) return;
          pending = false;
          resolve(result);
        },
        release(error = intakeError('temporarily_unavailable')) {
          if (!pending || entries.get(scope) !== entry) return;
          pending = false;
          entries.delete(scope);
          reject(error);
        },
      };
    },
  };
}
