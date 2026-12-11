import { reject, relativePath } from './profile-source.mjs';
import { slug, profileClientId, profileVersion, latestVersion, readProfileBundle } from './profile-bundle.mjs';
import { sha256 } from './validate-profile.mjs';
import { setImmediate } from 'node:timers/promises';

const defaults = Object.freeze({
  maxFileBytes: 32 * 1024 * 1024, maxBundleBytes: 64 * 1024 * 1024,
  maxFiles: 256, maxPages: 32, maxResponseBytes: 256 * 1024,
  readTimeoutMs: 20_000, operationTimeoutMs: 60_000,
});
const unavailable = () => reject('temporarily_unavailable', 'Hub profile storage is unavailable');
const limitExceeded = () => reject('invalid_input', 'Hub profile read exceeds its configured limit');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;

// Never propagate errors from a transport: they may include credentials or tickets.
async function transport(run) {
  try { return await run(); } catch { unavailable(); }
}

async function bounded(run, timeoutMs, parentSignal) {
  const controller = new AbortController();
  const signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal;
  let timer, onAbort;
  const deadline = new Promise((_, rejectPromise) => {
    onAbort = () => { try { unavailable(); } catch (error) { rejectPromise(error); } };
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => controller.abort(), timeoutMs);
  });
  try {
    if (signal.aborted) unavailable();
    return await Promise.race([Promise.resolve().then(() => run(signal)), deadline]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    controller.abort();
  }
}

/**
 * @implements {import('./profile-source.mjs').ProfileSource}
 * Provisional file-storage-v1 boundary; see README before supplying transports.
 */
export class HubStorageProfileSource {
  #tenant;
  #space;
  #url;
  #config;
  #createMcpClient;
  #readTicket;
  #limits;
  #seen = new Map();

  constructor({ tenant, space, mcpUrl, config = process.env, createMcpClient, readTicket, limits = {} }) {
    let url;
    try { url = new URL(mcpUrl); } catch { reject('invalid_input', 'A Hub MCP URL is required'); }
    if (!slug(tenant) || !slug(space) || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || !/^\/servers\/[A-Za-z0-9_-]+\/mcp$/.test(url.pathname)
      || !object(config) || typeof createMcpClient !== 'function' || typeof readTicket !== 'function')
      reject('invalid_input', 'Hub profile storage configuration is invalid');
    if (!object(limits) || Object.entries(limits).some(([key, value]) => !Object.hasOwn(defaults, key)
      || !Number.isSafeInteger(value) || value < 1 || value > defaults[key]))
      reject('invalid_input', 'Hub profile read limits are invalid');
    this.#tenant = tenant; this.#space = space; this.#url = url.href; this.#config = config;
    this.#createMcpClient = createMcpClient; this.#readTicket = readTicket;
    this.#limits = { ...defaults, ...limits };
  }

  async #session(run) {
    return bounded(async signal => {
      let client;
      try {
        const token = await transport(() => this.#config.HUB_AGENT_TOKEN);
        if (!text(token, 16_384) || /\s/.test(token)) unavailable();
        client = await bounded(childSignal => transport(async () => {
          const connection = await this.#createMcpClient({
            url: this.#url, headers: { Authorization: `Bearer ${token}` },
            principal: `agent:${this.#tenant}:landing-engine`, signal,
            maxResponseBytes: this.#limits.maxResponseBytes,
          });
          if (childSignal.aborted) {
            Promise.resolve().then(() => connection?.close()).catch(() => {});
            unavailable();
          }
          return connection;
        }), this.#limits.readTimeoutMs, signal);
        if (typeof client?.callTool !== 'function' || typeof client?.close !== 'function') unavailable();
        return await run(client, signal);
      } finally {
        if (client) {
          try { await bounded(() => transport(() => client.close()), 1000); } catch { /* Already closed or unavailable. */ }
        }
      }
    }, this.#limits.operationTimeoutMs);
  }

  async #call(client, name, args, signal) {
    const result = await bounded(childSignal => transport(() => client.callTool({
      name, arguments: { space: this.#space, ...args },
    }, undefined, { signal: childSignal, timeout: this.#limits.readTimeoutMs })), this.#limits.readTimeoutMs, signal);
    if (!object(result)) unavailable();
    const serialized = await transport(() => JSON.stringify(result));
    if (typeof serialized !== 'string') unavailable();
    if (Buffer.byteLength(serialized) > this.#limits.maxResponseBytes) limitExceeded();
    if (result.isError === true) {
      if (['not_found', 'resource_forbidden', 'permission_denied'].includes(result.structuredContent?.code))
        reject('not_found', 'Profile not found');
      unavailable();
    }
    if ((result.isError !== undefined && result.isError !== false) || !object(result.structuredContent)) unavailable();
    return result.structuredContent;
  }

  #metadata(value) {
    if (!object(value) || !text(value.id, 256) || !text(value.path, 200)
      || !Number.isSafeInteger(value.size) || value.size < 0 || typeof value.sha256 !== 'string'
      || !/^[a-f0-9]{64}$/.test(value.sha256)) unavailable();
    relativePath(value.path);
    if (value.size > this.#limits.maxFileBytes) limitExceeded();
    return { id: value.id, path: value.path, size: value.size, sha256: value.sha256 };
  }

  async #list(client, selector, signal) {
    const items = new Map(), ids = new Set(), cursors = new Set();
    let cursor, size = 0;
    for (let page = 0; page < this.#limits.maxPages; page++) {
      const result = await this.#call(client, selector.path ? 'files.objects.search' : 'files.objects.list', {
        ...selector, ...(cursor === undefined ? {} : { cursor }), limit: Math.min(100, this.#limits.maxFiles),
      }, signal);
      if (!Array.isArray(result.items) || result.items.length > Math.min(100, this.#limits.maxFiles)
        || !Array.isArray(result.partial_reasons) || result.partial_reasons.length !== 0
        || !Array.isArray(result.source_refs) || typeof result.complete !== 'boolean'
        || (result.next_cursor !== null && !text(result.next_cursor, 1024))) unavailable();
      for (const item of result.items) {
        const entry = this.#metadata(item);
        if (selector.path ? entry.path !== selector.path : !entry.path.startsWith(selector.prefix)) unavailable();
        if (items.has(entry.path) || ids.has(entry.id)) reject('conflict', 'Hub profile listing contains duplicate objects');
        items.set(entry.path, entry); ids.add(entry.id); size += entry.size;
        if (items.size > this.#limits.maxFiles || size > this.#limits.maxBundleBytes) limitExceeded();
      }
      if (result.next_cursor === null) {
        if (!result.complete) unavailable();
        return items;
      }
      if (result.complete || cursors.has(result.next_cursor)) unavailable();
      cursors.add(result.next_cursor); cursor = result.next_cursor;
    }
    limitExceeded();
  }

  async #read(client, entry, signal, maxBytes = this.#limits.maxFileBytes) {
    if (entry.size > maxBytes) limitExceeded();
    const result = await this.#call(client, 'files.objects.get', { object_id: entry.id }, signal);
    const current = this.#metadata(result.object);
    if (Object.keys(entry).some(key => current[key] !== entry[key])) reject('conflict', 'Hub profile object changed during its read');
    if (!text(result.ticket, 16_384)) unavailable();
    return bounded(async childSignal => {
      const stream = await transport(() => this.#readTicket({ ticket: result.ticket, signal: childSignal, maxBytes: entry.size }));
      const iterator = await transport(() => stream[Symbol.asyncIterator]());
      const bytes = Buffer.alloc(entry.size);
      let size = 0, chunks = 0;
      const cancel = () => { Promise.resolve().then(() => iterator.return?.()).catch(() => {}); };
      childSignal.addEventListener('abort', cancel, { once: true });
      try {
        while (true) {
          if (childSignal.aborted) unavailable();
          const part = await transport(() => iterator.next());
          if (childSignal.aborted) unavailable();
          if (!object(part)) unavailable();
          if (part.done) break;
          if (!(part.value instanceof Uint8Array)) unavailable();
          const offset = size;
          size += part.value.byteLength;
          if (size > entry.size) reject('conflict', 'Hub profile object size mismatch');
          bytes.set(part.value, offset);
          // Keep the deadline runnable even if a transport yields tiny chunks synchronously.
          if (++chunks % 64 === 0) await setImmediate();
        }
      } finally {
        // Cancellation must not wait for a transport's stalled iterator cleanup.
        childSignal.removeEventListener('abort', cancel);
        cancel();
      }
      if (size !== entry.size) reject('conflict', 'Hub profile object size mismatch');
      if (sha256(bytes) !== entry.sha256) reject('conflict', 'Hub profile object checksum mismatch');
      return bytes;
    }, this.#limits.readTimeoutMs, signal);
  }

  async latest(args) {
    const clientPath = `clients/${profileClientId(args, this.#tenant)}`, path = `${clientPath}/latest.json`;
    return this.#session(async (client, signal) => {
      const items = await this.#list(client, { path }, signal);
      if (!items.has(path)) reject('not_found', 'Profile not found');
      return latestVersion(await this.#read(client, items.get(path), signal, 4096));
    });
  }

  async get(args) {
    const clientPath = `clients/${profileClientId(args, this.#tenant)}`;
    profileVersion(args);
    const directory = `${clientPath}/v${args.version}`, prefix = `${directory}/`;
    return this.#session(async (client, signal) => {
      const items = await this.#list(client, { prefix }, signal);
      if (items.size === 0) reject('not_found', 'Profile not found');
      return readProfileBundle({
        args, directory, seen: this.#seen,
        listPaths: async () => [...items.keys()].map(path => relativePath(path.slice(prefix.length))),
        readFile: async path => {
          relativePath(path);
          const entry = items.get(`${prefix}${path}`);
          if (!entry) reject('conflict', 'Profile version is incomplete');
          return this.#read(client, entry, signal, path === 'CHECKSUMS.sha256' ? Math.min(256 * 1024, this.#limits.maxFileBytes) : undefined);
        },
      });
    });
  }
}
