import test from 'node:test';
import assert from 'node:assert/strict';
import { access, cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AstroCatalogue } from '../../src/adapters/catalogue/astro-catalogue.mjs';
import { fixture } from './fixture.mjs';
import { addQuarantinedCandidate } from './quarantine-fixture.mjs';

const repo = new URL('../../', import.meta.url);
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));

test('[AC-28] every production variant has a matching card; owner-approved Kairo is production', async () => {
  await access(new URL('intake/source.schema.json', repo));
  const { scanIntake } = await import('../../intake/scan.mjs');
  const entries = await scanIntake();
  const production = new AstroCatalogue().list().blocks.flatMap(b => b.variants.map(v => `${b.type}/${v.id}`));
  assert.deepEqual(entries.filter(e => e.production).map(e => e.key).sort(), production.sort());
  assert.ok(entries.some(e => e.card.upstream.name === 'fulldotdev/ui' && e.card.source.licence === 'MIT'));
  assert.ok(entries.some(e => e.card.upstream.name === 'shadcn/ui' && e.card.source.licence === 'MIT'));
  const kairo = entries.find(e => e.card.id === 'kairo-device');
  assert.equal(kairo.production, true);
  assert.equal(kairo.card.source.licence_status, 'rebuilt');
  assert.equal(kairo.card.source.url, 'https://instalanding.ai/systems/kairo');
  assert.match(kairo.card.source.licence, /owner.*13 Dec 2026.*18:55/i);
  for (const field of ['commit', 'repository', 'path', 'licence_url']) assert.equal(kairo.card.upstream[field], null);
  assert.equal(kairo.card.review.status, 'accepted');
  assert.match(kairo.card.review.notes, /option B/);
  assert.ok(production.includes(kairo.key));
});

test('[AC-28] all production blocks accept allowed/rebuilt cards without pinned provenance', async t => {
  const { scanIntake } = await import('../../intake/scan.mjs');
  const production = (await scanIntake()).filter(entry => entry.production);
  for (const status of ['allowed', 'rebuilt']) {
    for (const provenance of ['omitted', 'null', 'unpinned-urls', 'revision']) await t.test(`${status}/${provenance}`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'intake-unpinned-'));
      try {
        await cp(new URL('catalogue/', repo), join(root, 'catalogue'), { recursive: true });
        await cp(new URL('intake/', repo), join(root, 'intake'), { recursive: true });
        for (const entry of production) {
          const card = structuredClone(entry.card);
          card.source.licence_status = status;
          card.source.licence = 'owner-confirmed rights, 13 Dec 2026';
          card.source.url = 'https://example.com/source';
          card.upstream.licence_url = 'https://example.com/licence';
          if (provenance === 'revision') card.upstream.commit = 'main';
          for (const field of ['commit', 'repository', 'path', 'licence_url']) {
            if (provenance === 'omitted') delete card.upstream[field];
            if (provenance === 'null') card.upstream[field] = null;
          }
          const manifest = { ...entry.manifest, source: card.source };
          await writeFile(join(root, 'intake', card.id, 'source.json'), JSON.stringify(card));
          await writeFile(join(root, 'catalogue/src/sections', card.target.type, 'variants', card.target.variant, 'manifest.json'), JSON.stringify(manifest));
        }
        const accepted = (await scanIntake({ root })).filter(entry => entry.production);
        assert.deepEqual(accepted.map(entry => entry.key), production.map(entry => entry.key));
        assert.ok(accepted.every(entry => entry.card.source.licence_status === status));
      } finally { await rm(root, { recursive: true, force: true }); }
    });
  }
});

test('[AC-28] intake scan keeps identity, source, licence, copying and review gates', async t => {
  await access(new URL('intake/source.schema.json', repo));
  const { scanIntake } = await import('../../intake/scan.mjs');
  const failures = {
    missing: /missing or invalid source card/,
    drift: /manifest source differs from card/,
    unclear: /unclear licence is forbidden in production/,
    id: /card id differs from directory/,
    'candidate-target': /manifest source differs from card/,
    duplicate: /duplicate card target/,
    copied_code: /copied_code.*must be equal to constant/,
    copied_assets: /copied_assets.*must be equal to constant/,
    review: /review\/status.*must be equal to one of the allowed values/,
    'candidate-status': /review-only candidate must be explicitly unclear/,
    'candidate-script': /forbidden|not allowed/i,
    'candidate-directive': /forbidden|not allowed/i,
  };
  for (const [change, expected] of Object.entries(failures)) await t.test(change, async () => {
    const root = await mkdtemp(join(tmpdir(), 'intake-test-'));
    try {
      await cp(new URL('catalogue/', repo), join(root, 'catalogue'), { recursive: true });
      await cp(new URL('intake/', repo), join(root, 'intake'), { recursive: true });
      const candidate = await addQuarantinedCandidate(root);
      const cardPath = join(root, 'intake/fulldev-hero/source.json');
      const card = await readJson(cardPath);
      if (change === 'candidate-target') {
        const path = join(candidate, 'manifest.json');
        const manifest = await readJson(path);
        manifest.id = 'wrong-target';
        await writeFile(path, JSON.stringify(manifest));
      } else if (change === 'candidate-status') {
        for (const name of ['source.json', 'manifest.json']) {
          const path = join(candidate, name);
          const record = await readJson(path);
          record.source.licence_status = 'allowed';
          await writeFile(path, JSON.stringify(record));
        }
      } else if (change.startsWith('candidate-')) {
        const component = join(candidate, 'index.astro');
        const unsafe = change === 'candidate-script' ? '<script>alert(1)</script>' : '<Fragment set:html={content.title} />';
        await writeFile(component, await readFile(component, 'utf8') + unsafe);
      } else if (change === 'missing') await rm(cardPath);
      else {
        if (change === 'drift') card.source.author = 'Changed attribution';
        if (change === 'unclear') card.source.licence_status = 'unclear';
        if (change === 'id') card.id = 'wrong-id';
        if (change === 'copied_code' || change === 'copied_assets') card.implementation[change] = true;
        if (change === 'review') card.review.status = 'approved';
        if (change === 'duplicate') {
          const duplicate = structuredClone(card);
          duplicate.id = 'duplicate-card';
          await mkdir(join(root, 'intake/duplicate-card'));
          await writeFile(join(root, 'intake/duplicate-card/source.json'), JSON.stringify(duplicate));
        }
        await writeFile(cardPath, JSON.stringify(card));
      }
      await assert.rejects(scanIntake({ root }), expected);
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
    const candidate = await addQuarantinedCandidate(root);
    const target = join(root, 'src/sections/hero/variants/quarantine-probe');
    await mkdir(target, { recursive: true });
    await cp(join(candidate, 'index.astro'), join(target, 'index.astro'));
    await cp(join(candidate, 'manifest.json'), join(target, 'manifest.json'));
    let started = false;
    const catalogue = new AstroCatalogue({ root, runBuild: async () => { started = true; } });
    const f = fixture();
    f.page.sections[0].variant = 'quarantine-probe';
    await assert.rejects(catalogue.build(f), /hero\/quarantine-probe\/manifest.*licence_status/);
    assert.equal(started, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('intake refuses a symlinked candidate manifest and a symlinked intake directory', async () => {
  const { symlink, rename } = await import('node:fs/promises');
  const { scanIntake } = await import('../../intake/scan.mjs');
  const root = await mkdtemp(join(tmpdir(), 'intake-symlink-'));
  try {
    for (const directory of ['catalogue', 'intake']) await cp(new URL(`${directory}/`, repo), join(root, directory), { recursive: true });
    const candidate = await addQuarantinedCandidate(root);
    await rename(join(candidate, 'manifest.json'), join(root, 'outside.json'));
    await symlink(join(root, 'outside.json'), join(candidate, 'manifest.json'));
    await assert.rejects(scanIntake({ root }), /candidate manifest must be a regular file/);
    await rm(candidate, { recursive: true });
    await rename(join(root, 'intake'), join(root, 'real-intake'));
    await symlink(join(root, 'real-intake'), join(root, 'intake'));
    await assert.rejects(scanIntake({ root }), /intake must be a regular directory/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
