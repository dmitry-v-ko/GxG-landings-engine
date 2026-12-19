import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { scanProduction } from '../support/production-scan.mjs';

test('[AC-21] production modules cannot read legacy profiles or reach fixture and legacy modules', async () => {
  const { modules, violations } = await scanProduction(fileURLToPath(new URL('../../', import.meta.url)));
  assert.ok(modules.includes('src/app/start.mjs'));
  assert.ok(modules.includes('src/app/engine.mjs'));
  assert.ok(modules.includes('src/adapters/catalogue/checks/page.mjs'));
  assert.deepEqual(violations, []);
});

for (const [name, files, expected] of [
  ['environment lookup', { 'src/app/start.mjs': 'process.env.CLIENT_PROFILES_DIR' }, /legacy profile environment/],
  ['computed environment lookup', { 'src/core/new.mjs': "process.env['CLIENT_PROFILES_DIR']" }, /legacy profile environment/],
  ['joined directory', { 'src/adapters/new.mjs': "join(root, 'clients', id)" }, /local clients path/],
  ['URL directory', { 'src/build-runner/new.mjs': "new URL('../../clients/reverse', import.meta.url)" }, /local clients path/],
  ['transitive re-export', { 'src/app/start.mjs': "export * from '../bridge.mjs'", 'src/bridge.mjs': "export { x } from './reader.mjs'", 'src/reader.mjs': "export const x = 'clients/reverse'" }, /src\/reader.mjs.*local clients path/],
  ['dynamic import', { 'src/mcp/new.mjs': "import('../reader.mjs')", 'src/reader.mjs': 'process.env.CLIENT_PROFILES_DIR' }, /src\/reader.mjs.*legacy profile environment/],
  ['worker URL', { 'src/app/start.mjs': "new URL('../reader.mjs', import.meta.url)", 'src/reader.mjs': "readFile('clients/reverse')" }, /src\/reader.mjs.*local clients path/],
  ['catalogue module import', { 'src/adapters/new.mjs': "import '../../catalogue/checks/page.mjs'", 'catalogue/checks/page.mjs': 'export const x = 1' }, /catalogue\/checks\/page.mjs: catalogue module is reachable/],
  ['fixture import', { 'src/app/engine.mjs': "import '../../test/local.mjs'", 'test/local.mjs': 'export const fixture = true' }, /non-production module is reachable/],
  ['Hub filesystem fallback', { 'src/adapters/profile/hub-storage-profile-source.mjs': "import './local.mjs'; const key = `clients/${id}`", 'src/adapters/profile/local.mjs': "import { readFile } from 'node:fs/promises'" }, /Hub profile dependency uses node:fs\/promises/],
  ['remote Hub keys', { 'src/adapters/profile/hub-storage-profile-source.mjs': 'const key = `clients/${id}`' }, null],
  ['retained legacy files', { 'src/profiles.mjs': "process.env.CLIENT_PROFILES_DIR || 'clients'", 'test/fixture.mjs': "readFile('clients/reverse')" }, null],
]) {
  test(`[AC-21] scan detects ${name} without importing scanned code`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'production-scan-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    for (const directory of ['app', 'mcp', 'core', 'adapters', 'build-runner']) await mkdir(join(root, 'src', directory), { recursive: true });
    for (const [path, source] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), source);
    }
    const { violations } = await scanProduction(root);
    if (expected) assert.match(violations.join('\n'), expected);
    else assert.deepEqual(violations, []);
  });
}
