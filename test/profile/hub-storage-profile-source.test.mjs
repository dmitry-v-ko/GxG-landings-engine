import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { HubStorageProfileSource } from '../../src/adapters/profile/hub-storage-profile-source.mjs';
import { FixtureProfileSource } from '../../src/adapters/profile/fixture-profile-source.mjs';
import { fixture, request, manifest, put, digest } from './support.mjs';
import { fakeHub } from './fake-hub-storage.mjs';

const token = 'synthetic-agent-token-never-echo';
const code = expected => error => {
  assert.equal(error.code, expected);
  assert.equal(error.retryable, expected === 'temporarily_unavailable');
  assert.ok(!`${error.stack}${JSON.stringify(error)}`.includes(token));
  assert.equal(error.cause, undefined);
  return true;
};
const source = (fake, options = {}) => new HubStorageProfileSource({
  tenant: 't-pilot', space: 'profiles', mcpUrl: 'https://hub.example/servers/landing-engine/mcp',
  config: { HUB_AGENT_TOKEN: token }, createMcpClient: fake.createMcpClient, readTicket: fake.readTicket, ...options,
});

test('[AC-31] default Hub limits accept the upload-ready ReVerse folder including its video', async () => {
  const fake = await fakeHub(fileURLToPath(new URL('../fixtures/profiles/', import.meta.url)));
  fake.chunkSize = 64 * 1024;
  const result = await source(fake).get({ ...request, pinnedChecksum: 'c8826079d2a1261ebada006079812bd043f9bf5621c3d449d4ec25217aa01ea8' });
  assert.equal(result.profile.client_id, 'reverse');
  assert.equal(digest(await result.files('images/asset10.mp4')), fake.objects.get('clients/reverse/v1/images/asset10.mp4').sha256);
});

test('[AC-31] Hub fake reads the entire paginated folder with the engine credential and honors revoked grants', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root), store = source(fake);
  assert.equal(await store.latest(request), 1);
  const result = await store.get(request);
  const local = await new FixtureProfileSource({ root: f.root, tenant: request.tenant }).get(request);
  assert.equal(result.checksum, local.checksum);
  assert.deepEqual(result.profile, local.profile);
  assert.deepEqual(await result.files('logo/mark.svg'), await local.files('logo/mark.svg'));
  assert.throws(() => { result.profile.tokens.color.accent = '#000000'; }, TypeError);
  const bytes = await result.files('fonts/test/body.woff2'); bytes.fill(0);
  assert.equal((await result.files('fonts/test/body.woff2')).toString(), 'fixture font bytes');
  assert.equal(fake.closed, 2);
  for (const connection of fake.connections) {
    assert.equal(connection.headers.Authorization, `Bearer ${token}`);
    assert.equal(connection.principal, 'agent:t-pilot:landing-engine');
  }
  assert.ok(!JSON.stringify(fake.calls).includes(token));
  assert.ok(fake.calls.some(call => call.name === 'files.objects.list' && call.arguments.cursor));
  fake.allowed = false;
  await assert.rejects(store.latest(request), code('not_found'));
  await assert.rejects(store.get(request), code('not_found'));
});

test('[AC-11] Hub explicit version remains pinned when latest advances', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root), store = source(fake), approved = await store.get(request);
  const v2 = join(f.root, 'clients/reverse/v2');
  await cp(f.directory, v2, { recursive: true });
  await put(v2, 'profile.json', JSON.stringify({ ...f.data, version: 2 })); await manifest(v2);
  await put(f.root, 'clients/reverse/latest.json', '{"version":2}'); await fake.reload();
  assert.equal(await store.latest(request), 2);
  assert.equal((await store.get({ ...request, pinnedChecksum: approved.checksum })).profile.version, 1);
  assert.equal((await store.get({ ...request, version: 2 })).profile.version, 2);
});

for (const [name, mutate] of [
  ['unknown field', p => { p.HUB_AGENT_TOKEN = token; }],
  ['parent path', p => { p.logo.primary = '../outside.svg'; }],
  ['missing token', p => { delete p.tokens.color.accent; }],
  ['wrong identity', p => { p.client_id = 'another'; }],
]) test(`[AC-11] Hub rejects invalid profile: ${name}`, async t => {
  const f = await fixture(t); mutate(f.data); await f.save();
  await assert.rejects(source(await fakeHub(f.root)).get(request), code('invalid_input'));
});

for (const [name, mutate] of [
  ['changed font', f => put(f.directory, 'fonts/test/body.woff2', 'changed')],
  ['missing font', f => rm(join(f.directory, 'fonts/test/body.woff2'))],
  ['unlisted file', f => put(f.directory, 'extra.txt', 'extra')],
  ['missing manifest', f => rm(join(f.directory, 'CHECKSUMS.sha256'))],
]) test(`[AC-29] Hub refuses incomplete or changed bundle: ${name}`, async t => {
  const f = await fixture(t); await mutate(f);
  await assert.rejects(source(await fakeHub(f.root)).get(request), code('conflict'));
});

test('[AC-29] Hub detects rewritten manifest against an intent pin and a previously observed version', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root), store = source(fake), approved = await store.get(request);
  f.data.display_name = 'Changed'; await f.save(); await fake.reload();
  await assert.rejects(store.get(request), code('conflict'));
  await assert.rejects(source(fake).get({ ...request, pinnedChecksum: approved.checksum }), code('conflict'));
});

for (const body of ['<script/>', '<foreignObject/>', '<path onload="x"/>', '<use href="https://x"/>', '<use xlink:href="javascript:x"/>', '<path fill="url(https://x)"/>']) {
  test(`[AC-32] Hub rejects unsafe SVG ${body}`, async t => {
    const f = await fixture(t);
    await put(f.directory, 'images/hero.svg', `<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`);
    await manifest(f.directory);
    await assert.rejects(source(await fakeHub(f.root)).get(request), error => {
      code('invalid_input')(error); assert.match(error.message, /images\/hero\.svg/); return true;
    });
  });
}

test('[AC-31] Hub validates selectors before loading credentials or connecting', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  const store = source(fake, { config: { get HUB_AGENT_TOKEN() { throw new Error(token); } } });
  await assert.rejects(store.get({ ...request, tenant: 'other' }), code('not_found'));
  for (const args of [null, [], { ...request, clientId: '../other' }, { ...request, version: 0 }, { ...request, pinnedChecksum: 'bad' }])
    await assert.rejects(store.get(args), code('invalid_input'));
  assert.equal(fake.connections.length, 0);
  await assert.rejects(store.get(request), code('temporarily_unavailable'));
});

test('[AC-31] Hub has no missing-storage or missing-credential fallback', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  await assert.rejects(source(fake, { config: {} }).get(request), code('temporarily_unavailable'));
  assert.equal(fake.connections.length, 0);
  fake.objects.clear();
  await assert.rejects(source(fake).get(request), code('not_found'));
  await assert.rejects(source(fake).latest(request), code('not_found'));
});

test('[AC-29] Hub verifies transport size and checksum, including latest and manifest bytes', async t => {
  for (const path of ['clients/reverse/latest.json', 'clients/reverse/v1/CHECKSUMS.sha256', 'clients/reverse/v1/fonts/test/body.woff2']) {
    const f = await fixture(t), fake = await fakeHub(f.root);
    fake.objects.get(path).sha256 = '0'.repeat(64);
    await assert.rejects(path.endsWith('latest.json') ? source(fake).latest(request) : source(fake).get(request), code('conflict'));
  }
});

test('[AC-31] Hub bounds declared file, total bundle, metadata and object counts', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  for (const limits of [{ maxFileBytes: 10 }, { maxBundleBytes: 100 }, { maxFiles: 2 }, { maxResponseBytes: 10 }, { maxPages: 1 }])
    await assert.rejects(source(fake, { limits }).get(request), code('invalid_input'));
});

test('[AC-31] Hub stops a streamed body that exceeds its declared size', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  let pulls = 0, returned = false;
  const readTicket = async function* () {
    try { for (let i = 0; i < 10; i++) { pulls++; yield Buffer.alloc(1024); } }
    finally { returned = true; }
  };
  await assert.rejects(source(fake, { readTicket }).latest(request), code('conflict'));
  assert.equal(pulls, 1); assert.equal(returned, true);
});

test('[AC-31] Hub sanitizes thrown transport errors and MCP errors', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  await assert.rejects(source(fake, { createMcpClient() { throw new Error(token); } }).get(request), code('temporarily_unavailable'));
  for (const [remote, expected] of [['not_found', 'not_found'], ['resource_forbidden', 'not_found'], ['permission_denied', 'not_found'], ['unauthenticated', 'temporarily_unavailable'], ['rate_limited', 'temporarily_unavailable']]) {
    const createMcpClient = async () => ({ async callTool() { return { isError: true, structuredContent: { code: remote, message: token } }; }, async close() {} });
    await assert.rejects(source(fake, { createMcpClient }).get(request), code(expected));
  }
  await assert.rejects(source(fake, { readTicket() { throw new Error(token); } }).get(request), code('temporarily_unavailable'));
});

test('[AC-31] Hub bounds a hung MCP call and cancels the operation', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  let signal, closed = false;
  const createMcpClient = async () => ({ callTool(_call, _schema, options) { signal = options.signal; return new Promise(() => {}); }, async close() { closed = true; } });
  await assert.rejects(source(fake, { createMcpClient, limits: { readTimeoutMs: 15 } }).latest(request), code('temporarily_unavailable'));
  assert.equal(signal.aborted, true); assert.equal(closed, true);
});

test('[AC-31] Hub bounds a stalled byte stream and aborts its reader', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  let signal;
  const readTicket = options => { signal = options.signal; return { async *[Symbol.asyncIterator]() { await new Promise(() => {}); } }; };
  await assert.rejects(source(fake, { readTicket, limits: { readTimeoutMs: 15 } }).latest(request), code('temporarily_unavailable'));
  assert.equal(signal.aborted, true);
});

test('[AC-31] Hub keeps its client lifetime alive until reading completes', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  let lifetime;
  const createMcpClient = async options => {
    lifetime = options.signal;
    const client = await fake.createMcpClient(options);
    const callTool = client.callTool;
    client.callTool = (...args) => {
      assert.equal(lifetime.aborted, false, 'connected client was cancelled before its first read');
      return callTool(...args);
    };
    return client;
  };
  assert.equal(await source(fake, { createMcpClient }).latest(request), 1);
  assert.equal(lifetime.aborted, true);
});

test('[AC-31] Hub bounds a hung client factory and the total read operation', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  let signal;
  const createMcpClient = options => { signal = options.signal; return new Promise(() => {}); };
  await assert.rejects(source(fake, { createMcpClient, limits: { readTimeoutMs: 15 } }).latest(request), code('temporarily_unavailable'));
  assert.equal(signal.aborted, true);
  await assert.rejects(source(fake, { createMcpClient, limits: { operationTimeoutMs: 15 } }).get(request), code('temporarily_unavailable'));
  assert.equal(signal.aborted, true);
});

test('[AC-31] Hub never starts a late ticket stream after cancellation', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  let resolveStream, reads = 0, closed = false;
  const readTicket = () => new Promise(resolve => { resolveStream = resolve; });
  await assert.rejects(source(fake, { readTicket, limits: { readTimeoutMs: 15 } }).latest(request), code('temporarily_unavailable'));
  resolveStream({ [Symbol.asyncIterator]() { return this; }, async next() { reads++; return { done: true }; }, async return() { closed = true; } });
  await setImmediate();
  assert.equal(reads, 0); assert.equal(closed, true);
});

test('[AC-29] Hub rejects an object swapped between listing and ticket issuance before downloading it', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  let downloaded = false;
  const createMcpClient = async options => {
    const client = await fake.createMcpClient(options), callTool = client.callTool;
    client.callTool = async (...args) => {
      const result = await callTool(...args);
      if (args[0].name === 'files.objects.get') result.structuredContent.object.id = 'another-object';
      return result;
    };
    return client;
  };
  const readTicket = () => { downloaded = true; throw new Error('Unexpected download'); };
  await assert.rejects(source(fake, { createMcpClient, readTicket }).get(request), code('conflict'));
  assert.equal(downloaded, false);
});

test('[AC-31] Hub rejects malformed envelopes, duplicate objects and missing tickets', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  for (const [mutate, expected] of [
    [result => { delete result.structuredContent; }, 'temporarily_unavailable'],
    [result => { result.structuredContent.items?.push(result.structuredContent.items[0]); }, 'conflict'],
    [result => { if (result.structuredContent.ticket) delete result.structuredContent.ticket; }, 'temporarily_unavailable'],
  ]) {
    const createMcpClient = async options => {
      const client = await fake.createMcpClient(options), callTool = client.callTool;
      client.callTool = async (...args) => { const result = await callTool(...args); mutate(result); return result; };
      return client;
    };
    await assert.rejects(source(fake, { createMcpClient }).get(request), code(expected));
  }
});

test('[AC-11] Hub rejects traversal in storage metadata before issuing a ticket', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  fake.objects.get('clients/reverse/v1/profile.json').path = 'clients/reverse/v1/../profile.json';
  await assert.rejects(source(fake).get(request), code('invalid_input'));
  assert.ok(!fake.calls.some(call => call.name === 'files.objects.get'));
});

test('[AC-31] Hub cancels an endless immediately-resolving byte stream', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  let closed = false;
  const readTicket = async function* () {
    try { while (true) yield Buffer.alloc(0); } finally { closed = true; }
  };
  await assert.rejects(source(fake, { readTicket, limits: { readTimeoutMs: 15 } }).latest(request), code('temporarily_unavailable'));
  await setImmediate();
  assert.equal(closed, true);
});

test('[AC-31] Hub rejects incomplete pagination, repeated cursors and objects outside the requested prefix', async t => {
  const f = await fixture(t), fake = await fakeHub(f.root);
  for (const response of [
    { items: [], next_cursor: null, complete: false, partial_reasons: [] },
    { items: [], next_cursor: 'same', complete: false, partial_reasons: [] },
    { items: [], next_cursor: null, complete: true, partial_reasons: ['truncated'] },
    { items: [{ id: 'x', path: 'clients/other/v1/profile.json', size: 1, sha256: digest('x') }], next_cursor: null, complete: true, partial_reasons: [] },
  ]) {
    const createMcpClient = async () => ({ async callTool() { return { structuredContent: { source_refs: [], ...response } }; }, async close() {} });
    await assert.rejects(source(fake, { createMcpClient }).get(request), code('temporarily_unavailable'));
  }
});
