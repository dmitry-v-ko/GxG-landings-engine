import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'parse5';
import { buildQuarantineGallery, quarantineMarkers } from './quarantine-fixture.mjs';

const nodes = node => [node, ...(node.childNodes ?? []).flatMap(nodes)];

test('[AC-28] static gallery is generated from all intake manifests and preserves quarantine labels', async t => {
  await access(new URL('../../catalogue/gallery/build.mjs', import.meta.url));
  const { buildGallery } = await import('../../catalogue/gallery/build.mjs');
  const output = await mkdtemp(join(tmpdir(), 'gallery-test-'));
  try {
    const { entries, cases } = await buildQuarantineGallery({ output });
    const index = await readFile(join(output, 'index.html'), 'utf8');
    assert.match(index, /Kairo/);
    assert.match(index, /unclear.*review only/i);
    const composed = cases.find(sample => sample.composed);
    assert.equal(composed.path, 'reverse/index.html');
    assert.deepEqual(composed.sections.map(section => section.type), ['hero', 'time', 'how', 'intent', 'features', 'control', 'faq', 'lead']);
    assert.equal(composed.sections.filter(section => section.type === 'lead').length, 1);
    assert.equal(composed.sections[0].variant, 'device');
    assert.deepEqual(composed.sections[0].content.media, { image: 'hero-phone' });
    await t.test('[AC-40] composed HTML and linked CSS/JS include approved device but exclude every quarantined candidate', async () => {
      const kairo = cases.find(sample => sample.key === 'hero/device');
      assert.equal(kairo.production, true);
      const preview = await readFile(join(output, kairo.path), 'utf8');
      const copy = nodes(parse(preview)).find(node => node.attrs?.some(attr => attr.name === 'class' && attr.value === 'copy'));
      const scopes = copy.attrs.filter(attr => attr.name.startsWith('data-astro-cid-')).map(attr => attr.name);
      assert.ok(scopes.length, 'Device preview must retain its scoped markup and class');
      const html = await readFile(join(output, composed.path), 'utf8');
      for (const scope of scopes) assert.ok(html.includes(scope), `approved device scope ${scope} must render`);
      const quarantined = await quarantineMarkers({ cases, output });
      const resources = nodes(parse(html)).flatMap(node => {
        const name = node.tagName === 'link' ? 'href' : node.tagName === 'script' ? 'src' : null;
        return node.attrs?.filter(attr => attr.name === name).map(attr => attr.value) ?? [];
      });
      assert.ok(resources.some(path => path.endsWith('.css')), 'inspect emitted CSS, not only HTML');
      for (const path of [`/${composed.path}`, ...resources]) {
        const url = new URL(path, `http://gallery/${composed.path}`);
        const source = await readFile(join(output, url.pathname), 'utf8');
        for (const marker of quarantined) assert.ok(!source.includes(marker), `${path} contains quarantined marker ${marker}`);
        assert.ok(!source.includes('quarantine-probe'), `${path} contains test candidate CSS`);
      }
    });
    for (const entry of entries) {
      assert.ok(index.includes(entry.key));
      for (const theme of ['reverse', 'ember']) for (const copy of ['short', 'normal', 'limit']) {
        assert.ok(cases.some(c => c.key === entry.key && c.theme === theme && c.copy === copy), `${entry.key}/${theme}/${copy}`);
      }
    }
    for (const sample of cases) {
      const html = await readFile(join(output, sample.path), 'utf8');
      const elements = nodes(parse(html));
      assert.equal(elements.filter(n => n.tagName === 'h1').length, 1);
      if (sample.id === 'reverse-original') {
        const ids = elements.filter(n => n.tagName === 'section').map(n => n.attrs.find(a => a.name === 'id')?.value);
        assert.deepEqual(ids, ['hero', 'time', 'how', 'intent', 'features', 'control', 'story', 'security', 'faq', 'lead'], 'all ten original sections in the original order');
        assert.equal(elements.filter(n => n.tagName === 'video').length, 1, 'the brand film plays in the hero');
      }
      if (sample.id === 'reverse') {
        assert.equal(elements.filter(n => n.tagName === 'video').length, 0);
        const heroSection = elements.find(n => n.tagName === 'section');
        assert.ok(heroSection.attrs.some(attr => attr.name === 'id' && attr.value === 'hero'), 'header skip link must target the hero');
        const hero = nodes(heroSection);
        assert.ok(hero.some(n => n.tagName === 'img' && n.attrs.some(a => a.name === 'src' && a.value.endsWith('/images/asset01.jpg'))));
        const classes = name => elements.filter(n => n.attrs?.some(a => a.name === 'class' && a.value.split(' ').includes(name)));
        assert.equal(classes('product-preview').length, 4);
        assert.equal(classes('device-pair').length, 1);
        assert.equal(classes('photo-scene').length, 1);
        assert.equal(classes('privacy-scene').length, 1);
        assert.equal(classes('photo-story').length, 1);
        assert.equal(classes('grid-caption').length, 1);
        assert.equal(classes('faq-answer').length, 4);
        assert.equal(classes('footer-columns').length, 1);
      }

      assert.equal(elements.filter(n => n.tagName === 'script').length, 0);
      const links = elements.filter(n => n.tagName === 'a').map(n => n.attrs.find(a => a.name === 'href')?.value);
      assert.ok(!html.replace(/<a class="footer-link"[^>]*href="https:\/\/[^"]+"/g, '').includes('https://'), 'previews must not fetch source code or assets');
      if (sample.id === 'reverse-original') {
        assert.deepEqual(links.filter(href => /^(https|mailto):/.test(href)), ['mailto:hello@revrs.ai', 'https://revrs.ai/legal', 'https://revrs.ai/terms', 'https://revrs.ai/cookies'], 'original footer links');
        assert.equal(elements.filter(n => n.attrs?.some(a => a.name === 'class' && a.value.split(' ').includes('footer-title'))).length, 1);
      }
      assert.equal(elements.filter(n => n.tagName === 'form').length, sample.composed || sample.key.startsWith('lead/') ? 1 : 0, 'forms belong only to lead previews or the page ending');
    }
    await writeFile(join(output, 'stale-preview.html'), 'Old candidate');
    await buildGallery({ output });
    await assert.rejects(access(join(output, 'stale-preview.html')), /ENOENT/);
  } finally { await rm(output, { recursive: true, force: true }); }
});

test('gallery refuses to overwrite a nonempty directory it does not own', async () => {
  const { buildGallery } = await import('../../catalogue/gallery/build.mjs');
  const output = await mkdtemp(join(tmpdir(), 'gallery-unowned-'));
  try {
    await writeFile(join(output, 'keep.txt'), 'Keep this file');
    await assert.rejects(buildGallery({ output }), /not a gallery output/i);
    assert.equal(await readFile(join(output, 'keep.txt'), 'utf8'), 'Keep this file');
  } finally { await rm(output, { recursive: true, force: true }); }
});

test('gallery refuses a variant file that has no admitted intake entry before any Astro build', async () => {
  const { cp, mkdir } = await import('node:fs/promises');
  const { buildGallery } = await import('../../catalogue/gallery/build.mjs');
  const root = await mkdtemp(join(tmpdir(), 'orphan-gallery-'));
  try {
    for (const directory of ['catalogue', 'intake']) await cp(new URL(`../../${directory}/`, import.meta.url), join(root, directory), { recursive: true });
    const orphan = join(root, 'catalogue/src/sections/hero/variants/unlisted');
    await mkdir(orphan, { recursive: true });
    await writeFile(join(orphan, 'index.astro'), `---\nthrow new Error('orphan variant was imported');\n---\n<p>orphan</p>`);
    await assert.rejects(buildGallery({ output: join(root, 'out'), root }), /hero\/unlisted has no admitted intake entry/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
