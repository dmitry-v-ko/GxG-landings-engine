import { createHash } from 'node:crypto';
import { canonicalHash, canonicalize, normalize } from './canonical.mjs';
import { CoreError } from './errors.mjs';

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const locale = /^[a-z]{2}(-[A-Z]{2})?$/;
const checksum = /^[a-f0-9]{64}$/;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = (value, min) => Number.isSafeInteger(value) && value >= min;
const text = (value, max, multiline = false) => typeof value === 'string' && value.length <= max
  && !(multiline ? /[\u0000-\u0009\u000b-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(value);
const identifier = value => text(value, 64) && slug.test(value);
const closed = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
const price = value => closed(value, ['amount', 'currency']) && integer(value.amount, 0)
  && typeof value.currency === 'string' && /^[A-Z]{3}$/.test(value.currency);

export function intakeError(code) {
  const messages = {
    invalid_input: 'Invalid product request', not_found: 'Resource not found',
    resource_forbidden: 'Action is not permitted', temporarily_unavailable: 'Service unavailable',
    conflict: 'Product request conflicts with its pinned inputs',
  };
  const error = new CoreError(code, messages[code]);
  error.retryable = code === 'temporarily_unavailable';
  return error;
}

export function freezeTree(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeTree(child);
    Object.freeze(value);
  }
  return value;
}

export function validateIntake(input, identity) {
  let request, caller;
  // The authenticated identity is compared exactly by Hub grants, so it is copied, never Unicode-normalized.
  try { request = normalize(input); caller = structuredClone(identity); }
  catch { throw intakeError('invalid_input'); }
  const requiredText = value => text(value, 2000, true) && value.trim().length > 0;
  if (!object(caller) || !text(caller.tenant_id, 2000) || !caller.tenant_id.trim()
    || !text(caller.principal, 2000) || !caller.principal.trim()
    || !closed(request, ['client_ref', 'product_ref', 'task', 'hypothesis', 'offer', 'test_description', 'locale',
      'idempotency_key', 'product_version', 'product_checksum'])
    || !identifier(request.client_ref) || !identifier(request.product_ref)
    || !text(request.idempotency_key, 128) || !/^[A-Za-z0-9._:-]{1,128}$/.test(request.idempotency_key)
    || !text(request.locale, 5) || !locale.test(request.locale)
    || !requiredText(request.task) || !requiredText(request.test_description)
    || !closed(request.hypothesis, ['key', 'statement']) || !identifier(request.hypothesis.key)
    || !requiredText(request.hypothesis.statement)
    || !closed(request.offer, ['summary', 'price']) || !requiredText(request.offer.summary)
    || (Object.hasOwn(request.offer, 'price') && !price(request.offer.price))
    || (Object.hasOwn(request, 'product_version') && !integer(request.product_version, 1))
    || (Object.hasOwn(request, 'product_checksum') && (!Object.hasOwn(request, 'product_version')
      || typeof request.product_checksum !== 'string' || !checksum.test(request.product_checksum))))
    throw intakeError('invalid_input');
  return { request, identity: freezeTree(caller) };
}

export function requestBinding(request, identity) {
  const { idempotency_key, ...intent } = request;
  return {
    fingerprint: canonicalHash(intent),
    // JSON.stringify keeps the exact identity spelling; canonical hashing would merge Unicode variants.
    scope: createHash('sha256').update(JSON.stringify([identity.tenant_id, identity.principal, request.client_ref, idempotency_key])).digest('hex'),
  };
}

export function validateProductSource(response, request, version) {
  const unusable = () => { throw new CoreError('conflict', 'Product source returned an unusable card'); };
  // Inspect binding data before full validation; never invoke source accessors.
  let envelope, binding;
  try {
    if (!object(response)) unusable();
    envelope = Object.getOwnPropertyDescriptors(response);
    if (!object(envelope.card?.value)) unusable();
    binding = Object.getOwnPropertyDescriptors(envelope.card.value);
  } catch { unusable(); }
  if (binding.client_id?.value !== request.client_ref || binding.product_id?.value !== request.product_ref
    || binding.version?.value !== version || envelope.version?.value !== version)
    throw intakeError('not_found');

  let card;
  try { card = normalize(envelope.card.value); } catch { unusable(); }
  if (!closed(card, ['client_id', 'product_id', 'version', 'name', 'description', 'capabilities', 'locales', 'offer_terms'])
    || !identifier(card.client_id) || !identifier(card.product_id) || !integer(card.version, 1)
    || !text(card.name, 200) || !text(card.description, 5000)
    || !Array.isArray(card.capabilities) || card.capabilities.length > 50 || !card.capabilities.every(value => text(value, 300))
    || !Array.isArray(card.locales) || card.locales.length > 20 || !card.locales.every(value => text(value, 5) && locale.test(value))
    || (Object.hasOwn(card, 'offer_terms') && (!closed(card.offer_terms, ['price'])
      || (Object.hasOwn(card.offer_terms, 'price') && !price(card.offer_terms.price))))
    || new TextEncoder().encode(canonicalize(card)).length > 65536) unusable();
  const actualChecksum = canonicalHash(card);
  if (envelope.checksum?.value !== actualChecksum || (request.product_checksum && request.product_checksum !== actualChecksum))
    throw intakeError('conflict');
  return { card, checksum: actualChecksum };
}

export function missingProductFacts(card, request) {
  const gaps = [];
  const add = (field, reason = 'missing') => gaps.push({ field, reason,
    source_ref: { client_id: card.client_id, product_id: card.product_id, product_version: card.version }, blocking: true });
  if (!card.name.trim()) add('name');
  if (!card.description.trim()) add('description');
  if (!card.capabilities.some(value => value.trim())) add('capabilities');
  if (!card.locales.includes(request.locale)) add('locales');
  if (request.offer.price) {
    if (!card.offer_terms?.price) add('offer_terms.price');
    else if (request.offer.price.amount !== card.offer_terms.price.amount || request.offer.price.currency !== card.offer_terms.price.currency)
      add('offer_terms.price', 'contradicts_source');
  }
  return gaps;
}
