import { build } from 'astro';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = pathToFileURL(process.argv[2] + '/');
await build({
  root,
  cacheDir: fileURLToPath(new URL('.cache/astro/', root)),
  logLevel: 'silent',
  vite: { envDir: process.argv[2], cacheDir: fileURLToPath(new URL('.cache/vite/', root)) },
});
