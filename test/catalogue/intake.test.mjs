import test from 'node:test';
import assert from 'node:assert/strict';
import { access, cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AstroCatalogue } from '../../src/adapters/catalogue/astro-catalogue.mjs';
import { fixture } from './fixture.mjs';

const repo = new URL('../../', import.meta.url);
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));

test('[AC-28] every production variant has a matching, pinned intake card; unknown Kairo stays quarantined', async () => {
  await access(new URL('intake/source.schema.json', repo));
  const { scanIntake } = await import('../../intake/scan.mjs');
  const entries = await scanIntake();
  const production = new AstroCatalogue().list().blocks.flatMap(b => b.variants.map(v => `${b.type}/${v.id}`));
  assert.deepEqual(entries.filter(e => e.production).map(e => e.key).sort(), production.sort());
  assert.ok(entries.some(e => e.card.upstream.name === 'fulldotdev/ui' && e.card.source.licence === 'MIT'));
  assert.ok(entries.some(e => e.card.upstream.name === 'shadcn/ui' && e.card.source.licence === 'MIT'));
  const kairo = entries.find(e => e.card.upstream.name === 'Kairo (unidentified)');
  assert.equal(kairo.production, false);
  assert.equal(kairo.card.source.licence_status, 'unclear');
  assert.equal(kairo.card.upstream.commit, null);
  assert.ok(!production.includes(kairo.key));
});

test('[AC-28] intake scan rejects missing cards, source drift, unpinned allowed sources and unclear production cards', async t => {
  await access(new URL('intake/source.schema.json', repo));
  const { scanIntake } = await import('../../intake/scan.mjs');
  for (const change of ['missing', 'drift', 'unpinned', 'unclear', 'candidate-script', 'candidate-directive']) await t.test(change, async () => {
    const root = await mkdtemp(join(tmpdir(), 'intake-test-'));
    try {
      await cp(new URL('catalogue/', repo), join(root, 'catalogue'), { recursive: true });
      await cp(new URL('intake/', repo), join(root, 'intake'), { recursive: true });
      const cardPath = join(root, 'intake/fulldev-hero/source.json');
      const card = await readJson(cardPath);
      if (change.startsWith('candidate-')) {
        const component = join(root, 'intake/kairo-device/index.astro');
        const unsafe = change === 'candidate-script' ? '<script>alert(1)</script>' : '<Fragment set:html={content.title} />';
        await writeFile(component, await readFile(component, 'utf8') + unsafe);
      } else if (change === 'missing') await rm(cardPath);
      else {
        if (change === 'drift') card.source.author = 'Changed attribution';
        if (change === 'unpinned') card.upstream.commit = null;
        if (change === 'unclear') card.source.licence_status = 'unclear';
        await writeFile(cardPath, JSON.stringify(card));
      }
      await assert.rejects(scanIntake({ root }), /card|source|commit|licence|pin|forbidden|not allowed/i);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

test('[AC-28] identified rebuilt source variants render through the production adapter', async () => {
  const f = fixture();
  f.page.sections[0].variant = 'showcase';
  f.page.sections[1].variant = 'dividers';
  const files = await new AstroCatalogue().build(f);
  const html = files['index.html'].toString();
  assert.ok(html.includes('Удобный продукт'));
  assert.ok(html.includes('Product overview'));
  assert.ok(html.includes('How?'));
  assert.ok(html.includes('Simply.'));
});

test('[AC-28] promoting an unclear candidate is rejected before a production build starts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'intake-production-'));
  try {
    await cp(new URL('catalogue/', repo), root, { recursive: true });
    const target = join(root, 'src/sections/hero/variants/device');
    await mkdir(target, { recursive: true });
    await cp(new URL('intake/kairo-device/index.astro', repo), join(target, 'index.astro'));
    await cp(new URL('intake/kairo-device/manifest.json', repo), join(target, 'manifest.json'));
    let started = false;
    const catalogue = new AstroCatalogue({ root, runBuild: async () => { started = true; } });
    const f = fixture();
    f.page.sections[0].variant = 'device';
    await assert.rejects(catalogue.build(f), /hero\/device\/manifest.*licence_status/);
    assert.equal(started, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
