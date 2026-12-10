import { mkdir, open, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

// Atomic on a single host's local filesystem; replicas on other hosts need a shared transactional store.
export class FileReplayStore {
  constructor(directory) { this.directory = directory; }
  async consume(key, expiresAt) {
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return false;
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const lockPath = join(this.directory, 'replay.lock');
    const recordsPath = join(this.directory, 'replay.json');
    const temporary = join(this.directory, `replay.${randomUUID()}.tmp`);
    let lock;
    const deadline = Date.now() + 2000;
    while (!lock) {
      try { lock = await open(lockPath, 'wx', 0o600); }
      catch (error) {
        if (error.code !== 'EEXIST' || Date.now() >= deadline) throw new Error('Replay store unavailable');
        await setTimeout(10);
      }
    }
    try {
      let entries = {};
      try {
        const text = await readFile(recordsPath, 'utf8');
        if (text.length > 10000000) throw new Error('Invalid replay store');
        entries = JSON.parse(text);
        if (!entries || Array.isArray(entries) || typeof entries !== 'object' || Object.values(entries).some(value => !Number.isSafeInteger(value))) throw new Error('Invalid replay store');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const now = Date.now();
      for (const [id, expiry] of Object.entries(entries)) if (expiry <= now) delete entries[id];
      const id = createHash('sha256').update(key).digest('hex');
      if (Object.hasOwn(entries, id) || Object.keys(entries).length >= 100000 || expiresAt <= now) return false;
      entries[id] = expiresAt;
      await writeFile(temporary, JSON.stringify(entries), { mode: 0o600, flag: 'wx', flush: true });
      await rename(temporary, recordsPath);
      return true;
    } finally {
      await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
      await lock.close();
      await unlink(lockPath);
    }
  }
}
