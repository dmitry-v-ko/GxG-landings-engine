// Build a client profile bundle for the engines' profile source "directory" from the client's files in clients/<id>/:
// <out>/<id>/latest.json and <out>/<id>/v<n>/ (profile.json, the referenced files, CHECKSUMS.sha256), the shape
// DirectoryProfileSource and Hub storage read. clients/<id>/profile-bundle.json names every file and holds profile.json.
// Deterministic: the same sources give the same bytes. An existing version with other bytes is refused (immutable).
// The result is validated with DirectoryProfileSource before the command succeeds.
//   node scripts/profile-bundle.mjs <client id> <output root>
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile, cp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DirectoryProfileSource } from '../src/adapters/profile/directory-profile-source.mjs';
import { bundleAnalytics } from '../src/client-analytics.mjs';
import { studioFavicon } from '../src/profiles.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export async function buildProfileBundle(clientId, outRoot) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(clientId ?? '') || !outRoot) throw new Error('usage: profile-bundle.mjs <client id> <output root>');
  const source = join(ROOT, 'clients', clientId);
  const spec = JSON.parse(await readFile(join(source, 'profile-bundle.json'), 'utf8'));
  const { version } = spec.profile;
  if (spec.profile.client_id !== clientId || !Number.isSafeInteger(version) || version < 1) throw new Error('profile client_id and version are required');
  // Third-party analytics ids and favicons have one home, clients/<id>/profile.json; the bundle carries a copy.
  const local = JSON.parse(await readFile(join(source, 'profile.json'), 'utf8'));
  const ids = bundleAnalytics(local.analytics);
  let profile = Object.keys(ids).length ? { ...spec.profile, analytics: { ...spec.profile.analytics, ...ids } } : spec.profile;
  await studioFavicon(local.favicon, join(source, 'landings/assets'), `${clientId}/profile.json`);
  const icons = local.favicon && Object.fromEntries(Object.entries(local.favicon).map(([role, name]) => [role, `favicon/${name}`]));
  if (icons) profile = { ...profile, favicon: icons };
  const files = new Map([['profile.json', Buffer.from(JSON.stringify(profile, null, 2) + '\n')]]);
  for (const [target, from] of Object.entries(spec.files)) files.set(target, await readFile(join(source, from)));
  for (const [role, target] of Object.entries(icons ?? {})) files.set(target, await readFile(join(source, 'landings/assets', local.favicon[role])));
  const sums = [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, bytes]) => `${sha256(bytes)}  ${path}\n`).join('');
  files.set('CHECKSUMS.sha256', Buffer.from(sums));

  const client = join(resolve(outRoot), clientId);
  const final = join(client, `v${version}`);
  if (existsSync(final)) {
    if ((await readFile(join(final, 'CHECKSUMS.sha256'), 'utf8')) !== sums) throw new Error(`${clientId} v${version} exists with other content: publish a new version`);
  } else {
    await mkdir(client, { recursive: true });
    const tmp = await mkdtemp(join(client, '.v'));
    try {
      for (const [path, bytes] of files) {
        await mkdir(dirname(join(tmp, path)), { recursive: true });
        await writeFile(join(tmp, path), bytes, { flag: 'wx' });
      }
      await rename(tmp, final);
    } finally { await rm(tmp, { recursive: true, force: true }); }
  }
  await writeFile(join(client, 'latest.json.tmp'), JSON.stringify({ version }) + '\n');
  await rename(join(client, 'latest.json.tmp'), join(client, 'latest.json'));

  const profiles = new DirectoryProfileSource({ root: resolve(outRoot), tenant: 'check', clients: [clientId] });
  const snapshot = await profiles.get({ tenant: 'check', clientId, version: await profiles.latest({ tenant: 'check', clientId }) });
  return { client, version, checksum: snapshot.checksum, files: files.size - 1 };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { client, version, checksum, files } = await buildProfileBundle(process.argv[2], process.argv[3]);
    console.log(`${client}: v${version}, ${files} files, profile checksum ${checksum}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
