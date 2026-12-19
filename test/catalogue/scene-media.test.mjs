import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { AstroCatalogue } from '../../src/adapters/catalogue/astro-catalogue.mjs';
import { galleryThemes } from '../../catalogue/gallery/samples.mjs';

const example = async () => JSON.parse(await readFile(new URL('../../catalogue/examples/reverse.json', import.meta.url)));

test('[AC-40] scene media resolves only validated IDs to emitted local assets', async () => {
  const { resolveSectionMedia } = await import('../../src/adapters/catalogue/media.mjs');
  const { assets } = galleryThemes();
  const page = await example();
  page.sections[0].variant = 'center';
  page.sections[0].content.media = { image: 'brand-film', poster: 'night-landscape' };
  page.sections[3].content.media = { image: 'restaurant-expenses', companion: 'hero-phone' };
  page.sections[5].content.media = { image: 'spending-insight', scene: 'team', scene_caption: 'The team', caption: 'Your approval', security: 'secure-connection' };
  new AstroCatalogue().validatePage({ page, assets });
  const hero = resolveSectionMedia(page.sections[0], assets, '/assets');
  assert.equal(hero.src, '/assets/images/asset10.mp4');
  assert.equal(hero.poster.src, '/assets/images/asset02.jpg');
  assert.equal(resolveSectionMedia(page.sections[3], assets, '/assets').companion.kind, 'screen');
  assert.equal(resolveSectionMedia(page.sections[5], assets, '/assets').scene.kind, 'wide');
  assert.equal(resolveSectionMedia(page.sections[5], assets, '/assets').security.src, '/assets/images/asset07.jpg');
  assert.throws(() => resolveSectionMedia(page.sections[0], assets, 'https://example.com'), /local/);
  assert.throws(() => resolveSectionMedia(page.sections[0], { ...assets, files: {} }, '/assets'), /emitted/);
});

test('[AC-40] scene media rejects unknown IDs, wrong kinds, raw URLs and traversal', async () => {
  const { assets } = galleryThemes();
  const catalogue = new AstroCatalogue();
  for (const [index, key, id] of [[0, 'poster', 'missing'], [0, 'poster', 'brand-film'], [0, 'poster', 'https://example.com/p.jpg'], [0, 'poster', '../night-landscape'], [3, 'companion', 'team'], [5, 'scene', 'spending-insight'], [0, 'unexpected', 'team'], [5, 'security', 'team'], [5, 'security', 'missing'], [5, 'security', 'https://example.com/screen.jpg'], [5, 'security', '../secure-connection']]) {
    const page = await example();
    page.sections[index].content.media[key] = id;
    assert.throws(() => catalogue.validatePage({ page, assets }), undefined, `${key}: ${id}`);
  }
});

test('[AC-40] production build emits the approved device hero, pair and photo scenes', async () => {
  const { fixture } = await import('./fixture.mjs');
  const { themes, assets } = galleryThemes();
  const input = fixture();
  input.page = { ...await example(), key: 'example' };
  input.tracking.theme = 'reverse';
  input.tokens = themes.reverse;
  input.assets = assets;
  const files = await new AstroCatalogue().build(input);
  const html = files['index.html'].toString();
  assert.equal(input.page.sections[0].variant, 'device');
  assert.match(html, /<section id="hero"/);
  for (const name of ['asset02.jpg', 'asset01.jpg', 'asset05.jpg', 'asset09.jpg', 'asset07.jpg']) assert.ok(html.includes(name), name);
  assert.ok(!html.includes('asset10.mp4'));
  assert.ok(html.includes('product-preview'));
  assert.ok(html.includes('footer-columns'));
});

test('[AC-40] device hero rejects non-screen media', async () => {
  const { assets } = galleryThemes();
  for (const image of ['brand-film', 'night-landscape']) {
    const page = await example();
    page.sections[0].content.media = { image };
    assert.throws(() => new AstroCatalogue().validatePage({ page, assets }), /variant does not accept/);
  }
});


test('[AC-40] privacy copy and its validated security screen are an atomic scene', async () => {
  const { assets } = galleryThemes();
  const catalogue = new AstroCatalogue();
  for (const remove of ['copy', 'screen']) {
    const page = await example();
    if (remove === 'copy') delete page.sections[5].content.privacy;
    else delete page.sections[5].content.media.security;
    assert.throws(() => catalogue.validatePage({ page, assets }), /supplied together/);
  }
  const page = await example();
  page.sections[5].content.privacy.script = 'unexpected';
  assert.throws(() => catalogue.validatePage({ page, assets }), /additional properties/);
});
