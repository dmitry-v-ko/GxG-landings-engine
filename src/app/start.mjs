import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

try {
  const runners = ['linux', 'container'];
  if (process.env.NODE_ENV === 'test' || (process.env.LANDING_BUILD_RUNNER && !runners.includes(process.env.LANDING_BUILD_RUNNER)))
    throw new Error('Production start requires an isolated build runner');
  if (process.platform !== 'linux') throw new Error('Production start requires Linux');
  const config = JSON.parse(await readFile(process.env.LANDING_ENGINE_CONFIG, 'utf8'));
  if (!runners.includes(config.build?.runner)) throw new Error('Production start requires an isolated build runner');
  const storageTransport = config.profileSource === 'hub' ? await import(pathToFileURL(resolve(config.storageTransportModule))) : undefined;
  const { createEngine } = await import('./engine.mjs');
  const { server } = await createEngine({ config, storageTransport });
  server.listen(config.port ?? 8080, config.host ?? '127.0.0.1');
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close());
} catch (error) {
  console.error(error.message.startsWith('Production start requires') ? error.message : 'Engine configuration or startup failed');
  process.exitCode = 1;
}
