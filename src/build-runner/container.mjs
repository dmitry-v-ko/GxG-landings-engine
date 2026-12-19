import { chmod, lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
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

// Read a regular file through one descriptor, refusing it before allocation if it exceeds `limit`.
export async function readBounded(path, limit) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw new BuildError();
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== info.size) throw new BuildError();
    return bytes.subarray(0, info.size);
  } finally { await handle.close(); }
}

// Copy a regular-file tree; symlinks and special files are refused, and every size is checked before reading.
// `skip` names top-level entries left out; `deadline` bounds the whole copy.
export async function copyTree(from, to, { skip = [], dirMode = 0o2750, fileMode = 0o640, deadline = Infinity } = {}) {
  let total = 0, count = 0;
  const walk = async (source, target, top) => {
    await mkdir(target);
    await chmod(target, dirMode);
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (top && skip.includes(entry.name)) continue;
      if (++count > maxFiles || Date.now() > deadline) throw new BuildError();
      const path = join(source, entry.name);
      if (entry.isDirectory()) await walk(path, join(target, entry.name), false);
      else if (entry.isFile()) {
        const bytes = await readBounded(path, maxBytes - total);
        total += bytes.length;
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
// left" proves that no process of that job survives. A build can only add writers or data, which delays, never
// forges, the end. One bounded read per poll: `started` when the builder's mark arrives, `alive` unless EOF.
function writers(fd) {
  try {
    const read = readSync(fd, Buffer.alloc(64), 0, 64, null);
    return { started: read > 0, alive: read > 0 };
  } catch (error) { if (error.code === 'EAGAIN') return { started: false, alive: true }; throw error; }
}

export class ContainerBuilder {
  #queue = Promise.resolve();

  constructor({ jobsDirectory, resultsDirectory, timeoutMs = 120000, waitMs = 30000, pollMs = 200, mkfifo = '/usr/bin/mkfifo' } = {}) {
    if (!isAbsolute(jobsDirectory ?? '') || !isAbsolute(resultsDirectory ?? '') || !isAbsolute(mkfifo) || !(timeoutMs > 0)) throw new BuildError();
    Object.assign(this, { jobsDirectory, resultsDirectory, timeoutMs, waitMs, pollMs, mkfifo });
  }

  // The builder takes one job at a time, so publications queue here. `deadline` (epoch ms) is the caller's
  // end-to-end budget; time spent queued counts against it.
  // A request whose budget ends while it waits leaves the queue and is never issued.
  async runBuild({ root, deadline = Infinity }) {
    const previous = this.#queue;
    let release;
    this.#queue = previous.then(() => new Promise(resolve => { release = resolve; }));
    let timer;
    try {
      const turn = await Promise.race([previous.then(() => true), new Promise(resolve => {
        if (deadline !== Infinity) timer = setTimeout(resolve, Math.max(0, deadline - Date.now()), false);
      })]);
      if (!turn || Date.now() > deadline) throw new BuildError();
      return await this.#run(root, deadline);
    } finally {
      clearTimeout(timer);
      // The next request still waits for `previous` too, so leaving early never lets it overtake a running job.
      previous.then(() => release());
    }
  }

  // Issue nothing while any earlier job, also one from before an engine restart, may still have a process:
  // retire every claimable job, then wait until no job FIFO has a writer. Only then clear both directories.
  async #drain(deadline) {
    const jobs = this.jobsDirectory;
    for (const name of await readdir(jobs)) if (jobName.test(name)) await rename(join(jobs, name), join(jobs, `.done-${name}`));
    for (;;) {
      let alive = false;
      for (const name of await readdir(jobs)) {
        let fd;
        try { fd = openSync(join(jobs, name, 'alive'), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW); }
        catch { continue; }
        try { alive ||= !fstatSync(fd).isFIFO() || writers(fd).alive; } finally { closeSync(fd); }
      }
      if (!alive) break;
      if (Date.now() > deadline) throw new BuildError();
      await sleep(this.pollMs);
    }
    for (const directory of [jobs, this.resultsDirectory])
      for (const name of await readdir(directory)) {
        if (Date.now() > deadline) throw new BuildError();
        await rm(join(directory, name), { recursive: true, force: true });
      }
  }

  async #run(root, budget) {
    // One deadline for the whole job, never later than the caller's: earlier jobs' exit, preparation, pickup
    // after the builder's restart, the build, reading and checking the result, and writing dist/.
    const deadline = Math.min(budget, Date.now() + this.waitMs + this.timeoutMs);
    const check = () => { if (Date.now() > deadline) throw new BuildError(); };
    const id = randomUUID();
    const staging = join(this.jobsDirectory, `.${id}`);
    const job = join(this.jobsDirectory, id);
    const retired = join(this.jobsDirectory, `.done-${id}`);
    const output = join(this.resultsDirectory, id);
    let fd = null, stopped = false, writing = false;
    try {
      if (!isAbsolute(root)) throw new BuildError();
      check();
      await this.#drain(deadline);
      await copyTree(root, staging, { skip: ['node_modules'], deadline });
      check();
      await run(this.mkfifo, ['-m', '0620', join(staging, 'alive')], { env: {}, timeout: Math.max(1, deadline - Date.now()) });
      await chmod(join(staging, 'alive'), 0o620);
      fd = openSync(join(staging, 'alive'), constants.O_RDONLY | constants.O_NONBLOCK);
      // This job's own answer location: the builder group may write here, never in the results root.
      await mkdir(output);
      await chmod(output, 0o2770);
      check();
      await rename(staging, job);
      let started = false;
      for (;;) {
        const state = writers(fd);
        started ||= state.started;
        if (started && !state.alive) break;
        check();
        await sleep(this.pollMs);
      }
      // No builder may claim the job now; then the job must still have no writer.
      await rename(job, retired);
      if (writers(fd).alive) throw new BuildError();
      stopped = true;
      check();
      const files = parseResult(await readBounded(join(output, 'result.json'), maxResultBytes), id);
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
      // Cleanup is separate from the budget. A job not seen to stop stays retired with its FIFO, for the next
      // drain (in this process or after a restart) to wait on.
      if (fd !== null) closeSync(fd);
      await rm(staging, { recursive: true, force: true }).catch(() => {});
      await rename(job, retired).catch(() => {});
      if (stopped) for (const path of [retired, output]) await rm(path, { recursive: true, force: true }).catch(() => {});
    }
  }
}
