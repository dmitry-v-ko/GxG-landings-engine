import { chown, chmod, lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { BuildError } from './process.mjs';

// The engine owns the scratch tree and shares only its dedicated build group.
export async function prepareBuildDirectory(root, { gid } = {}) {
  try {
    if (!Number.isSafeInteger(gid) || gid <= 0) throw new BuildError();
    const prepare = async path => {
      const info = await lstat(path);
      // Shared dependencies are provisioned read-only; never chown through their link.
      if (path === join(root, 'node_modules') && info.isSymbolicLink()) return;
      if (info.isDirectory()) {
        for (const entry of await readdir(path)) await prepare(join(path, entry));
      } else if (!info.isFile()) throw new BuildError();
      await chown(path, -1, gid);
      await chmod(path, info.isDirectory() ? 0o2770 : 0o660);
    };
    if (!(await lstat(root)).isDirectory()) throw new BuildError();
    await prepare(root);
  } catch { throw new BuildError(); }
}
