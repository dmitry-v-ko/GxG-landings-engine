import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, rm, symlink, rename } from 'node:fs/promises';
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
  const linkedRoot = join(f.root, 'linked');
  await symlink(root, linkedRoot);
  await assert.rejects(source(linkedRoot).latest(request), code('invalid_input'));
  assert.equal(await source(linkedRoot).ready(), false);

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
