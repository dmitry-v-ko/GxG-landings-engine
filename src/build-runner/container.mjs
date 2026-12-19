import { chmod, lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { closeSync, constants, openSync, readSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join } from 'node:path';
import { BuildError } from './process.mjs';

// One build job crosses two shared directories: the engine writes jobs/<id>/ and creates results/<id>/, the builder
// container (no network, own uid, read-only root) answers in results/<id>/result.json. See README "Container builder".
export const jobName = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const maxBytes = 64 * 1024 * 1024;
export const maxFiles = 2000;
const maxResultBytes = Math.ceil(maxBytes / 3) * 4 + 1024 * 1024;
const segment = /^[A-Za-z0-9_@~+=-][A-Za-z0-9._@~+=-]*$/;
const run = promisify(execFile);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export const safePath = path => typeof path === 'string' && path.length <= 512 && path.split('/').every(part => segment.test(part));

// Copy a regular-file tree; symlinks and special files are refused. `skip` names top-level entries left out.
export async function copyTree(from, to, { skip = [], dirMode = 0o2750, fileMode = 0o640 } = {}) {
  let total = 0, count = 0;
  const walk = async (source, target, top) => {
    await mkdir(target);
    await chmod(target, dirMode);
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (top && skip.includes(entry.name)) continue;
      if (++count > maxFiles) throw new BuildError();
      const path = join(source, entry.name);
      if (entry.isDirectory()) await walk(path, join(target, entry.name), false);
      else if (entry.isFile()) {
        const bytes = await readFile(path);
        if ((total += bytes.length) > maxBytes) throw new BuildError();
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
  if (!entries.length || entries.length > maxFiles) throw new BuildError();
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

// The job's "alive" FIFO: the engine holds the read end, the builder's PID 1 opens the write end before any
// catalogue code starts and keeps it until it exits. Its exit ends the container's PID namespace, so "no writer
// left" proves that no process of that job survives. A build can only add writers, which delays, never forges, EOF.
function writers(fd) {
  const buffer = Buffer.alloc(64);
  let started = false;
  for (;;) {
    try { if (readSync(fd, buffer, 0, buffer.length, null) === 0) return { started, alive: false }; started = true; }
    catch (error) { if (error.code === 'EAGAIN') return { started, alive: true }; throw error; }
  }
}

async function readOnce(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxResultBytes) throw new BuildError();
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== info.size) throw new BuildError();
    return bytes.subarray(0, info.size);
  } finally { await handle.close(); }
}

export class ContainerBuilder {
  #queue = Promise.resolve();
  #live = null; // read end of a job whose builder was not yet seen to stop

  constructor({ jobsDirectory, resultsDirectory, timeoutMs = 120000, waitMs = 30000, pollMs = 200, mkfifo = '/usr/bin/mkfifo' } = {}) {
    if (!isAbsolute(jobsDirectory ?? '') || !isAbsolute(resultsDirectory ?? '') || !isAbsolute(mkfifo) || !(timeoutMs > 0)) throw new BuildError();
    Object.assign(this, { jobsDirectory, resultsDirectory, timeoutMs, waitMs, pollMs, mkfifo });
  }

  // The builder takes one job at a time, so publications queue here.
  runBuild({ root }) {
    const job = this.#queue.then(() => this.#run(root));
    this.#queue = job.catch(() => {});
    return job;
  }

  // Wait until no process of the previous job is left; until then no new job is issued and nothing is cleaned.
  async #drain(deadline) {
    while (this.#live) {
      if (!writers(this.#live).alive) { closeSync(this.#live); this.#live = null; break; }
      if (Date.now() > deadline) throw new BuildError();
      await sleep(this.pollMs);
    }
    for (const directory of [this.jobsDirectory, this.resultsDirectory])
      for (const name of await readdir(directory)) await rm(join(directory, name), { recursive: true, force: true });
  }

  async #run(root) {
    // One deadline for the whole job: the previous job's exit, pickup after the builder's restart, the build,
    // reading and checking the result, and writing dist/.
    const deadline = Date.now() + this.waitMs + this.timeoutMs;
    const check = () => { if (Date.now() > deadline) throw new BuildError(); };
    const id = randomUUID();
    const staging = join(this.jobsDirectory, `.${id}`);
    const job = join(this.jobsDirectory, id);
    const output = join(this.resultsDirectory, id);
    let fd = null, stopped = false, writing = false;
    try {
      if (!isAbsolute(root)) throw new BuildError();
      await this.#drain(deadline);
      await copyTree(root, staging, { skip: ['node_modules'] });
      await run(this.mkfifo, ['-m', '0620', join(staging, 'alive')], { env: {}, timeout: 10000 });
      await chmod(join(staging, 'alive'), 0o620);
      fd = openSync(join(staging, 'alive'), constants.O_RDONLY | constants.O_NONBLOCK);
      // This job's own answer location: the builder group may write here, never in the results root.
      await mkdir(output);
      await chmod(output, 0o2770);
      await rename(staging, job);
      let started = false;
      for (;;) {
        const state = writers(fd);
        started ||= state.started;
        if (started && !state.alive) break;
        check();
        await sleep(this.pollMs);
      }
      // No new builder may open the job now; then the job must still have no writer.
      await rm(job, { recursive: true, force: true });
      if (writers(fd).alive) throw new BuildError();
      stopped = true;
      check();
      const files = parseResult(await readOnce(join(output, 'result.json')), id);
      check();
      const dist = join(root, 'dist');
      try { await lstat(dist); throw new BuildError(); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      writing = true;
      for (const [path, bytes] of Object.entries(files)) {
        check();
        await mkdir(dirname(join(dist, path)), { recursive: true });
        await writeFile(join(dist, path), bytes, { flag: 'wx' });
      }
    } catch {
      if (writing) await rm(join(root, 'dist'), { recursive: true, force: true }).catch(() => {});
      throw new BuildError();
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => {});
      await rm(job, { recursive: true, force: true }).catch(() => {});
      if (fd !== null && !stopped && writers(fd).alive) this.#live = fd;
      else {
        if (fd !== null) closeSync(fd);
        await rm(output, { recursive: true, force: true }).catch(() => {});
      }
    }
  }
}
