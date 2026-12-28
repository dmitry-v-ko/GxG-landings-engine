import { reject, relativePath } from './profile-source.mjs';
import { parseJSON, parseManifest, bundleChecksum, sha256, validateProfile, freezeProfile } from './validate-profile.mjs';
import { validateSvg } from './validate-svg.mjs';
import { checkFaviconPng } from '../../favicon.mjs';

export const slug = value => typeof value === 'string' && value.length <= 40 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value);
const versionNumber = value => Number.isSafeInteger(value) && value >= 1;

export function profileClientId(args, configuredTenant) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) reject('invalid_input', 'A profile selector is required');
  const { tenant, clientId } = args;
  if (!slug(tenant) || !slug(clientId)) reject('invalid_input', 'Invalid profile tenant or client id');
  if (tenant !== configuredTenant) reject('not_found', 'Profile not found');
  return clientId;
}

export function profileVersion(args) {
  if (!versionNumber(args.version) || (args.pinnedChecksum !== undefined && (typeof args.pinnedChecksum !== 'string' || !/^[a-f0-9]{64}$/.test(args.pinnedChecksum))))
    reject('invalid_input', 'Invalid profile version or pinned checksum');
}

export function latestVersion(bytes) {
  const latest = parseJSON(bytes, 'latest.json');
  if (!latest || Array.isArray(latest) || Object.keys(latest).length !== 1 || !versionNumber(latest.version))
    reject('invalid_input', 'latest.json must contain only a positive integer version');
  return latest.version;
}

export async function readProfileBundle({ args, directory, readFile, listPaths, seen }) {
  const manifest = parseManifest(await readFile('CHECKSUMS.sha256'));
  const checksum = bundleChecksum(manifest);
  if (args.pinnedChecksum !== undefined && args.pinnedChecksum !== checksum)
    reject('conflict', 'Profile version differs from its pinned checksum');
  const paths = await listPaths();
  const payloadPaths = paths.filter(path => path !== 'CHECKSUMS.sha256');
  if (payloadPaths.length !== manifest.size || payloadPaths.some(path => !manifest.has(path)))
    reject('conflict', 'Profile files do not match CHECKSUMS.sha256');
  const bytes = new Map();
  for (const [path, expected] of manifest) {
    const content = await readFile(path);
    if (sha256(content) !== expected) reject('conflict', 'Profile file checksum mismatch');
    if (/\.svg$/i.test(path)) validateSvg(content, path);
    bytes.set(path, content);
  }
  const profile = parseJSON(bytes.get('profile.json'), 'profile.json');
  const referenced = validateProfile(profile, args);
  for (const role of ['icon', 'apple_touch_icon']) if (profile.favicon?.[role] && bytes.has(profile.favicon[role])) {
    try { checkFaviconPng(bytes.get(profile.favicon[role]), role); }
    catch { reject('invalid_input', 'Profile favicon must be a square PNG within its size limits'); }
  }
  if (referenced.size !== bytes.size || [...referenced].some(path => !bytes.has(path)))
    reject('invalid_input', 'Profile folder must contain exactly the referenced files and licences');
  // Check after all awaits so simultaneous reads cannot overwrite an observed pin.
  const previous = seen.get(directory);
  if (previous !== undefined && previous !== checksum) reject('conflict', 'Profile version changed after its first read');
  seen.set(directory, checksum);
  return Object.freeze({
    profile: freezeProfile(profile), checksum,
    files: async path => {
      relativePath(path);
      if (!bytes.has(path)) reject('not_found', 'Profile file not found');
      return Buffer.from(bytes.get(path));
    },
  });
}
