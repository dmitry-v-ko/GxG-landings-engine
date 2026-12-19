import { lstat, readdir, open } from 'node:fs/promises';
import { constants, realpathSync, statSync } from 'node:fs';
import { join, resolve, isAbsolute } from 'node:path';
import { ProfileSourceError, reject, relativePath } from './profile-source.mjs';
import { slug, profileClientId, profileVersion, latestVersion, readProfileBundle } from './profile-bundle.mjs';

/**
 * @implements {import('./profile-source.mjs').ProfileSource}
 * Read-only profiles from a mounted directory: `<root>/<client>/latest.json` and `<root>/<client>/v<n>/`, the same
 * bundle format and validation as Hub storage. Only the configured clients are served; the deployment mounts only
 * their directories, so isolation comes from the mount. The configured root comes from the admin's deploy config and
 * is resolved once with realpath at construction; that real path is the trusted root. Below it every component must
 * be a real directory or regular file (no symlinks), and each file is opened with O_NOFOLLOW and its descriptor must
 * be the same (dev, ino) as the lstat of its path inside the trusted root, so a swap after the check is refused.
 */
export class DirectoryProfileSource {
  #root;
  #tenant;
  #clients;
  #seen = new Map();

  constructor({ root, tenant, clients }) {
    if (typeof root !== 'string' || !isAbsolute(root) || !slug(tenant) || !Array.isArray(clients) || !clients.length || !clients.every(slug))
      reject('invalid_input', 'Profile directory configuration is invalid');
    try {
      this.#root = realpathSync(resolve(root));
      if (!statSync(this.#root).isDirectory()) this.#root = null;
    } catch { this.#root = null; }
    this.#tenant = tenant;
    this.#clients = new Set(clients);
  }

  #client(args) {
    const clientId = profileClientId(args, this.#tenant);
    if (!this.#clients.has(clientId)) reject('not_found', 'Profile not found');
    return clientId;
  }

  async #rootPath() {
    if (!this.#root) reject('temporarily_unavailable', 'Profile storage is unavailable');
    try {
      if (!(await lstat(this.#root)).isDirectory()) reject('temporarily_unavailable', 'Profile storage is unavailable');
    } catch (error) {
      if (error instanceof ProfileSourceError) throw error;
      reject('temporarily_unavailable', 'Profile storage is unavailable');
    }
    return this.#root;
  }

  async #inspect(root, path, directory, missingCode) {
    relativePath(path);
    let current = root, info;
    const parts = path.split('/');
    for (let i = 0; i < parts.length; i++) {
      current = join(current, parts[i]);
      try {
        info = await lstat(current);
        if (info.isSymbolicLink()) reject('invalid_input', 'Profile symlinks are forbidden');
        if (i < parts.length - 1 || directory) {
          if (!info.isDirectory()) reject('invalid_input', 'Expected a profile directory');
        } else if (!info.isFile()) reject('invalid_input', 'Only regular profile files are allowed');
      } catch (error) { this.#ioError(error, missingCode); }
    }
    return { absolute: current, info };
  }

  #ioError(error, missingCode) {
    if (error instanceof ProfileSourceError) throw error;
    if (error.code === 'ENOENT') reject(missingCode, missingCode === 'not_found' ? 'Profile not found' : 'Profile version is incomplete');
    if (error.code === 'ELOOP') reject('invalid_input', 'Profile symlinks are forbidden');
    reject('temporarily_unavailable', 'Cannot read profile storage');
  }

  async #read(root, path, missingCode = 'conflict') {
    const { absolute, info } = await this.#inspect(root, path, false, missingCode);
    let handle;
    try {
      handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const opened = await handle.stat();
      if (!opened.isFile()) reject('invalid_input', 'Only regular profile files are allowed');
      if (opened.dev !== info.dev || opened.ino !== info.ino) reject('invalid_input', 'Profile file changed during its read');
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
