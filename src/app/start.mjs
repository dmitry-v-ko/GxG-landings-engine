import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

try {
  if (process.env.NODE_ENV === 'test' || (process.env.LANDING_BUILD_RUNNER && process.env.LANDING_BUILD_RUNNER !== 'linux'))
    throw new Error('Production start requires the Linux sandbox');
  if (process.platform !== 'linux') throw new Error('Production start requires Linux');
  const config = JSON.parse(await readFile(process.env.LANDING_ENGINE_CONFIG, 'utf8'));
  if (config.build?.runner !== 'linux') throw new Error('Production start requires the Linux sandbox');
  const storageTransport = config.profileSource === 'hub' ? await import(pathToFileURL(resolve(config.storageTransportModule))) : undefined;
  const { createEngine } = await import('./engine.mjs');
  const { server } = await createEngine({ config, storageTransport });
  server.listen(config.port ?? 8080, config.host ?? '127.0.0.1');
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close());
} catch (error) {
  console.error(error.message.startsWith('Production start requires') ? error.message : 'Engine configuration or startup failed');
  process.exitCode = 1;
}
