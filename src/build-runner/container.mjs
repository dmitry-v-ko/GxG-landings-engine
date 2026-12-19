import { chmod, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join } from 'node:path';
import { BuildError } from './process.mjs';

// One build job crosses two shared directories: the engine writes jobs/<id>/, the builder container
// (no network, own uid, read-only root) answers with results/<id>.json. See README "Container builder".
export const jobName = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const maxBytes = 64 * 1024 * 1024;
const maxResultBytes = Math.ceil(maxBytes / 3) * 4 + 1024 * 1024;
const segment = /^[A-Za-z0-9_@~+=-][A-Za-z0-9._@~+=-]*$/;

export const safePath = path => typeof path === 'string' && path.length <= 512 && path.split('/').every(part => segment.test(part));

// Copy a regular-file tree; symlinks and special files are refused. `skip` names top-level entries left out.
export async function copyTree(from, to, { skip = [], dirMode = 0o2750, fileMode = 0o640, limit = maxBytes } = {}) {
  let total = 0;
  const walk = async (source, target, top) => {
    await mkdir(target);
    await chmod(target, dirMode);
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (top && skip.includes(entry.name)) continue;
      const path = join(source, entry.name);
      if (entry.isDirectory()) await walk(path, join(target, entry.name), false);
      else if (entry.isFile()) {
        const bytes = await readFile(path);
        if ((total += bytes.length) > limit) throw new BuildError();
        await writeFile(join(target, entry.name), bytes);
        await chmod(join(target, entry.name), fileMode);
      } else throw new BuildError();
    }
  };
  if (!(await lstat(from)).isDirectory()) throw new BuildError();
  await walk(from, to, true);
}

export function parseResult(bytes, id) {
  const result = JSON.parse(bytes.toString('utf8'));
  if (!result || typeof result !== 'object' || Array.isArray(result) || Object.keys(result).sort().join() !== 'files,id,ok'
    || result.id !== id || result.ok !== true || !result.files || typeof result.files !== 'object' || Array.isArray(result.files)) throw new BuildError();
  const entries = Object.entries(result.files);
  if (!entries.length) throw new BuildError();
  let total = 0;
  return Object.fromEntries(entries.map(([path, encoded]) => {
    if (!safePath(path) || typeof encoded !== 'string') throw new BuildError();
    const bytes = Buffer.from(encoded, 'base64');
    // Node decodes loosely; only canonical base64 is accepted.
    if (bytes.toString('base64') !== encoded) throw new BuildError();
    if ((total += bytes.length) > maxBytes) throw new BuildError();
    return [path, bytes];
  }));
}

export class ContainerBuilder {
  #queue = Promise.resolve();

  constructor({ jobsDirectory, resultsDirectory, timeoutMs = 120000, waitMs = 30000, pollMs = 200 } = {}) {
    if (!isAbsolute(jobsDirectory ?? '') || !isAbsolute(resultsDirectory ?? '') || !(timeoutMs > 0)) throw new BuildError();
    Object.assign(this, { jobsDirectory, resultsDirectory, timeoutMs, waitMs, pollMs });
  }

  // The builder takes one job at a time, so publications queue here.
  runBuild({ root }) {
    const run = this.#queue.then(() => this.#run(root));
    this.#queue = run.catch(() => {});
    return run;
  }

  async #purge() {
    for (const directory of [this.jobsDirectory, this.resultsDirectory])
      for (const name of await readdir(directory)) await rm(join(directory, name), { recursive: true, force: true });
  }

  async #run(root) {
    const id = randomUUID();
    const job = join(this.jobsDirectory, id);
    const result = join(this.resultsDirectory, `${id}.json`);
    try {
      if (!isAbsolute(root)) throw new BuildError();
      // Only one engine uses these directories: anything left is from an abandoned job.
      await this.#purge();
      await copyTree(root, join(this.jobsDirectory, `.${id}`), { skip: ['node_modules'] });
      await rename(join(this.jobsDirectory, `.${id}`), job);
      // Wait for the builder's restart and queue as well as for the build itself.
      const deadline = Date.now() + this.waitMs + this.timeoutMs;
      for (;;) {
        try { if ((await stat(result)).isFile()) break; }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (Date.now() > deadline) throw new BuildError();
        await new Promise(resolve => setTimeout(resolve, this.pollMs));
      }
      const info = await lstat(result);
      if (!info.isFile() || info.size > maxResultBytes) throw new BuildError();
      const files = parseResult(await readFile(result), id);
      const dist = join(root, 'dist');
      try { await lstat(dist); throw new BuildError(); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      for (const [path, bytes] of Object.entries(files)) {
        await mkdir(dirname(join(dist, path)), { recursive: true });
        await writeFile(join(dist, path), bytes, { flag: 'wx' });
      }
    } catch { throw new BuildError(); }
    finally {
      await rm(job, { recursive: true, force: true });
      await rm(join(this.jobsDirectory, `.${id}`), { recursive: true, force: true });
      await rm(result, { force: true });
    }
  }
}
