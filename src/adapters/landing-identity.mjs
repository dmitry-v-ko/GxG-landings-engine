import { randomBytes } from 'node:crypto';
import { canonicalHash } from '../core/canonical.mjs';
import { CoreError } from '../core/errors.mjs';
import { PrivateState } from './vercel/state.mjs';

const ledgerName = 'landing-identities';
const keyFor = (scope, key) => canonicalHash([scope.tenant, scope.principal, key]);
const matches = (a, b) => canonicalHash(a) === canonicalHash(b);
const publicId = prefix => `${prefix}-${[...randomBytes(16)].map(byte => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join('')}`;
function contentToken(index) {
  let letters = '';
  do { letters = String.fromCharCode(97 + index % 26) + letters; index = Math.floor(index / 26) - 1; } while (index >= 0);
  return `v-${letters}`;
}

export class LandingIdentityStore {
  constructor(directory, options) { this.state = new PrivateState(directory, options); }

  async lookup(scope, input) {
    return this.state.lock(ledgerName, async () => this.request(await this.state.readIdentities(), scope, input.idempotency_key, input));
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
      const ledger = await this.state.readIdentities();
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
      const publication = { landing_id: landingId, revision_id: revisionId, route_key: `${landingId}-${revisionId}`,
        utm_campaign: landing.campaign, channel_context: landing.channel,
        variant_content: Object.fromEntries(input.variants.map(page => [page.key, landing.content[page.key]])) };
      const plan = prepare(publication);
      const record = { scope, fingerprint: canonicalHash(input), input, publication, plan };
      ledger.requests[keyFor(scope, input.idempotency_key)] = record;
      await this.state.write(ledgerName, ledger);
      return record;
    });
  }

  async rememberIntent(scope, key, intentId) {
    return this.state.lock(ledgerName, async () => {
      const ledger = await this.state.readIdentities(), record = this.request(ledger, scope, key);
      if (!record) throw new CoreError('not_found', 'Publication reservation not found');
      if (record.intentId && record.intentId !== intentId) throw new CoreError('conflict', 'Publication intent changed');
      record.intentId = intentId;
      await this.state.write(ledgerName, ledger);
    });
  }

  async approved(scope, key) {
    return this.state.lock(ledgerName, async () => {
      const record = this.request(await this.state.readIdentities(), scope, key);
      if (!record) throw new CoreError('not_found', 'Publication reservation not found');
      return record;
    });
  }
}
