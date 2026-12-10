import { randomUUID } from 'node:crypto';
import { SignJWT, exportJWK, calculateJwkThumbprint } from 'jose';
import { CoreError } from '../../core/errors.mjs';
import { safeError } from '../../mcp/errors.mjs';

const statuses = new Set(['pending_approval', 'approved', 'executing', 'succeeded', 'failed', 'outcome_unknown', 'reconciled_succeeded', 'reconciled_failed', 'rejected', 'expired', 'cancelled']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ApprovalServiceClient {
  constructor({ baseUrl, privateKey, audience = 'approval-api', fetch: fetchImpl = fetch }) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/' || !privateKey) throw new Error('Approval Service requires a configured HTTPS origin and signing key');
    this.baseUrl = url.origin;
    this.privateKey = privateKey;
    this.audience = audience;
    this.fetch = fetchImpl;
  }

  async post(path, body, signal) {
    try {
      signal?.throwIfAborted();
      const jwk = await exportJWK(this.privateKey);
      if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519') throw new Error('Invalid signing key');
      const now = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({ iss: 'landing-engine', aud: this.audience, iat: now, exp: now + 60, jti: randomUUID() })
        .setProtectedHeader({ alg: 'EdDSA', typ: 'gxg-svc+jwt', kid: await calculateJwkThumbprint(jwk) }).sign(this.privateKey);
      const response = await this.fetch(this.baseUrl + path, {
        method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body),
      });
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 65536) throw new Error('Response too large');
        chunks.push(chunk);
      }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!response.ok) {
        const code = ({ 400: 'invalid_input', 403: 'permission_denied', 404: 'not_found', 409: 'conflict', 423: 'effect_disabled', 429: 'rate_limited' })[response.status] ?? 'temporarily_unavailable';
        const safe = safeError({ code, retry_after_s: data.retry_after_s });
        throw Object.assign(new CoreError(safe.code, safe.message), safe);
      }
      return data;
    } catch (error) {
      if (error instanceof CoreError) throw error;
      throw new CoreError('temporarily_unavailable', 'Approval Service unavailable');
    }
  }

  async create(intent, { signal } = {}) {
    const result = await this.post('/v1/intents', intent, signal);
    if (!uuid.test(result.intent_id) || !statuses.has(result.status)) throw new CoreError('temporarily_unavailable', 'Invalid Approval Service response');
    return { intent_id: result.intent_id, status: result.status };
  }

  async dispatch(executionId, executionToken) {
    if (!uuid.test(executionId)) throw new CoreError('invalid_input', 'Invalid execution ID');
    const result = await this.post(`/v1/executions/${executionId}/dispatch`, { execution_token: executionToken });
    if (!Number.isFinite(Date.parse(result.dispatch_deadline)) || Date.parse(result.dispatch_deadline) <= Date.now()) throw new CoreError('conflict', 'Dispatch lease is not valid');
    return { dispatch_deadline: result.dispatch_deadline };
  }
}
