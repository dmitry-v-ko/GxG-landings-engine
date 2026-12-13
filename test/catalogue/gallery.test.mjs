import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'parse5';

const nodes = node => [node, ...(node.childNodes ?? []).flatMap(nodes)];

test('[AC-28] static gallery is generated from all intake manifests and preserves quarantine labels', async t => {
  await access(new URL('../../catalogue/gallery/build.mjs', import.meta.url));
  const { buildGallery } = await import('../../catalogue/gallery/build.mjs');
  const output = await mkdtemp(join(tmpdir(), 'gallery-test-'));
  try {
    const { entries, cases } = await buildGallery({ output });
    const index = await readFile(join(output, 'index.html'), 'utf8');
    assert.match(index, /Kairo \(unidentified\)/);
    assert.match(index, /unclear.*review only/i);
    const composed = cases.find(sample => sample.composed);
    assert.equal(composed.path, 'reverse/index.html');
    assert.deepEqual(composed.sections.map(section => section.type), ['hero', 'time', 'how', 'intent', 'features', 'control', 'faq', 'lead']);
    assert.equal(composed.sections.filter(section => section.type === 'lead').length, 1);
    await t.test('[AC-40] composed HTML and linked CSS/JS exclude quarantined Kairo code', async () => {
      const kairo = cases.find(sample => sample.key === 'hero/device');
      assert.equal(kairo.production, false);
      const preview = await readFile(join(output, kairo.path), 'utf8');
      const copy = nodes(parse(preview)).find(node => node.attrs?.some(attr => attr.name === 'class' && attr.value === 'copy'));
      const scopes = copy.attrs.filter(attr => attr.name.startsWith('data-astro-cid-')).map(attr => attr.name);
      assert.ok(scopes.length, 'Kairo preview must retain its scoped markup and class');
      const html = await readFile(join(output, composed.path), 'utf8');
      const resources = nodes(parse(html)).flatMap(node => {
        const name = node.tagName === 'link' ? 'href' : node.tagName === 'script' ? 'src' : null;
        return node.attrs?.filter(attr => attr.name === name).map(attr => attr.value) ?? [];
      });
      assert.ok(resources.some(path => path.endsWith('.css')), 'inspect emitted CSS, not only HTML');
      for (const path of [`/${composed.path}`, ...resources]) {
        const url = new URL(path, `http://gallery/${composed.path}`);
        const source = await readFile(join(output, url.pathname), 'utf8');
        for (const scope of scopes) assert.ok(!source.includes(scope), `${path} contains Kairo scope ${scope}`);
        assert.doesNotMatch(source, /kairo|sections\/hero\/variants\/device/i, `${path} contains quarantined source`);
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
      if (sample.composed) {
        const video = elements.find(n => n.tagName === 'video');
        assert.ok(video);
        for (const name of ['autoplay', 'muted', 'loop', 'playsinline', 'controls', 'poster']) assert.ok(video.attrs.some(a => a.name === name));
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
      assert.ok(!html.includes('https://'), 'previews must not fetch source code or assets');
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
