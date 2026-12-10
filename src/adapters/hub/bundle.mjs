import { readFile, writeFile, rename } from 'node:fs/promises';
import { verify, randomUUID } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import { CoreError } from '../../core/errors.mjs';
import bundleSchema from '../../../schemas/hub/grants-bundle.schema.json' with { type: 'json' };
import policySchema from '../../../schemas/hub/approval-policy.schema.json' with { type: 'json' };
import manifestSchema from '../../../schemas/hub/gxg-manifest.schema.json' with { type: 'json' };
import registrySchema from '../../../schemas/hub/platform-registry.schema.json' with { type: 'json' };
import grantsSchema from '../../../schemas/hub/resource-grants.schema.json' with { type: 'json' };

const ajv = new Ajv2020({ strict: false });
ajv.addFormat('date-time', value => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value)));
for (const schema of [policySchema, manifestSchema, registrySchema, grantsSchema]) ajv.addSchema(schema);
const validBundle = ajv.compile(bundleSchema);
const unavailable = () => new CoreError('temporarily_unavailable', 'Verified policy bundle unavailable');

export class SignedBundle {
  #document;
  #checkedAt = 0;
  #pending;
  constructor({ bundlePath, signaturePath, highWaterPath, trustedKeys }) {
    if (!bundlePath || !signaturePath || !highWaterPath || !trustedKeys || !Object.keys(trustedKeys).length) throw new Error('Bundle paths, persistent high-water mark and pinned public keys are required');
    this.bundlePath = bundlePath;
    this.signaturePath = signaturePath;
    this.highWaterPath = highWaterPath;
    this.trustedKeys = new Map(Object.entries(trustedKeys));
    if ([...this.trustedKeys.values()].some(key => key.type !== 'public' || key.asymmetricKeyType !== 'ed25519')) throw new Error('Bundle trust keys must be Ed25519 public keys');
  }

  reload() {
    if (this.#pending) return this.#pending;
    this.#pending = this.#reload().finally(() => { this.#pending = undefined; });
    return this.#pending;
  }

  async #reload() {
    try {
      const [bytes, signatureBytes] = await Promise.all([readFile(this.bundlePath), readFile(this.signaturePath)]);
      if (bytes.length > 10485760 || signatureBytes.length > 4096) throw unavailable();
      const signature = JSON.parse(signatureBytes);
      const key = this.trustedKeys.get(signature.kid);
      if (signature.alg !== 'EdDSA' || !key || !/^[A-Za-z0-9_-]{86}$/.test(signature.sig ?? '')
        || !verify(null, bytes, key, Buffer.from(signature.sig, 'base64url'))) throw unavailable();
      const document = JSON.parse(bytes);
      if (!validBundle(document)) throw unavailable();
      const builtAt = Date.parse(document.built_at);
      if (builtAt > Date.now() + 5000 || Date.now() - builtAt > 86400000) throw unavailable();
      let watermark = 0;
      try {
        watermark = Number(await readFile(this.highWaterPath, 'utf8'));
        if (!Number.isSafeInteger(watermark) || watermark <= 0) throw unavailable();
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (builtAt < Math.max(watermark, Date.parse(this.#document?.built_at) || 0)) throw unavailable();
      if (builtAt > watermark) {
        const temporary = `${this.highWaterPath}.${randomUUID()}`;
        await writeFile(temporary, String(builtAt), { mode: 0o600, flag: 'wx' });
        await rename(temporary, this.highWaterPath);
      }
      this.#document = document;
      this.#checkedAt = Date.now();
    } catch {
      this.#document = undefined;
      this.#checkedAt = Date.now();
      throw unavailable();
    }
  }

  async current() {
    if (Date.now() - this.#checkedAt >= 60000) {
      try { await this.reload(); } catch { return null; }
    }
    if (!this.#document || Date.now() - Date.parse(this.#document.built_at) > 86400000) return null;
    return structuredClone(this.#document);
  }

  async ready() { return await this.current() !== null; }
}
