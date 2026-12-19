// Rehearsal only: the engine side of real catalogue builds through the builder container.
// "lingering": a builder answers but keeps a process alive; the engine must refuse it and issue nothing until it is gone.
import { readdirSync } from 'node:fs';
import { ContainerBuilder } from '../../src/build-runner/container.mjs';
import { AstroCatalogue } from '../../src/adapters/catalogue/astro-catalogue.mjs';
import { fixture } from '../../test/catalogue/fixture.mjs';

const jobs = '/var/lib/landing-build/jobs';
const builder = new ContainerBuilder({ jobsDirectory: jobs, resultsDirectory: '/var/lib/landing-build/results', timeoutMs: 120000 });
const catalogue = new AstroCatalogue({ env: {}, runBuild: input => builder.runBuild(input) });
const build = async () => {
  const files = await catalogue.build(fixture());
  return { files: Object.keys(files).length, bytes: Object.values(files).reduce((n, b) => n + b.length, 0), h1: /<h1[ >]/.test(files['index.html'].toString()) };
};
const counts = () => ['claimable jobs:', readdirSync(jobs).filter(name => !name.startsWith('.')).length,
  'retired jobs:', readdirSync(jobs).filter(name => name.startsWith('.done-')).length];
const outcome = promise => promise.then(value => JSON.stringify(value), error => error.code);
if (process.argv[2] === 'lingering') {
  Object.assign(builder, { waitMs: 3000, timeoutMs: 3000 });
  console.log('answered but still alive:', await outcome(build()));
  console.log('next job while it lives:', await outcome(build()), ...counts());
  console.log('blocked');
  Object.assign(builder, { waitMs: 60000, timeoutMs: 120000 });
  console.log('after it is stopped:', await outcome(build()));
} else if (process.argv[2] === 'after-restart') {
  // A new engine process while the killed one's builder still runs: nothing new may be issued.
  Object.assign(builder, { waitMs: 3000, timeoutMs: 3000 });
  console.log('new engine while the old job lives:', await outcome(build()),
    ...counts());
  console.log('blocked');
  Object.assign(builder, { waitMs: 60000, timeoutMs: 120000 });
  console.log('after the old builder is stopped:', await outcome(build()));
} else console.log(await outcome(build()));
