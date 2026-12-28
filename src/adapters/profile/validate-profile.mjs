import { createHash } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import schema from '../../../docs/schemas/client-profile.v1.schema.json' with { type: 'json' };
import { reject, relativePath } from './profile-source.mjs';

// The schema expresses string types through sibling allOf/$ref branches.
const validate = new Ajv2020({ strict: true, strictTypes: false, allErrors: false }).compile(schema);
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function parseJSON(bytes, name) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { reject('invalid_input', `${name} must contain valid UTF-8 JSON`); }
}

export function parseManifest(bytes) {
  const text = bytes.toString('utf8').replace(/\r\n/g, '\n');
  const lines = text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n');
  const entries = new Map();
  for (const line of lines) {
    const match = /^([a-fA-F0-9]{64}) [ *](.+)$/.exec(line);
    if (!match) reject('conflict', 'Invalid CHECKSUMS.sha256 entry');
    const path = relativePath(match[2]);
    if (entries.has(path) || path === 'CHECKSUMS.sha256') reject('conflict', 'Duplicate or self-referencing checksum entry');
    entries.set(path, match[1].toLowerCase());
  }
  if (!entries.has('profile.json')) reject('conflict', 'CHECKSUMS.sha256 must include profile.json');
  return entries;
}

export function bundleChecksum(entries) {
  return sha256([...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([path, hash]) => `${hash}  ${path}\n`).join(''));
}

export function validateProfile(profile, { clientId, version }) {
  if (!validate(profile)) {
    const error = validate.errors[0];
    // Never echo an unknown property name or a rejected value into logs/results.
    reject('invalid_input', `Profile schema validation failed (${error.keyword})`);
  }
  if (profile.client_id !== clientId || profile.version !== version)
    reject('invalid_input', 'Profile identity must match the requested client and version');
  const paths = new Set(['profile.json']);
  const add = path => paths.add(relativePath(path));
  add(profile.logo.primary);
  if (profile.logo.on_dark) add(profile.logo.on_dark);
  for (const role of ['icon', 'apple_touch_icon']) if (profile.favicon?.[role]) add(profile.favicon[role]);
  for (const font of Object.values(profile.tokens.font)) {
    add(font.licence.path);
    for (const file of font.files) add(file.path);
  }
  const ids = new Set();
  for (const image of profile.images ?? []) {
    if (ids.has(image.id)) reject('invalid_input', 'Profile image ids must be unique');
    ids.add(image.id); add(image.path);
  }
  return paths;
}

export function freezeProfile(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freezeProfile);
    Object.freeze(value);
  }
  return value;
}
