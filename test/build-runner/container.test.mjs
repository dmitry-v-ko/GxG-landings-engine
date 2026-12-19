import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { closeSync, constants, openSync, writeSync } from 'node:fs';
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, symlink, truncate, writeFile, access, chmod } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContainerBuilder, maxFiles } from '../../src/build-runner/container.mjs';
import { runOneJob } from '../../src/build-runner/builder.mjs';
import { AstroCatalogue } from '../../src/adapters/catalogue/astro-catalogue.mjs';
import { fixture } from '../catalogue/fixture.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const missing = path => access(path).then(() => false, () => true);

async function setup(t, { timeoutMs = 20000, waitMs = 2000 } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'container-builder-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const dirs = Object.fromEntries(['jobs', 'results', 'work', 'root', 'workers'].map(name => [name, join(base, name)]));
  for (const path of Object.values(dirs)) await mkdir(path);
  await mkdir(join(dirs.root, 'src'));
  await writeFile(join(dirs.root, 'src/page.txt'), 'hello');
  const engine = new ContainerBuilder({ jobsDirectory: dirs.jobs, resultsDirectory: dirs.results, timeoutMs, waitMs, pollMs: 20 });
  // The real builder; closing the FIFO stands for the container's exit.
  const builder = async source => {
    const worker = join(dirs.workers, `w${Math.random().toString(36).slice(2)}.mjs`);
    await writeFile(worker, source);
    const { ok, alive } = await runOneJob({ jobsDirectory: dirs.jobs, resultsDirectory: dirs.results, workDirectory: dirs.work, pollMs: 20, timeoutMs, worker });
    closeSync(alive);
    return ok;
  };
  // A hostile builder: claims the job like the real one, then answers with `answer(id, resultDirectory)`.
  const forger = async (answer, { exit = true } = {}) => {
    for (;;) {
      const [id] = (await readdir(dirs.jobs)).filter(name => !name.startsWith('.'));
      if (id) {
        const alive = openSync(join(dirs.jobs, id, 'alive'), constants.O_WRONLY | constants.O_NONBLOCK);
        writeSync(alive, 'S');
        await answer(id, join(dirs.results, id));
        if (exit) closeSync(alive);
        return { id, alive };
      }
      await sleep(5);
    }
  };
  return { base, dirs, engine, builder, forger };
}

const writesDist = `import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const work = process.argv[2];
mkdirSync(work + '/dist/nested', { recursive: true });
writeFileSync(work + '/dist/index.html', '<h1>' + readFileSync(work + '/src/page.txt') + '</h1>');
writeFileSync(work + '/dist/nested/a.bin', Buffer.from([0, 1, 255]));
`;
const valid = id => JSON.stringify({ id, ok: true, files: { 'index.html': Buffer.from('<h1>x</h1>').toString('base64') } });

test('a job crosses the shared directories and returns the built files; nothing is left behind', async t => {
  const { dirs, engine, builder } = await setup(t);
  const [, ok] = await Promise.all([engine.runBuild({ root: dirs.root }), builder(writesDist)]);
  assert.equal(ok, true);
  assert.equal(await readFile(join(dirs.root, 'dist/index.html'), 'utf8'), '<h1>hello</h1>');
  assert.deepEqual(await readFile(join(dirs.root, 'dist/nested/a.bin')), Buffer.from([0, 1, 255]));
  assert.deepEqual([...await readdir(dirs.jobs), ...await readdir(dirs.results), ...await readdir(dirs.work)], []);
});

test('a build that tries network access fails and makes no connection', async t => {
  const { dirs, engine, builder } = await setup(t);
  const server = createServer(socket => { connections++; socket.destroy(); });
  let connections = 0;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address();
  for (const attempt of [`await fetch('http://127.0.0.1:${port}/')`,
    `(await import('node:net')).connect(${port}, '127.0.0.1').on('error', () => {})`]) {
    const source = `${writesDist}\ntry { ${attempt} } catch {}\nawait new Promise(r => setTimeout(r, 300));`;
    const [outcome, ok] = await Promise.allSettled([engine.runBuild({ root: dirs.root }), builder(source)]);
    assert.equal(outcome.reason?.code, 'build_failed', attempt);
    assert.equal(ok.value, false);
    assert.ok(await missing(join(dirs.root, 'dist')));
  }
  assert.equal(connections, 0);
});

test('a build that writes outside its work directory or starts a process fails', async t => {
  const { base, dirs, engine, builder } = await setup(t);
  const outside = join(base, 'outside.txt');
  for (const attempt of [`(await import('node:fs')).writeFileSync(${JSON.stringify(outside)}, 'x')`,
    `(await import('node:fs')).writeFileSync(${JSON.stringify(join(dirs.results, 'forged.json'))}, '{}')`,
    `(await import('node:child_process')).execFileSync('/bin/sh', ['-c', 'echo x > ${outside}'])`]) {
    const [outcome, ok] = await Promise.allSettled([engine.runBuild({ root: dirs.root }), builder(`${writesDist}\n${attempt}`)]);
    assert.equal(outcome.reason?.code, 'build_failed', attempt);
    assert.equal(ok.value, false);
    assert.ok(await missing(outside), attempt);
  }
  assert.deepEqual(await readdir(dirs.results), []);
});

test('the builder kills a build at its timeout; the engine gives up when no builder answers', async t => {
  const { dirs, engine, builder } = await setup(t, { timeoutMs: 500 });
  const started = Date.now();
  const [outcome, ok] = await Promise.allSettled([engine.runBuild({ root: dirs.root }), builder('for (;;) {}')]);
  assert.equal(outcome.reason?.code, 'build_failed');
  assert.equal(ok.value, false);
  assert.ok(Date.now() - started < 5000);

  const waiting = Date.now();
  await assert.rejects(engine.runBuild({ root: dirs.root }), { code: 'build_failed' });
  assert.ok(Date.now() - waiting >= 2500, 'waits for the restart allowance plus the build timeout');
  assert.deepEqual((await readdir(dirs.jobs)).filter(name => !name.startsWith('.done-')), [], 'an unclaimed job is retired, never left claimable');
});

test('a result is accepted only after the job has no process left, and the next job waits for that', async t => {
  const { dirs, engine, builder, forger } = await setup(t, { timeoutMs: 1000, waitMs: 500 });
  // A builder that answers correctly but keeps a process alive: never accepted, deadline covers the whole job.
  const started = Date.now();
  const [outcome, lingering] = await Promise.allSettled([engine.runBuild({ root: dirs.root }),
    forger((id, out) => writeFile(join(out, 'result.json'), valid(id)), { exit: false })]);
  assert.equal(outcome.reason?.code, 'build_failed');
  assert.ok(Date.now() - started < 3000);
  assert.ok(await missing(join(dirs.root, 'dist')));
  // While it lives, no job is issued and its result location is kept from the next job.
  await assert.rejects(engine.runBuild({ root: dirs.root }), { code: 'build_failed' });
  assert.deepEqual(await readdir(dirs.jobs), [`.done-${lingering.value.id}`], 'no new job, the old one cannot be claimed');
  assert.deepEqual(await readdir(dirs.results), [lingering.value.id]);
  closeSync(lingering.value.alive);
  // Once it is gone, its leftovers are cleared and the next job runs normally in a fresh location.
  const [, ok] = await Promise.all([engine.runBuild({ root: dirs.root }), builder(writesDist)]);
  assert.equal(ok, true);
  assert.equal(await readFile(join(dirs.root, 'dist/index.html'), 'utf8'), '<h1>hello</h1>');
});

test('after an engine restart no job is issued while an earlier job still has a process', async t => {
  const { dirs, engine, builder, forger } = await setup(t, { timeoutMs: 1000, waitMs: 500 });
  // The first engine process issues a job, a builder claims it and keeps running, the engine is killed.
  const module = new URL('../../src/build-runner/container.mjs', import.meta.url).href;
  const first = spawn(process.execPath, ['--input-type=module', '-e', `import { ContainerBuilder } from ${JSON.stringify(module)};
    await new ContainerBuilder({ jobsDirectory: ${JSON.stringify(dirs.jobs)}, resultsDirectory: ${JSON.stringify(dirs.results)}, waitMs: 60000 })
      .runBuild({ root: ${JSON.stringify(dirs.root)} });`], { stdio: 'ignore' });
  const { id, alive } = await forger(async () => {}, { exit: false });
  first.kill('SIGKILL');
  await once(first, 'exit');
  // A fresh engine on the same directories finds the live job, retires it and issues nothing until it ends.
  const started = Date.now();
  await assert.rejects(engine.runBuild({ root: dirs.root }), { code: 'build_failed' });
  assert.ok(Date.now() - started < 3000);
  assert.deepEqual(await readdir(dirs.jobs), [`.done-${id}`]);
  closeSync(alive);
  const [, ok] = await Promise.all([engine.runBuild({ root: dirs.root }), builder(writesDist)]);
  assert.equal(ok, true);
  assert.deepEqual([...await readdir(dirs.jobs), ...await readdir(dirs.results)], []);
});

test('one deadline covers preparation: a slow step or the caller\'s budget ends the job, inputs are bounded before reading', async t => {
  const { base, dirs } = await setup(t);
  const slow = join(base, 'slow-mkfifo');
  await writeFile(slow, '#!/bin/sh\nsleep 3\nexec /usr/bin/mkfifo "$@"\n');
  await chmod(slow, 0o755);
  const engine = new ContainerBuilder({ jobsDirectory: dirs.jobs, resultsDirectory: dirs.results, timeoutMs: 100, waitMs: 100, pollMs: 20, mkfifo: slow });
  let started = Date.now();
  await assert.rejects(engine.runBuild({ root: dirs.root }), { code: 'build_failed' });
  assert.ok(Date.now() - started < 1000, `slow preparation took ${Date.now() - started} ms`);

  const patient = new ContainerBuilder({ jobsDirectory: dirs.jobs, resultsDirectory: dirs.results, timeoutMs: 60000, pollMs: 20 });
  started = Date.now();
  await assert.rejects(patient.runBuild({ root: dirs.root, deadline: Date.now() + 300 }), { code: 'build_failed' });
  assert.ok(Date.now() - started < 1500, 'the caller\'s deadline wins over the builder\'s own');

  // A sparse 64 MiB file and too many files are refused from their metadata; no job is issued.
  await truncate(join(dirs.root, 'src/page.txt'), 64 * 1024 * 1024 + 1);
  await assert.rejects(patient.runBuild({ root: dirs.root }), { code: 'build_failed' });
  await writeFile(join(dirs.root, 'src/page.txt'), 'hello');
  for (let i = 0; i <= maxFiles; i++) await writeFile(join(dirs.root, `src/f${i}`), '');
  await assert.rejects(patient.runBuild({ root: dirs.root }), { code: 'build_failed' });
  assert.deepEqual((await readdir(dirs.jobs)).filter(name => !name.startsWith('.')), []);
});

test('each job has its own result location and is claimed once', async t => {
  const { dirs, engine, forger } = await setup(t);
  let seen;
  const [outcome] = await Promise.allSettled([engine.runBuild({ root: dirs.root }), forger(async (id, out) => {
    seen = { id, entries: await readdir(dirs.results) };
    await writeFile(join(out, 'taken'), '');
    // A second claim of the same job (a restarted builder) is refused before it touches the FIFO.
    await assert.rejects(writeFile(join(out, 'taken'), '', { flag: 'wx' }), { code: 'EEXIST' });
    await writeFile(join(out, 'result.json'), valid(id));
  })]);
  assert.equal(outcome.status, 'fulfilled');
  assert.deepEqual(seen.entries, [seen.id]);
});

test('malformed or unsafe results are refused and write nothing', async t => {
  const { base, dirs, engine, forger } = await setup(t);
  const b64 = value => Buffer.from(value).toString('base64');
  const many = Object.fromEntries(Array.from({ length: maxFiles + 1 }, (_, i) => [`f${i}.css`, b64('x')]));
  const json = make => (id, out) => writeFile(join(out, 'result.json'), make(id));
  const cases = {
    'not json': json(() => 'not json'),
    'ok false': json(id => JSON.stringify({ id, ok: false })),
    'other id': json(() => valid('00000000-0000-4000-8000-000000000000')),
    'no files': json(id => JSON.stringify({ id, ok: true, files: {} })),
    'array files': json(id => JSON.stringify({ id, ok: true, files: [] })),
    'extra key': json(id => JSON.stringify({ id, ok: true, files: { 'index.html': b64('x') }, extra: 1 })),
    'parent path': json(id => JSON.stringify({ id, ok: true, files: { '../escape.html': b64('x') } })),
    'absolute path': json(id => JSON.stringify({ id, ok: true, files: { '/abs.html': b64('x') } })),
    'dot segment': json(id => JSON.stringify({ id, ok: true, files: { '.hidden/a': b64('x') } })),
    'empty segment': json(id => JSON.stringify({ id, ok: true, files: { 'a//b': b64('x') } })),
    'not base64': json(id => JSON.stringify({ id, ok: true, files: { 'index.html': 'not base64!' } })),
    'not a string': json(id => JSON.stringify({ id, ok: true, files: { 'index.html': 42 } })),
    'file and directory': json(id => JSON.stringify({ id, ok: true, files: { a: b64('x'), 'a/b': b64('y') } })),
    'too many files': json(id => JSON.stringify({ id, ok: true, files: many })),
    'symlinked result': async (id, out) => { await writeFile(join(base, 'elsewhere.json'), valid(id)); await symlink(join(base, 'elsewhere.json'), join(out, 'result.json')); },
    'FIFO result': async (id, out) => execFileSync('/usr/bin/mkfifo', [join(out, 'result.json')]),
    'no result': async () => {},
  };
  for (const [name, answer] of Object.entries(cases)) {
    const [outcome] = await Promise.allSettled([engine.runBuild({ root: dirs.root }), forger(answer)]);
    assert.equal(outcome.reason?.code, 'build_failed', name);
    assert.ok(await missing(join(dirs.root, 'dist')), name);
    assert.ok(await missing(join(dirs.root, '..', 'escape.html')), name);
  }
  assert.deepEqual([...await readdir(dirs.jobs), ...await readdir(dirs.results)], []);
});

test('a real catalogue page builds through the builder protocol', async t => {
  const { dirs } = await setup(t);
  const engine = new ContainerBuilder({ jobsDirectory: dirs.jobs, resultsDirectory: dirs.results, timeoutMs: 120000, pollMs: 50 });
  const catalogue = new AstroCatalogue({ env: {}, runBuild: input => engine.runBuild(input) });
  const build = async () => {
    const { ok, alive } = await runOneJob({ jobsDirectory: dirs.jobs, resultsDirectory: dirs.results, workDirectory: dirs.work, pollMs: 50 });
    closeSync(alive);
    return ok;
  };
  const [files, ok] = await Promise.all([catalogue.build(fixture()), build()]);
  assert.equal(ok, true);
  assert.match(files['index.html'].toString(), /<h1[ >]/);
});

test('a request whose budget ends in the queue leaves at its deadline and is never issued', async t => {
  const { dirs, engine, forger } = await setup(t, { timeoutMs: 1500, waitMs: 500 });
  const first = engine.runBuild({ root: dirs.root });
  const holder = await forger(async () => {}, { exit: false });
  const started = Date.now();
  await assert.rejects(engine.runBuild({ root: dirs.root, deadline: Date.now() + 100 }), { code: 'build_failed' });
  assert.ok(Date.now() - started < 300, `left the queue after ${Date.now() - started} ms`);
  closeSync(holder.alive);
  await assert.rejects(first, { code: 'build_failed' });
  await sleep(300);
  assert.deepEqual((await readdir(dirs.jobs)).filter(name => !name.startsWith('.')), [], 'the expired request was never issued');
});
