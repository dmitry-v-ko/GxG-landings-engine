import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareBuildDirectory } from '../../src/build-runner/directory.mjs';

test('[AC-30] private build permissions cover nested inputs without changing shared dependencies', async t => {
  const root = await mkdtemp(join(tmpdir(), 'build-permissions-'));
  const dependencies = await mkdtemp(join(tmpdir(), 'build-dependencies-'));
  t.after(() => Promise.all([root, dependencies].map(path => rm(path, { recursive: true, force: true }))));
  await mkdir(join(root, 'src'), { mode: 0o700 });
  await writeFile(join(root, 'src/input.json'), '{}', { mode: 0o600 });
  await writeFile(join(dependencies, 'untouched'), 'dependency', { mode: 0o600 });
  await symlink(dependencies, join(root, 'node_modules'));
  const before = await lstat(dependencies);
  // Use a different group when the current account can chgrp without root.
  const gid = process.getgroups().find(group => group > 0 && group !== process.getgid()) ?? process.getgid();
  await prepareBuildDirectory(root, { gid });
  for (const [path, mode] of [[root, 0o2770], [join(root, 'src'), 0o2770], [join(root, 'src/input.json'), 0o660]]) {
    const info = await lstat(path);
    assert.equal(info.mode & 0o7777, mode);
    assert.equal(info.uid, process.getuid());
    assert.equal(info.gid, gid);
  }
  const after = await lstat(dependencies);
  assert.deepEqual([after.mode, after.uid, after.gid, after.ctimeMs], [before.mode, before.uid, before.gid, before.ctimeMs]);
  assert.equal((await lstat(join(dependencies, 'untouched'))).mode & 0o777, 0o600);
});

test('[AC-30] directory preparation fails closed on invalid groups and unexpected symlinks', async t => {
  const root = await mkdtemp(join(tmpdir(), 'build-permissions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const gid of [undefined, -1, 0, 1.5]) {
    await assert.rejects(prepareBuildDirectory(root, { gid }), { code: 'build_failed' });
  }
  await symlink(tmpdir(), join(root, 'outside'));
  await assert.rejects(prepareBuildDirectory(root, { gid: process.getgid() }), { code: 'build_failed' });
  assert.equal((await lstat(root)).mode & 0o777, 0o700, 'failed preparation leaves the scratch root private');
});
