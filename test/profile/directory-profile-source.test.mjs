import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { cp, mkdtemp, rm, symlink, rename, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DirectoryProfileSource } from '../../src/adapters/profile/directory-profile-source.mjs';
import { fixture, put, request } from './support.mjs';

const code = expected => error => { assert.equal(error.code, expected, error.message); return true; };
const source = (root, clients = ['reverse']) => new DirectoryProfileSource({ root, tenant: 't-pilot', clients });

async function outside(t, f) {
  const elsewhere = await mkdtemp(join(tmpdir(), 'profile-outside-'));
  t.after(() => rm(elsewhere, { recursive: true, force: true }));
  await cp(join(f.root, 'clients/reverse'), join(elsewhere, 'reverse'), { recursive: true });
  return elsewhere;
}

test('a configured client is read from its directory with the full bundle validation', async t => {
  const f = await fixture(t), store = source(join(f.root, 'clients'));
  assert.equal(await store.ready(), true);
  assert.equal(await store.latest(request), 1);
  const snapshot = await store.get(request);
  assert.equal(snapshot.profile.client_id, 'reverse');
  assert.equal((await snapshot.files('fonts/test/body.woff2')).toString(), 'fixture font bytes');
  f.data.display_name = 'changed without a new manifest';
  await put(f.directory, 'profile.json', JSON.stringify(f.data));
  await assert.rejects(source(join(f.root, 'clients')).get(request), code('conflict'));
});

test('a client that is not configured, or not in the directory, is not found', async t => {
  const f = await fixture(t), root = join(f.root, 'clients');
  await cp(join(root, 'reverse'), join(root, 'neighbour'), { recursive: true });
  for (const call of ['latest', 'get']) {
    await assert.rejects(source(root)[call]({ ...request, clientId: 'neighbour' }), code('not_found'));
    await assert.rejects(source(root)[call]({ ...request, tenant: 't-other' }), code('not_found'));
    await assert.rejects(source(root, ['reverse', 'absent'])[call]({ ...request, clientId: 'absent' }), code('not_found'));
    await assert.rejects(source(root)[call]({ ...request, clientId: '../reverse' }), code('invalid_input'));
  }
});

test('symlinks anywhere and paths leaving the directory are refused', async t => {
  const f = await fixture(t), root = join(f.root, 'clients');
  const elsewhere = await outside(t, f);
  await rename(join(root, 'reverse'), join(f.root, 'moved'));
  await symlink(join(elsewhere, 'reverse'), join(root, 'reverse'));
  await assert.rejects(source(root).latest(request), code('invalid_input'));
  await assert.rejects(source(root).get(request), code('invalid_input'));
  await rm(join(root, 'reverse'));
  await rename(join(f.root, 'moved'), join(root, 'reverse'));

  await rm(join(f.directory, 'logo/mark.svg'));
  await symlink(join(elsewhere, 'reverse/v1/logo/mark.svg'), join(f.directory, 'logo/mark.svg'));
  await assert.rejects(source(root).get(request), code('invalid_input'));

  const snapshot = await source(join((await fixture(t)).root, 'clients')).get(request);
  await assert.rejects(snapshot.files('../latest.json'), code('invalid_input'));
  assert.throws(() => new DirectoryProfileSource({ root: 'relative/profiles', tenant: 't-pilot', clients: ['reverse'] }), code('invalid_input'));
  assert.throws(() => new DirectoryProfileSource({ root: '/srv/profiles', tenant: 't-pilot', clients: ['../x'] }), code('invalid_input'));
});

test('the configured root is resolved once with realpath; later changes to its parent links do not move it', async t => {
  const f = await fixture(t), elsewhere = await outside(t, f);
  const link = join(f.root, 'mount');
  await symlink(f.root, link);
  const store = source(join(link, 'clients'));
  assert.equal(await store.ready(), true);
  assert.equal((await store.get(request)).profile.client_id, 'reverse');
  await rm(link);
  await symlink(elsewhere, link);
  assert.equal(await store.latest(request), 1);
  await rm(join(f.root, 'clients/reverse/latest.json'));
  await assert.rejects(store.latest(request), code('not_found'), 'still the original trusted root');
  const missing = source(join(f.root, 'absent'));
  assert.equal(await missing.ready(), false);
  await assert.rejects(missing.latest(request), code('temporarily_unavailable'));
});

test('a file swapped between its check and its open is refused by the descriptor identity', async t => {
  const f = await fixture(t), store = source(join(f.root, 'clients'));
  const original = fs.open;
  t.after(() => { fs.open = original; syncBuiltinESMExports(); });
  fs.open = async (path, ...rest) => {
    if (String(path).endsWith('latest.json')) {
      await writeFile(`${path}.new`, '{"version":1}\n');
      await rename(`${path}.new`, path);
    }
    return original(path, ...rest);
  };
  syncBuiltinESMExports();
  await assert.rejects(store.latest(request), code('invalid_input'));
  fs.open = original; syncBuiltinESMExports();
  assert.equal(await store.latest(request), 1);
});
