// Rehearsal only: the engine side of one real catalogue build through the builder container.
import { ContainerBuilder } from '../../src/build-runner/container.mjs';
import { AstroCatalogue } from '../../src/adapters/catalogue/astro-catalogue.mjs';
import { fixture } from '../../test/catalogue/fixture.mjs';

const builder = new ContainerBuilder({ jobsDirectory: '/var/lib/landing-build/jobs', resultsDirectory: '/var/lib/landing-build/results', timeoutMs: 120000 });
const files = await new AstroCatalogue({ env: {}, runBuild: input => builder.runBuild(input) }).build(fixture());
const html = files['index.html'].toString();
console.log(JSON.stringify({ files: Object.keys(files).length, bytes: Object.values(files).reduce((n, b) => n + b.length, 0), h1: /<h1[ >]/.test(html) }));
