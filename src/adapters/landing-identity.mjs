import { randomBytes } from 'node:crypto';
import { canonicalHash } from '../core/canonical.mjs';
import { CoreError } from '../core/errors.mjs';
import { isPageCode, normalizePublishInput, publicationPlan } from '../core/publish.mjs';
import { PrivateState } from './vercel/state.mjs';

const ledgerName = 'landing-identities';
const keyFor = (scope, key) => canonicalHash([scope.tenant, scope.principal, key]);
const matches = (a, b) => canonicalHash(a) === canonicalHash(b);
const publicId = prefix => `${prefix}-${[...randomBytes(16)].map(byte => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join('')}`;
const CODE_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
function pageCode() {
  let code = '';
  // 252 is the largest multiple of 36 below 256: rejection keeps every character equally likely.
  while (code.length < 6) for (const byte of randomBytes(8)) if (byte < 252 && code.length < 6) code += CODE_ALPHABET[byte % 36];
  return code;
}
function contentToken(index) {
  let letters = '';
  do { letters = String.fromCharCode(97 + index % 26) + letters; index = Math.floor(index / 26) - 1; } while (index >= 0);
  return `v-${letters}`;
}

export class LandingIdentityStore {
  constructor(directory, options) { this.state = new PrivateState(directory, options); }

  async read() {
    const ledger = await this.state.readIdentities();
    try {
      const covered = new Map(Object.keys(ledger.landings).map(id => [id, { creates: 0, content: {} }]));
      const revisions = new Set(), codes = new Set();
      for (const [key, record] of Object.entries(ledger.requests)) {
        const { scope, publication, plan } = record;
        const input = normalizePublishInput(record.input);
        const landing = ledger.landings[publication.landing_id];
        const coverage = covered.get(publication.landing_id);
        if (!input.operation || key !== keyFor(scope, input.idempotency_key) || record.fingerprint !== canonicalHash(input)
          || input.client_ref !== scope.client || !matches(landing.scope, scope)) throw Error('binding');
        // Inherited channel values must pass the same validation as caller-supplied values.
        normalizePublishInput({ ...input, channel_context: landing.channel });
        if ((input.operation === 'new' || input.channel_context !== undefined) && !matches(input.channel_context ?? {}, landing.channel)) throw Error('channel');
        if (input.operation === 'republish' && input.landing_id !== publication.landing_id) throw Error('landing');
        if (input.operation === 'new') coverage.creates++;
        if (!/^r-[a-p]{32}$/.test(publication.revision_id) || revisions.has(publication.revision_id)) throw Error('revision');
        revisions.add(publication.revision_id);
        const variant_content = Object.fromEntries(input.variants.map(page => [page.key, landing.content[page.key]]));
        for (const [variant, content] of Object.entries(variant_content)) {
          if (typeof content !== 'string' || !/^v-[a-z]{1,98}$/.test(content)) throw Error('content');
          coverage.content[variant] = content;
        }
        // Records reserved before short codes have none and keep their long route.
        if (publication.page_codes !== undefined) {
          const pageCodes = publication.page_codes;
          if (!pageCodes || typeof pageCodes !== 'object' || Array.isArray(pageCodes)
            || !matches(Object.keys(pageCodes).sort(), input.variants.map(page => page.key).sort())) throw Error('codes');
          for (const code of Object.values(pageCodes)) {
            if (!isPageCode(code) || codes.has(code)) throw Error('codes');
            codes.add(code);
          }
        }
        const expected = { landing_id: publication.landing_id, revision_id: publication.revision_id,
          route_key: `${publication.landing_id}-${publication.revision_id}`, utm_campaign: landing.campaign,
          channel_context: landing.channel, variant_content,
          ...(publication.page_codes === undefined ? {} : { page_codes: publication.page_codes }) };
        if (!matches(publication, expected)) throw Error('publication');
        const { profile_version, profile_checksum, catalogue_version } = plan.intent.canonical_args;
        if (!Number.isSafeInteger(profile_version) || profile_version < 1 || !/^[a-f0-9]{64}$/.test(profile_checksum ?? '')
          || typeof catalogue_version !== 'string' || !catalogue_version || catalogue_version.length > 100
          || (input.profile_version !== undefined && input.profile_version !== profile_version)) throw Error('pins');
        const { idempotency_key, business_task_id, ...pageArgs } = input;
        const canonical = { ...pageArgs, ...expected, profile_version, profile_checksum, catalogue_version };
        const rebuilt = publicationPlan(canonical, { idempotency_key, business_task_id }, {
          identity: { tenant_id: scope.tenant, principal: scope.principal }, connectionId: scope.connection,
          binding: { clientId: scope.client, baseUrl: scope.baseUrl },
        });
        // Includes canonical hash, preview and both URL maps: receipt-verified paths cannot attest unrelated UTM links.
        if (!matches(plan, rebuilt)) throw Error('plan');
        record.plan = rebuilt;
      }
      for (const [id, { creates, content }] of covered) {
        if (creates !== 1 || !matches(content, ledger.landings[id].content)
          || new Set(Object.values(content)).size !== Object.keys(content).length) throw Error('mapping');
      }
      return ledger;
    } catch {
      throw new CoreError('temporarily_unavailable', 'Private landing identity state is inconsistent');
    }
  }

  async lookup(scope, input) {
    return this.state.lock(ledgerName, async () => this.request(await this.read(), scope, input.idempotency_key, input));
  }

  request(ledger, scope, key, input) {
    const record = ledger.requests[keyFor(scope, key)];
    if (!record) return null;
    if (!matches(record.scope, scope)) throw new CoreError('conflict', 'Idempotency key is bound to another target');
    if (input && record.fingerprint !== canonicalHash(input)) throw new CoreError('conflict', 'Idempotency key input changed');
    return record;
  }

  async reserve(scope, input, prepare) {
    return this.state.lock(ledgerName, async () => {
      const ledger = await this.read();
      const old = this.request(ledger, scope, input.idempotency_key, input);
      if (old) return old;
      let landingId = input.landing_id, landing;
      if (input.operation === 'republish') {
        landing = ledger.landings[landingId];
        if (!landing || !matches(landing.scope, scope)) throw new CoreError('not_found', 'Landing not found');
        if (input.channel_context !== undefined && !matches(landing.channel, input.channel_context)) throw new CoreError('conflict', 'Landing channel context is immutable');
      } else {
        do { landingId = publicId('l'); } while (Object.hasOwn(ledger.landings, landingId));
        landing = { scope, campaign: landingId, channel: input.channel_context ?? {}, content: {} };
        ledger.landings[landingId] = landing;
      }
      for (const page of input.variants) if (!Object.hasOwn(landing.content, page.key)) landing.content[page.key] = contentToken(Object.keys(landing.content).length);
      let revisionId;
      do { revisionId = publicId('r'); } while (Object.values(ledger.requests).some(r => r.publication.revision_id === revisionId));
      // Each new page gets its own short public code, never reused across the ledger.
      const used = new Set(Object.values(ledger.requests).flatMap(r => Object.values(r.publication.page_codes ?? {})));
      const page_codes = Object.fromEntries(input.variants.map(page => {
        let code;
        do { code = pageCode(); } while (used.has(code) || !isPageCode(code));
        used.add(code);
        return [page.key, code];
      }));
      const publication = { landing_id: landingId, revision_id: revisionId, route_key: `${landingId}-${revisionId}`,
        utm_campaign: landing.campaign, channel_context: landing.channel,
        variant_content: Object.fromEntries(input.variants.map(page => [page.key, landing.content[page.key]])), page_codes };
      const plan = prepare(publication);
      const record = { scope, fingerprint: canonicalHash(input), input, publication, plan };
      ledger.requests[keyFor(scope, input.idempotency_key)] = record;
      await this.state.write(ledgerName, ledger);
      return record;
    });
  }

  async rememberIntent(scope, key, intentId) {
    return this.state.lock(ledgerName, async () => {
      const ledger = await this.read(), record = this.request(ledger, scope, key);
      if (!record) throw new CoreError('not_found', 'Publication reservation not found');
      if (record.intentId && record.intentId !== intentId) throw new CoreError('conflict', 'Publication intent changed');
      record.intentId = intentId;
      await this.state.write(ledgerName, ledger);
    });
  }

  async approved(scope, key) {
    return this.state.lock(ledgerName, async () => {
      const record = this.request(await this.read(), scope, key);
      if (!record) throw new CoreError('not_found', 'Publication reservation not found');
      return record;
    });
  }
}
