import { mkdir, lstat, chmod, open, readFile, rename, unlink, rmdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { PublisherError } from "./validation.mjs";

export class PrivateState {
  constructor(directory) {
    if (!directory) throw new PublisherError("invalid_input", "Private state directory is required");
    this.directory = resolve(directory);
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

  async lock(clientId, operation) {
    await this.initialize();
    const path = join(this.directory, `${clientId}.lock`);
    const deadline = Date.now() + 5000;
    for (;;) {
      try { await mkdir(path, { mode: 0o700 }); break; }
      catch (error) {
        if (error.code !== "EEXIST") throw new PublisherError("temporarily_unavailable", "Client lock cannot be acquired");
        // Never steal a stale lock: the previous process may still be publishing.
        if (Date.now() >= deadline) throw new PublisherError("rate_limited", "Client publication is locked; inspect the owner before recovery");
        await delay(25);
      }
    }
    try { return await operation(); }
    finally { await rmdir(path); }
  }
}
