import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { invalid } from '../../../catalogue/checks/schema.mjs';

const execute = promisify(execFile);

// T7 supplies the OS-user/network sandbox around this process boundary.
export async function runAstroBuild({ root }) {
  try {
    await execute(process.execPath, [fileURLToPath(new URL('./worker.mjs', import.meta.url)), root], {
      cwd: root,
      env: { ASTRO_TELEMETRY_DISABLED: '1', NODE_ENV: 'production', HOME: root },
      timeout: 60_000,
      maxBuffer: 1024 * 1024,
    });
  } catch { invalid('catalogue/build', 'Astro compilation failed'); }
}
