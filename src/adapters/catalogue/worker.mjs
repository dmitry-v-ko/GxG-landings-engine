import { fileURLToPath, pathToFileURL } from 'node:url';

// The isolated runner starts with an empty environment; Astro telemetry would otherwise try the network.
process.env.ASTRO_TELEMETRY_DISABLED = '1';
const { build } = await import('astro');
const root = pathToFileURL(process.argv[2] + '/');
await build({
  root,
  cacheDir: fileURLToPath(new URL('.cache/astro/', root)),
  logLevel: 'silent',
  vite: { envDir: process.argv[2], cacheDir: fileURLToPath(new URL('.cache/vite/', root)) },
});
