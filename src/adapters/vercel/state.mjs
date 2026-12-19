import { mkdir, lstat, chmod, open, readFile, rename, unlink, rmdir, readdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { PublisherError } from "./validation.mjs";

export class PrivateState {
  constructor(directory, { buildTimeoutMs = 120000, staleMarginMs = 30000, lockWaitMs = 5000 } = {}) {
    if (!directory) throw new PublisherError("invalid_input", "Private state directory is required");
    if (![buildTimeoutMs, staleMarginMs, lockWaitMs].every(value => Number.isSafeInteger(value) && value > 0)) {
      throw new PublisherError("invalid_input", "Lock timeouts must be positive integers");
    }
    this.directory = resolve(directory);
    this.staleAfterMs = buildTimeoutMs + staleMarginMs;
    this.lockWaitMs = lockWaitMs;
  }

  async initialize() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const info = await lstat(this.directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new PublisherError("internal_error", "Unsafe private state directory");
    await chmod(this.directory, 0o700);
  }

  async read(clientId) {
    try {
      const path = join(this.directory, `${clientId}.json`);
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077)) throw Error("unsafe");
      const state = JSON.parse(await readFile(path, "utf8"));
      if (state.version !== 1 || !state.live || !Array.isArray(state.attempts)) throw Error("invalid");
      return state;
    } catch (error) {
      if (error.code === "ENOENT") return { version: 1, live: { buildId: null, deploymentId: null, files: {}, landings: [] }, attempts: [] };
      throw new PublisherError("temporarily_unavailable", "Private publication state cannot be read");
    }
  }

  async write(clientId, state) {
    const temporary = join(this.directory, `${clientId}.${randomUUID()}.tmp`);
    try {
      const handle = await open(temporary, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify(state)); await handle.sync(); }
      finally { await handle.close(); }
      await rename(temporary, join(this.directory, `${clientId}.json`));
      const directory = await open(this.directory, "r");
      try { await directory.sync(); } finally { await directory.close(); }
    } finally { await unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; }); }
  }

  async readIdentities() {
    try {
      const path = join(this.directory, 'landing-identities.json');
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077)) throw Error('unsafe');
      const state = JSON.parse(await readFile(path, 'utf8'));
      const object = value => value && typeof value === 'object' && !Array.isArray(value);
      if (state.version !== 1 || !object(state.requests) || !object(state.landings)) throw Error('invalid');
      for (const [id, landing] of Object.entries(state.landings)) {
        if (!/^l-[a-p]{32}$/.test(id) || landing.campaign !== id || !object(landing.scope) || !object(landing.channel) || !object(landing.content)) throw Error('invalid');
      }
      for (const [key, record] of Object.entries(state.requests)) {
        if (!/^[a-f0-9]{64}$/.test(key) || !/^[a-f0-9]{64}$/.test(record.fingerprint)
          || !object(record.scope) || !object(record.input) || !object(record.publication) || !object(record.plan?.intent?.canonical_args)
          || !Object.hasOwn(state.landings, record.publication.landing_id)) throw Error('invalid');
      }
      return state;
    } catch (error) {
      if (error.code === 'ENOENT') return { version: 1, requests: {}, landings: {} };
      throw new PublisherError('temporarily_unavailable', 'Private landing identity state cannot be read');
    }
  }

  async lock(clientId, operation) {
    await this.initialize();
    const path = join(this.directory, `${clientId}.lock`);
    const token = randomUUID();
    const ownerName = `${token}.json`;
    const preparing = join(this.directory, `${clientId}.${token}.lock-preparing`);
    const deadline = Date.now() + this.lockWaitMs;
    await mkdir(preparing, { mode: 0o700 });
    try {
      await writeFile(join(preparing, ownerName), JSON.stringify({ pid: process.pid, createdAt: Date.now() }), { mode: 0o600, flag: "wx" });
      // Rename publishes a fully initialized, nonempty directory. It cannot
      // replace another owner's nonempty directory, even during stale recovery.
      for (;;) {
        try { await rename(preparing, path); break; }
        catch (error) {
          if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw new PublisherError("temporarily_unavailable", "Client lock cannot be acquired");
          if (await this.removeAbandonedLock(path)) continue;
          if (Date.now() >= deadline) throw new PublisherError("rate_limited", "Client publication is locked");
          await delay(25);
        }
      }
      try { return await operation(); }
      finally {
        await unlink(join(path, ownerName));
        // A waiting owner can atomically replace the now-empty directory.
        await rmdir(path).catch(error => { if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error; });
      }
    } finally { await rm(preparing, { recursive: true, force: true }); }
  }

  async removeAbandonedLock(path) {
    try {
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) return false;
      const names = await readdir(path);
      if (!names.length) {
        // Crash after removing the owner marker, before rmdir. A newly acquired
        // lock is always nonempty, so rmdir cannot remove its ownership marker.
        if (Date.now() - info.mtimeMs <= this.staleAfterMs) return false;
      } else {
        if (names.length !== 1 || !/^[a-f0-9-]{36}\.json$/.test(names[0])) return false;
        const owner = JSON.parse(await readFile(join(path, names[0]), "utf8"));
        if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0 || !Number.isSafeInteger(owner.createdAt)
          || Date.now() - owner.createdAt <= this.staleAfterMs) return false;
        // Age alone cannot fence an engine still inside a provider request.
        // EPERM and PID reuse are conservative: never steal from a live owner.
        try { process.kill(owner.pid, 0); return false; }
        catch (error) { if (error.code !== "ESRCH") return false; }
        // Only the contender that removes this unique marker may remove the
        // directory; competing reapers cannot delete a successor's marker.
        await unlink(join(path, names[0]));
      }
      await rmdir(path);
      return true;
    } catch (error) {
      if (["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) return false;
      throw new PublisherError("temporarily_unavailable", "Client lock cannot be recovered");
    }
  }
}
