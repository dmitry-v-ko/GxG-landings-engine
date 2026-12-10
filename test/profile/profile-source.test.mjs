import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm, cp, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { FixtureProfileSource } from '../../src/adapters/profile/fixture-profile-source.mjs';
import { fixture, request, manifest, put } from './support.mjs';

const source = root => new FixtureProfileSource({ root, tenant: 't-pilot' });
const code = expected => error => { assert.equal(error.code, expected); assert.equal(error.retryable, expected === 'temporarily_unavailable'); return true; };

test('[AC-11] explicit version stays pinned after latest advances', async t => {
  const f = await fixture(t), store = source(f.root);
  assert.equal(await store.latest(request), 1);
  const approved = await store.get(request);
  assert.equal(approved.profile.version, 1);
  assert.match(approved.checksum, /^[a-f0-9]{64}$/);
  const v2 = join(f.root, 'clients/reverse/v2');
  await cp(f.directory, v2, { recursive: true });
  await put(v2, 'profile.json', JSON.stringify({ ...f.data, version: 2 }));
  await manifest(v2);
  await put(f.root, 'clients/reverse/latest.json', '{"version":2}');
  assert.equal(await store.latest(request), 2);
  const executed = await store.get({ ...request, pinnedChecksum: approved.checksum });
  assert.equal(executed.profile.version, 1);
  assert.equal(executed.checksum, approved.checksum);
  assert.equal((await store.get({ ...request, version: 2 })).profile.version, 2);
});

for (const [name, change] of [
  ['unknown credential field', p => { p.VERCEL_TOKEN = 'synthetic-secret-do-not-echo'; }],
  ['nested credential field', p => { p.tone_of_voice.token = 'synthetic-secret-do-not-echo'; }],
  ['publishing target', p => { p.publishing = { base_url: 'https://untrusted.test' }; }],
  ['parent path', p => { p.logo.primary = 'logo/../../outside.svg'; }],
  ['missing color token', p => { delete p.tokens.color.accent; }],
  ['wrong client', p => { p.client_id = 'other'; }],
  ['wrong version', p => { p.version = 2; }],
  ['duplicate media id', p => { p.images.push({ ...p.images[0] }); }],
  ['missing referenced file', p => { p.logo.primary = 'logo/missing.svg'; }],
]) test(`[AC-11] invalid profile rejects ${name} without echoing values`, async t => {
  const f = await fixture(t); change(f.data); await f.save();
  await assert.rejects(source(f.root).get(request), error => {
    code('invalid_input')(error);
    assert.ok(!JSON.stringify(error).includes('synthetic-secret-do-not-echo'));
    assert.ok(!error.message.includes('synthetic-secret-do-not-echo'));
    return true;
  });
});

test('[AC-11] original PNG logo is supported without wrapping or redrawing it', async t => {
  const f = await fixture(t);
  const png = await readFile(new URL('../fixtures/profiles/clients/reverse/v1/logo/reverse.png', import.meta.url));
  await put(f.directory, 'logo/mark.png', png); await rm(join(f.directory, 'logo/mark.svg'));
  f.data.logo.primary = 'logo/mark.png'; await f.save();
  assert.deepEqual(await (await source(f.root).get(request)).files('logo/mark.png'), png);
});

test('[AC-29] stale manifest detects changed asset bytes', async t => {
  const f = await fixture(t); await put(f.directory, 'fonts/test/body.woff2', 'changed');
  await assert.rejects(source(f.root).get(request), code('conflict'));
});

test('[AC-29] pinned checksum detects rewritten files and rewritten manifest across instances', async t => {
  const f = await fixture(t), approved = await source(f.root).get(request);
  await put(f.directory, 'fonts/test/body.woff2', 'changed'); await manifest(f.directory);
  await assert.rejects(source(f.root).get({ ...request, pinnedChecksum: approved.checksum }), code('conflict'));
});

test('[AC-29] previously observed versions are immutable even without a caller pin', async t => {
  const f = await fixture(t), store = source(f.root); await store.get(request);
  f.data.display_name = 'changed'; await f.save();
  await assert.rejects(store.get(request), code('conflict'));
});

test('[AC-29] exposed profile and bytes cannot mutate the verified snapshot', async t => {
  const f = await fixture(t), result = await source(f.root).get(request);
  assert.throws(() => { result.profile.tokens.color.accent = '#ffffff'; }, TypeError);
  const before = await result.files('fonts/test/body.woff2'); before.fill(0);
  await put(f.directory, 'fonts/test/body.woff2', 'changed after read');
  assert.equal((await result.files('fonts/test/body.woff2')).toString(), 'fixture font bytes');
});

for (const [name, mutate] of [
  ['missing asset', f => rm(join(f.directory, 'fonts/test/body.woff2'))],
  ['unlisted asset', f => put(f.directory, 'images/extra.png', 'extra')],
  ['missing manifest', f => rm(join(f.directory, 'CHECKSUMS.sha256'))],
  ['duplicate entry', async f => { const path = join(f.directory, 'CHECKSUMS.sha256'); const text = await readFile(path, 'utf8'); await writeFile(path, text + text.split('\n')[0] + '\n'); }],
  ['malformed entry', f => put(f.directory, 'CHECKSUMS.sha256', 'bad manifest')],
  ['self entry', async f => { const path = join(f.directory, 'CHECKSUMS.sha256'); await writeFile(path, await readFile(path, 'utf8') + '0'.repeat(64) + '  CHECKSUMS.sha256\n'); }],
]) test(`[AC-29] rejects incomplete manifest: ${name}`, async t => {
  const f = await fixture(t); await mutate(f);
  await assert.rejects(source(f.root).get(request), code('conflict'));
});

for (const path of ['../outside', '/etc/passwd', 'logo/../mark.svg', 'logo\\mark.svg', 'logo//mark.svg', 'logo/./mark.svg', 'logo/%2e%2e/mark.svg', 'C:/mark.svg', 'logo/mark.svg\0']) {
  test(`[AC-11] file accessor and manifest reject unsafe path ${JSON.stringify(path)}`, async t => {
    const f = await fixture(t), result = await source(f.root).get(request);
    await assert.rejects(result.files(path), code('invalid_input'));
    await put(f.directory, 'CHECKSUMS.sha256', `${'0'.repeat(64)}  ${path}\n`);
    await assert.rejects(source(f.root).get(request), code('invalid_input'));
  });
}

test('[AC-11] only profile-referenced assets and licences may be packaged', async t => {
  const f = await fixture(t); await put(f.directory, 'credentials.json', '{"token":"synthetic"}'); await manifest(f.directory);
  await assert.rejects(source(f.root).get(request), code('invalid_input'));
});

for (const filename of ['LICENSE.html', 'LICENSE.HTML', 'LICENSE.svg', 'LICENSE.txt.html']) {
  test(`[AC-11] font licence schema rejects ${filename}`, async t => {
    const f = await fixture(t), path = `fonts/test/${filename}`;
    await rm(join(f.directory, 'fonts/test/OFL.txt'));
    for (const font of Object.values(f.data.tokens.font)) font.licence.path = path;
    await put(f.directory, path, filename.endsWith('.svg') ? '<svg xmlns="http://www.w3.org/2000/svg"/>' : '<html>Not a text licence</html>');
    await f.save();
    await assert.rejects(source(f.root).get(request), code('invalid_input'));
  });
}

for (const filename of ['LICENSE', 'OFL.txt', 'LICENSE.MD', 'LICENSE.MIT.txt']) {
  test(`[AC-11] font licence schema accepts ${filename}`, async t => {
    const f = await fixture(t), path = `fonts/test/${filename}`;
    await rm(join(f.directory, 'fonts/test/OFL.txt'));
    for (const font of Object.values(f.data.tokens.font)) font.licence.path = path;
    await put(f.directory, path, 'Public licence text'); await f.save();
    assert.equal((await (await source(f.root).get(request)).files(path)).toString(), 'Public licence text');
  });
}

for (const path of ['clients', 'clients/reverse', 'clients/reverse/v1', 'clients/reverse/v1/logo', 'clients/reverse/v1/logo/mark.svg', 'clients/reverse/latest.json']) {
  test(`[AC-11] rejects symlinks at ${path}`, async t => {
    const f = await fixture(t), target = join(f.root, path), backup = join(f.root, 'saved');
    await cp(target, backup, { recursive: true }); await rm(target, { recursive: true }); await symlink(backup, target);
    await assert.rejects(path.endsWith('latest.json') ? source(f.root).latest(request) : source(f.root).get(request), code('invalid_input'));
  });
}

test('[AC-11] unknown tenant and missing versions return not_found', async t => {
  const f = await fixture(t), store = source(f.root);
  await assert.rejects(store.get({ ...request, tenant: 'other' }), code('not_found'));
  await assert.rejects(store.latest({ ...request, clientId: 'missing' }), code('not_found'));
  await assert.rejects(store.get({ ...request, version: 2 }), code('not_found'));
});

test('[AC-11] invalid selectors and malformed latest never resolve another path', async t => {
  const f = await fixture(t), store = source(f.root);
  for (const args of [{ ...request, clientId: '../reverse' }, { ...request, version: '../v1' }, { ...request, version: 0 }, { ...request, version: Number.MAX_SAFE_INTEGER + 1 }, { ...request, pinnedChecksum: 'bad' }])
    await assert.rejects(store.get(args), code('invalid_input'));
  for (const text of ['{', '{"version":0}', '{"version":"1"}', '{"version":1,"extra":true}', 'null']) {
    await put(f.root, 'clients/reverse/latest.json', text);
    await assert.rejects(store.latest(request), code('invalid_input'));
  }
});

test('[AC-11] unavailable storage is retryable and does not fall back to repository clients', async t => {
  const f = await fixture(t); await rm(f.root, { recursive: true });
  await assert.rejects(source(f.root).get(request), code('temporarily_unavailable'));
});

test('[AC-11] non-object selectors and non-string pins are invalid_input', async t => {
  const f = await fixture(t), store = source(f.root);
  for (const args of [null, undefined, [], 'reverse', { ...request, pinnedChecksum: { toString: () => '0'.repeat(64) } }])
    await assert.rejects(store.get(args), code('invalid_input'));
  await assert.rejects(store.latest(null), code('invalid_input'));
});

test('[AC-29] checksum is independent of manifest entry ordering and newline convention', async t => {
  const f = await fixture(t), store = source(f.root), approved = await store.get(request);
  const path = join(f.directory, 'CHECKSUMS.sha256');
  const reordered = (await readFile(path, 'utf8')).trim().split('\n').reverse().join('\r\n') + '\r\n';
  await writeFile(path, reordered);
  assert.equal((await store.get({ ...request, pinnedChecksum: approved.checksum })).checksum, approved.checksum);
});
