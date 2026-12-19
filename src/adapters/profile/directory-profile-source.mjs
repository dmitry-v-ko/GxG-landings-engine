import { lstat, readdir, realpath, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve, isAbsolute } from 'node:path';
import { ProfileSourceError, reject, relativePath } from './profile-source.mjs';
import { slug, profileClientId, profileVersion, latestVersion, readProfileBundle } from './profile-bundle.mjs';

/**
 * @implements {import('./profile-source.mjs').ProfileSource}
 * Read-only profiles from a mounted directory: `<root>/<client>/latest.json` and `<root>/<client>/v<n>/`, the same
 * bundle format and validation as Hub storage. Only the configured clients are served; the deployment mounts only
 * their directories, so isolation comes from the mount. Symlinks, special files and paths leaving the root are refused.
 */
export class DirectoryProfileSource {
  #root;
  #tenant;
  #clients;
  #seen = new Map();

  constructor({ root, tenant, clients }) {
    if (typeof root !== 'string' || !isAbsolute(root) || !slug(tenant) || !Array.isArray(clients) || !clients.length || !clients.every(slug))
      reject('invalid_input', 'Profile directory configuration is invalid');
    this.#root = resolve(root);
    this.#tenant = tenant;
    this.#clients = new Set(clients);
  }

  #client(args) {
    const clientId = profileClientId(args, this.#tenant);
    if (!this.#clients.has(clientId)) reject('not_found', 'Profile not found');
    return clientId;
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

  async ready() {
    try { await this.#rootPath(); return true; } catch { return false; }
  }

  async latest(args) {
    const client = this.#client(args), root = await this.#rootPath();
    return latestVersion(await this.#read(root, `${client}/latest.json`, 'not_found'));
  }

  async get(args) {
    const client = this.#client(args);
    profileVersion(args);
    const root = await this.#rootPath(), directory = `${client}/v${args.version}`;
    await this.#inspect(root, directory, true, 'not_found');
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
    return readProfileBundle({
      args, directory, seen: this.#seen,
      readFile: path => this.#read(root, `${directory}/${path}`),
      listPaths: async () => { await walk(directory); return paths; },
    });
  }
}
