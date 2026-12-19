import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContainerBuilder } from '../../src/build-runner/container.mjs';
import { runOneJob } from '../../src/build-runner/builder.mjs';
import { AstroCatalogue } from '../../src/adapters/catalogue/astro-catalogue.mjs';
import { fixture } from '../catalogue/fixture.mjs';

async function setup(t, { timeoutMs = 20000 } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'container-builder-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const dirs = Object.fromEntries(['jobs', 'results', 'work', 'root', 'workers'].map(name => [name, join(base, name)]));
  for (const path of Object.values(dirs)) await mkdir(path);
  await mkdir(join(dirs.root, 'src'));
  await writeFile(join(dirs.root, 'src/page.txt'), 'hello');
  const engine = new ContainerBuilder({ jobsDirectory: dirs.jobs, resultsDirectory: dirs.results, timeoutMs, waitMs: 2000, pollMs: 20 });
  const builder = (source, options = {}) => {
    const worker = join(dirs.workers, `w${Math.random().toString(36).slice(2)}.mjs`);
    return writeFile(worker, source).then(() => runOneJob({ jobsDirectory: dirs.jobs, resultsDirectory: dirs.results,
      workDirectory: dirs.work, pollMs: 20, timeoutMs, worker, ...options }));
  };
  return { base, dirs, engine, builder };
}

const writesDist = `import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const work = process.argv[2];
mkdirSync(work + '/dist/nested', { recursive: true });
writeFileSync(work + '/dist/index.html', '<h1>' + readFileSync(work + '/src/page.txt') + '</h1>');
writeFileSync(work + '/dist/nested/a.bin', Buffer.from([0, 1, 255]));
`;

const missing = path => access(path).then(() => false, () => true);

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
  assert.deepEqual(await readdir(dirs.jobs), [], 'an abandoned job is removed');
});

test('malformed results are refused and write nothing', async t => {
  const { dirs, engine } = await setup(t);
  const b64 = value => Buffer.from(value).toString('base64');
  const cases = [
    id => 'not json',
    id => JSON.stringify({ id, ok: false }),
    id => JSON.stringify({ id: '00000000-0000-4000-8000-000000000000', ok: true, files: { 'index.html': b64('x') } }),
    id => JSON.stringify({ id, ok: true, files: {} }),
    id => JSON.stringify({ id, ok: true, files: [] }),
    id => JSON.stringify({ id, ok: true, files: { 'index.html': b64('x') }, extra: 1 }),
    id => JSON.stringify({ id, ok: true, files: { '../escape.html': b64('x') } }),
    id => JSON.stringify({ id, ok: true, files: { '/abs.html': b64('x') } }),
    id => JSON.stringify({ id, ok: true, files: { '.hidden/a': b64('x') } }),
    id => JSON.stringify({ id, ok: true, files: { 'a//b': b64('x') } }),
    id => JSON.stringify({ id, ok: true, files: { 'index.html': 'not base64!' } }),
    id => JSON.stringify({ id, ok: true, files: { 'index.html': 42 } }),
    id => JSON.stringify({ id, ok: true, files: { a: b64('x'), 'a/b': b64('y') } }),
  ];
  for (const make of cases) {
    const forger = (async () => {
      for (;;) {
        const [id] = (await readdir(dirs.jobs)).filter(name => !name.startsWith('.'));
        if (id) return writeFile(join(dirs.results, `${id}.json`), make(id));
        await new Promise(r => setTimeout(r, 10));
      }
    })();
    const [outcome] = await Promise.allSettled([engine.runBuild({ root: dirs.root }), forger]);
    assert.equal(outcome.reason?.code, 'build_failed', make('ID'));
    await rm(join(dirs.root, 'dist'), { recursive: true, force: true });
    assert.ok(await missing(join(dirs.root, '..', 'escape.html')));
  }
  assert.deepEqual([...await readdir(dirs.jobs), ...await readdir(dirs.results)], []);
});

test('a real catalogue page builds through the builder protocol', async t => {
  const { dirs } = await setup(t);
  const engine = new ContainerBuilder({ jobsDirectory: dirs.jobs, resultsDirectory: dirs.results, timeoutMs: 120000, pollMs: 50 });
  const catalogue = new AstroCatalogue({ env: {}, runBuild: input => engine.runBuild(input) });
  const [files, ok] = await Promise.all([catalogue.build(fixture()),
    runOneJob({ jobsDirectory: dirs.jobs, resultsDirectory: dirs.results, workDirectory: dirs.work, pollMs: 50 })]);
  assert.equal(ok, true);
  assert.match(files['index.html'].toString(), /<h1[ >]/);
});
