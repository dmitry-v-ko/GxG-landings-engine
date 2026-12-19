import { createHash, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, createLocalJWKSet, customFetch, jwtVerify, exportJWK, calculateJwkThumbprint } from 'jose';
import { canonicalHash } from '../../core/canonical.mjs';

export class AuthenticationError extends Error {
  constructor(status = 401) { super('Unauthenticated'); this.status = status; this.code = status === 422 ? 'invalid_input' : 'unauthenticated'; }
}
const deny = () => { throw new AuthenticationError(); };
const digest = text => createHash('sha256').update(text).digest();
const nonempty = value => typeof value === 'string' && value.length > 0 && value.length <= 512;
const principalInTenant = (principal, tenant) => /^[a-z0-9][a-z0-9_-]{0,62}$/.test(tenant ?? '')
  && typeof principal === 'string' && principal.startsWith(`agent:${tenant}:`) && /^[^\s:]+$/.test(principal.slice(tenant.length + 7));

// SEC-03 uses Python JSON ordering, without EFF-05's NFC normalization.
export function identityArgsHash(value) {
  const compare = (a, b) => {
    const aa = Array.from(a, c => c.codePointAt(0));
    const bb = Array.from(b, c => c.codePointAt(0));
    for (let i = 0; i < Math.min(aa.length, bb.length); i++) if (aa[i] !== bb[i]) return aa[i] - bb[i];
    return aa.length - bb.length;
  };
  function serialize(item) {
    if (Array.isArray(item)) return `[${item.map(serialize).join(',')}]`;
    if (item !== null && typeof item === 'object') return `{${Object.keys(item).sort(compare).map(k => `${JSON.stringify(k)}:${serialize(item[k])}`).join(',')}}`;
    if (typeof item === 'number' && !Number.isSafeInteger(item)) deny();
    if (typeof item === 'string' && !item.isWellFormed()) deny();
    return JSON.stringify(item);
  }
  return createHash('sha256').update(serialize(value)).digest('hex');
}

// Explicit single-process option. Multiple replicas must share an atomic consume store.
export class MemoryReplayStore {
  #entries = new Map();
  async consume(key, expiresAt) {
    const now = Date.now();
    for (const [id, expiry] of this.#entries) if (expiry <= now) this.#entries.delete(id);
    if (this.#entries.has(key) || this.#entries.size >= 100000) return false;
    this.#entries.set(key, expiresAt);
    return true;
  }
}

export class HubCredentials {
  constructor({ gatewayToken, hubJwksUrl, executorJwksUrl, serviceRegistry, replayStore, fetch: fetchImpl = fetch }) {
    if (!nonempty(gatewayToken) || !replayStore?.consume || typeof serviceRegistry !== 'function') throw new Error('Gateway credential, verified service registry and replay store are required');
    this.gatewayDigest = digest(gatewayToken);
    this.replayStore = replayStore;
    this.serviceRegistry = serviceRegistry;
    const remote = address => {
      const url = new URL(address);
      if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('JWKS requires a configured HTTPS URL');
      return createRemoteJWKSet(url, { cacheMaxAge: 600000, cooldownDuration: 30000, timeoutDuration: 3000, [customFetch]: fetchImpl });
    };
    this.identityKeys = remote(hubJwksUrl);
    this.executionKeys = remote(executorJwksUrl);
  }

  async executorService() {
    const service = (await this.serviceRegistry())?.services?.find(s => s.id === 'executor');
    if (!service || service.kind !== 'executor' || !Array.isArray(service.tenants) || !service.tenants.length
      || !Array.isArray(service.public_keys) || !service.public_keys.length || service.public_keys.length > 2) deny();
    const keys = await Promise.all(service.public_keys.map(async value => {
      if (typeof value !== 'string' || !/^ed25519:[A-Za-z0-9_-]{43}$/.test(value)) deny();
      const jwk = { kty: 'OKP', crv: 'Ed25519', x: value.slice(8), alg: 'EdDSA' };
      return { ...jwk, kid: await calculateJwkThumbprint(jwk) };
    }));
    return { keys: createLocalJWKSet({ keys }), tenants: [...service.tenants] };
  }

  gateway(authorization) {
    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ') || !timingSafeEqual(digest(authorization.slice(7)), this.gatewayDigest)) deny();
  }

  async verify(token, kind) {
    try {
      if (typeof token !== 'string' || token.length > 8192) deny();
      const identity = kind === 'identity';
      const service = kind === 'service' ? await this.executorService() : null;
      const keys = identity ? this.identityKeys : kind === 'execution' ? this.executionKeys : service.keys;
      const { payload } = await jwtVerify(token, async (header, jws) => {
        if (header.alg !== 'EdDSA' || !nonempty(header.kid) || header.jku || header.jwk || header.x5u || header.x5c) deny();
        const key = await keys(header, jws);
        const jwk = await exportJWK(key);
        if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519') deny();
        if (kind === 'service' && await calculateJwkThumbprint(jwk) !== header.kid) deny();
        return key;
      }, {
        algorithms: ['EdDSA'], issuer: identity ? 'gxg-identity-adapter' : kind === 'execution' ? 'gxg-executor' : 'executor', audience: 'landing',
        typ: `gxg-${identity ? 'identity' : kind === 'execution' ? 'exec' : 'svc'}+jwt`, clockTolerance: 5,
        requiredClaims: ['iss', 'aud', 'iat', 'exp', 'jti'],
      });
      const now = Math.floor(Date.now() / 1000);
      if (payload.aud !== 'landing' || !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp)
        || payload.iat > now + 5 || payload.exp <= payload.iat || payload.exp - payload.iat > 60 || !nonempty(payload.jti)) deny();
      return service ? { ...payload, allowedTenants: service.tenants } : payload;
    } catch { deny(); }
  }

  async consume(payload, kind) {
    try {
      if (!await this.replayStore.consume(`${kind}:${payload.iss}:${payload.jti}`, (payload.exp + 5) * 1000)) deny();
    } catch { deny(); }
  }

  async identity(token, tool, args) {
    const payload = await this.verify(token, 'identity');
    if (!principalInTenant(payload.sub, payload.tenant_id) || payload.tool !== tool || payload.ahs !== identityArgsHash(args)) deny();
    await this.consume(payload, 'identity');
    return Object.freeze({ tenant_id: payload.tenant_id, principal: payload.sub, assertion: token });
  }

  async service(authorization) {
    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) deny();
    const payload = await this.verify(authorization.slice(7), 'service');
    await this.consume(payload, 'service');
    return payload;
  }

  // toolKey is the propose tool whose approved intent this execution belongs to, fixed by the execute path.
  async execution(body, service, toolKey = 'landing.page.propose_publish') {
    const claims = await this.verify(body?.execution_token, 'execution');
    if (!service.allowedTenants.includes('*') && !service.allowedTenants.includes(claims.ten)) deny();
    if (claims.sub !== body.intent_id || claims.jti !== body.execution_id || claims.tool !== `${toolKey}@1.0.0`
      || !principalInTenant(claims.req, claims.ten) || !nonempty(claims.idk) || !/^[a-z0-9][a-z0-9_-]*$/.test(claims.con ?? '')
      || !body.args || Array.isArray(body.args) || typeof body.args !== 'object'
      || claims.res !== `landing:${claims.con}/client/${body.args.client_ref}`) deny();
    const expected = canonicalHash({ tool_key: toolKey, tool_version: '1.0.0', tenant_id: claims.ten,
      connection_id: claims.con, resource_id: claims.res, args: body.args });
    if (claims.ahs !== expected) throw new AuthenticationError(422);
    await this.consume(claims, 'execution');
    return claims;
  }

  async ready() {
    try {
      await Promise.all([this.identityKeys, this.executionKeys].map(keys => keys.fresh ? undefined : keys.reload()));
      await this.executorService();
      return [this.identityKeys, this.executionKeys].every(keys => keys.jwks()?.keys.some(key => key.kty === 'OKP' && key.crv === 'Ed25519' && nonempty(key.kid)));
    } catch { return false; }
  }
}
