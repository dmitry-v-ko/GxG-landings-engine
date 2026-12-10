import { build } from 'astro';
import { pathToFileURL } from 'node:url';

const root = pathToFileURL(process.argv[2] + '/');
await build({ root, logLevel: 'silent', vite: { envDir: process.argv[2] } });
