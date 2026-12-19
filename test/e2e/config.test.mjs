import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { statSync, readdirSync, lstatSync, mkdtempSync, mkdirSync, realpathSync, rmSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runOneJob } from '../../src/build-runner/builder.mjs';
import { join } from 'node:path';
import { createEngine } from '../../src/app/engine.mjs';
import { stand } from '../fixtures/e2e/stand.mjs';
import { fixture } from '../catalogue/fixture.mjs';

test('[AC-30] production composition refuses an injected non-production sandbox', async () => {
  await assert.rejects(createEngine({ config: {}, env: { NODE_ENV: 'production' }, sandbox: { wrap: value => value } }), /sandbox/i);
});

test('[AC-30] production start refuses test runner configuration even with NODE_ENV=test', () => {
  const result = spawnSync(process.execPath, ['src/app/start.mjs'], { env: { NODE_ENV: 'test', LANDING_BUILD_RUNNER: 'test' }, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Production start requires an isolated build runner/);
});

test('[AC-30] engine grants the build group private read/write access before launching Astro', async t => {
  const s = await stand(t);
  s.config.build = { uid: process.getuid(), gid: process.getgid() };
  const launch = s.sandbox.wrap.bind(s.sandbox);
  let inspected = false;
  s.sandbox.wrap = command => {
    const root = command.args.at(-1);
    const check = path => {
      const info = lstatSync(path);
      if (info.isSymbolicLink()) return;
      assert.equal(info.gid, s.config.build.gid);
      assert.equal(info.uid, process.getuid(), 'engine retains ownership');
      assert.equal(info.mode & 0o7777, info.isDirectory() ? 0o2770 : 0o660, path);
      if (info.isDirectory()) for (const entry of readdirSync(path)) check(join(path, entry));
    };
    check(root);
    inspected = true;
    return launch(command);
  };
  const run = s.catalogue.runBuild;
  s.catalogue.runBuild = async input => {
    await run(input);
    const output = statSync(join(input.root, 'dist/index.html'));
    assert.equal(output.mode & 0o007, 0, 'outputs are private too');
    assert.ok(output.mode & 0o040, 'engine build-group membership permits reading outputs');
    assert.equal(output.gid, s.config.build.gid);
  };
  const files = await s.catalogue.build(fixture());
  assert.ok(inspected, 'permission checks ran at the sandbox boundary');
  assert.match(files['index.html'].toString(), /<h1[ >]/);
});

test('with build runner "container" the engine hands the page to the builder and never launches a sandbox', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'engine-builder-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const [jobsDirectory, resultsDirectory, workDirectory] = ['jobs', 'results', 'work'].map(name => join(base, name));
  for (const path of [jobsDirectory, resultsDirectory, workDirectory]) mkdirSync(path);
  const s = await stand(t, { build: { runner: 'container', jobsDirectory, resultsDirectory, timeoutMs: 120000 } });
  const build = async () => {
    const { ok, alive } = await runOneJob({ jobsDirectory, resultsDirectory, workDirectory, pollMs: 50 });
    closeSync(alive);  // the builder container exits
    return ok;
  };
  const [files, ok] = await Promise.all([s.catalogue.build(fixture()), build()]);
  assert.equal(ok, true);
  assert.equal(s.sandbox.launches, 0);
  assert.match(files['index.html'].toString(), /<h1[ >]/);
});

test('engine refuses a client whose waitlist config names another client\'s Loops variables', async () => {
  const transport = { createMcpClient() {}, readTicket() {}, ready() {} };
  const client = { tenant: 't', clientId: 'reverse', leadDelivery: { kind: 'loops', client: 'reverse', apiKeyEnv: 'LOOPS_API_KEY_GXG_TEST', mailingListId: 'l', userGroup: 'g', consentTextVersion: 'v' } };
  await assert.rejects(createEngine({ config: { clients: [client], publication: { enabled: false } }, env: {}, storageTransport: transport }), /apiKeyEnv must be LOOPS_API_KEY_REVERSE/);
});
