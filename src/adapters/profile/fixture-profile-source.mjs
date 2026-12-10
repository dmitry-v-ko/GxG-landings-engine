import { lstat, readdir, realpath, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { ProfileSourceError, reject, relativePath } from './profile-source.mjs';
import { parseJSON, parseManifest, bundleChecksum, sha256, validateProfile, freezeProfile } from './validate-profile.mjs';
import { validateSvg } from './validate-svg.mjs';

const slug = value => typeof value === 'string' && value.length <= 40 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value);
const versionNumber = value => Number.isSafeInteger(value) && value >= 1;

/** @implements {import('./profile-source.mjs').ProfileSource} */
export class FixtureProfileSource {
  #root;
  #tenant;
  #seen = new Map();

  constructor({ root, tenant }) {
    if (typeof root !== 'string' || !root || !slug(tenant)) reject('invalid_input', 'A fixture root and tenant are required');
    this.#root = resolve(root);
    this.#tenant = tenant;
  }

  #client(args) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) reject('invalid_input', 'A profile selector is required');
    const { tenant, clientId } = args;
    if (!slug(tenant) || !slug(clientId)) reject('invalid_input', 'Invalid profile tenant or client id');
    if (tenant !== this.#tenant) reject('not_found', 'Profile not found');
    return `clients/${clientId}`;
  }

  async #rootPath() {
    try {
      const info = await lstat(this.#root);
      if (info.isSymbolicLink()) reject('invalid_input', 'Profile storage cannot be a symlink');
      if (!info.isDirectory()) reject('temporarily_unavailable', 'Profile storage is unavailable');
      return await realpath(this.#root);
    } catch (error) {
      if (error instanceof ProfileSourceError) throw error;
      reject('temporarily_unavailable', 'Profile storage is unavailable');
    }
  }

  async #inspect(root, path, directory, missingCode) {
    relativePath(path);
    let current = root;
    const parts = path.split('/');
    for (let i = 0; i < parts.length; i++) {
      current = join(current, parts[i]);
      try {
        const info = await lstat(current);
        if (info.isSymbolicLink()) reject('invalid_input', 'Profile symlinks are forbidden');
        if (i < parts.length - 1 || directory) {
          if (!info.isDirectory()) reject('invalid_input', 'Expected a profile directory');
        } else if (!info.isFile()) reject('invalid_input', 'Only regular profile files are allowed');
      } catch (error) { this.#ioError(error, missingCode); }
    }
    return current;
  }

  #ioError(error, missingCode) {
    if (error instanceof ProfileSourceError) throw error;
    if (error.code === 'ENOENT') reject(missingCode, missingCode === 'not_found' ? 'Profile not found' : 'Profile version is incomplete');
    if (error.code === 'ELOOP') reject('invalid_input', 'Profile symlinks are forbidden');
    reject('temporarily_unavailable', 'Cannot read profile storage');
  }

  async #read(root, path, missingCode = 'conflict') {
    const absolute = await this.#inspect(root, path, false, missingCode);
    let handle;
    try {
      handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      if (!(await handle.stat()).isFile()) reject('invalid_input', 'Only regular profile files are allowed');
      const actual = await realpath(absolute);
      if (!actual.startsWith(root + '/')) reject('invalid_input', 'Profile file escapes storage');
      return await handle.readFile();
    } catch (error) { this.#ioError(error, missingCode); }
    finally { await handle?.close(); }
  }

  async latest(args) {
    const client = this.#client(args), root = await this.#rootPath();
    const latest = parseJSON(await this.#read(root, `${client}/latest.json`, 'not_found'), 'latest.json');
    if (!latest || Array.isArray(latest) || Object.keys(latest).length !== 1 || !versionNumber(latest.version))
      reject('invalid_input', 'latest.json must contain only a positive integer version');
    return latest.version;
  }

  async get(args) {
    const client = this.#client(args);
    if (!versionNumber(args.version) || (args.pinnedChecksum !== undefined && (typeof args.pinnedChecksum !== 'string' || !/^[a-f0-9]{64}$/.test(args.pinnedChecksum))))
      reject('invalid_input', 'Invalid profile version or pinned checksum');
    const root = await this.#rootPath(), directory = `${client}/v${args.version}`;
    await this.#inspect(root, directory, true, 'not_found');
    const manifest = parseManifest(await this.#read(root, `${directory}/CHECKSUMS.sha256`));
    const checksum = bundleChecksum(manifest);
    if (args.pinnedChecksum !== undefined && args.pinnedChecksum !== checksum)
      reject('conflict', 'Profile version differs from its pinned checksum');

    const paths = [];
    const walk = async (path, relative = '') => {
      await this.#inspect(root, path, true, 'conflict');
      let entries;
      try { entries = await readdir(join(root, path), { withFileTypes: true }); }
      catch (error) { this.#ioError(error, 'conflict'); }
      for (const entry of entries) {
        const child = relative ? `${relative}/${entry.name}` : entry.name;
        relativePath(child);
        if (entry.isSymbolicLink()) reject('invalid_input', 'Profile symlinks are forbidden');
        if (entry.isDirectory()) await walk(`${path}/${entry.name}`, child);
        else if (entry.isFile()) paths.push(child);
        else reject('invalid_input', 'Only regular profile files are allowed');
      }
    };
    await walk(directory);
    const payloadPaths = paths.filter(path => path !== 'CHECKSUMS.sha256');
    if (payloadPaths.length !== manifest.size || payloadPaths.some(path => !manifest.has(path)))
      reject('conflict', 'Profile files do not match CHECKSUMS.sha256');
    const bytes = new Map();
    for (const [path, expected] of manifest) {
      const content = await this.#read(root, `${directory}/${path}`);
      if (sha256(content) !== expected) reject('conflict', 'Profile file checksum mismatch');
      bytes.set(path, content);
    }
    const profile = parseJSON(bytes.get('profile.json'), 'profile.json');
    const referenced = validateProfile(profile, args);
    if (referenced.size !== bytes.size || [...referenced].some(path => !bytes.has(path)))
      reject('invalid_input', 'Profile folder must contain exactly the referenced files and licences');
    for (const [path, content] of bytes) if (path.endsWith('.svg')) validateSvg(content);
    // Check after all awaits so simultaneous reads cannot overwrite an observed pin.
    const previous = this.#seen.get(directory);
    if (previous !== undefined && previous !== checksum) reject('conflict', 'Profile version changed after its first read');
    this.#seen.set(directory, checksum);
    return Object.freeze({
      profile: freezeProfile(profile), checksum,
      files: async path => {
        relativePath(path);
        if (!bytes.has(path)) reject('not_found', 'Profile file not found');
        return Buffer.from(bytes.get(path));
      },
    });
  }
}
