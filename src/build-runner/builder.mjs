import { chmod, lstat, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { constants, fstatSync, openSync, writeSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyTree, jobName, maxBytes, maxFiles, safePath } from './container.mjs';
import { runProcess } from './process.mjs';

// Builder container entrypoint: take one job, build it, write one result, exit. Exiting ends the container's PID
// namespace and closes the job's "alive" FIFO, which is how the engine learns that no process of the job is left.
const astroWorker = fileURLToPath(new URL('../adapters/catalogue/worker.mjs', import.meta.url));
const preload = fileURLToPath(new URL('./preload.mjs', import.meta.url));
const modules = fileURLToPath(new URL('../../node_modules', import.meta.url));

// Claim a job with an exclusive marker in its own result directory, then hold the write end of its FIFO
// (until this process exits) before anything of the job runs. A job someone already claimed is never taken again.
async function claimJob(jobsDirectory, resultsDirectory, pollMs) {
  for (;;) {
    for (const id of (await readdir(jobsDirectory)).filter(name => jobName.test(name))) {
      try { await writeFile(join(resultsDirectory, id, 'taken'), '', { flag: 'wx' }); }
      catch { continue; }
      try {
        const alive = openSync(join(jobsDirectory, id, 'alive'), constants.O_WRONLY | constants.O_NONBLOCK);
        if (!fstatSync(alive).isFIFO()) throw Error();
        writeSync(alive, 'S');
        return { id, alive };
      } catch { throw Error('The claimed job has no engine waiting for it'); }
    }
    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
}

async function readOutput(dist) {
  const files = {};
  let total = 0, count = 0;
  const walk = async (directory, prefix) => {
    if (!(await lstat(directory)).isDirectory()) throw Error();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (++count > maxFiles) throw Error();
      const path = prefix + entry.name;
      if (entry.isDirectory()) await walk(join(directory, entry.name), `${path}/`);
      else if (entry.isFile() && safePath(path)) {
        const bytes = await readFile(join(directory, entry.name));
        if ((total += bytes.length) > maxBytes) throw Error();
        files[path] = bytes.toString('base64');
      } else throw Error();
    }
  };
  await walk(dist, '');
  if (!Object.keys(files).length) throw Error();
  return files;
}

// Returns whether the build succeeded and the claimed FIFO descriptor. The entrypoint exits, which closes it.
export async function runOneJob({ jobsDirectory, resultsDirectory, workDirectory, timeoutMs = 120000, pollMs = 200, worker = astroWorker }) {
  if (![jobsDirectory, resultsDirectory, workDirectory].every(path => isAbsolute(path ?? ''))) throw Error('Absolute directories are required');
  const { id, alive } = await claimJob(jobsDirectory, resultsDirectory, pollMs);
  // The permission model compares resolved paths.
  const work = join(await realpath(workDirectory), id);
  let result = { id, ok: false };
  try {
    await copyTree(join(jobsDirectory, id), work, { skip: ['alive'], dirMode: 0o700, fileMode: 0o600 });
    await symlink(modules, join(work, 'node_modules'), 'dir');
    // Node's permission model confines the build's own file writes to its work directory and denies
    // subprocesses and workers; the network tripwire is preloaded. The container is the OS boundary.
    await runProcess({ command: process.execPath, cwd: work, timeoutMs, args: ['--permission', '--allow-fs-read=*',
      `--allow-fs-write=${work}`, '--allow-addons', '--import', preload, worker, work] });
    result = { id, ok: true, files: await readOutput(join(work, 'dist')) };
  } catch { result = { id, ok: false }; }
  const temporary = join(resultsDirectory, id, '.result.json');
  await writeFile(temporary, JSON.stringify(result));
  await chmod(temporary, 0o640);
  await rename(temporary, join(resultsDirectory, id, 'result.json'));
  await rm(work, { recursive: true, force: true });
  return { ok: result.ok, alive };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [jobsDirectory, resultsDirectory, workDirectory, timeout] = process.argv.slice(2);
  try {
    await runOneJob({ jobsDirectory, resultsDirectory, workDirectory, timeoutMs: Number(timeout) || 120000 });
    process.exit(0);
  } catch {
    console.error('Builder failed before writing a result');
    process.exit(1);
  }
}
