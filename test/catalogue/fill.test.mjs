import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'parse5';
import { AstroCatalogue, checkHtml } from '../../src/adapters/catalogue/astro-catalogue.mjs';
import { fixture } from './fixture.mjs';

const profileRoot = new URL('../fixtures/profiles/clients/reverse/v1/', import.meta.url);
const profile = JSON.parse(readFileSync(new URL('profile.json', profileRoot)));
const nodes = node => [node, ...(node.childNodes ?? []).flatMap(nodes)];
const expectedTypes = ['hero', 'time', 'how', 'intent', 'features', 'control', 'points', 'story', 'faq', 'lead'];

function reverseInput() {
  const paths = new Set([
    ...profile.images.map(image => image.path), profile.logo.primary, profile.logo.on_dark,
    ...Object.values(profile.tokens.font).flatMap(font => [font.licence.path, ...font.files.map(file => file.path)]),
  ]);
  return {
    tokens: structuredClone(profile.tokens),
    assets: { images: profile.images, logo: profile.logo, files: Object.fromEntries([...paths].map(path => [path, readFileSync(new URL(path, profileRoot))])) },
    page: fixture().page,
    tracking: fixture().tracking,
  };
}

test('[AC-10] catalogue covers all eight legacy blocks and offers distinct hero, features and lead choices', () => {
  const blocks = new AstroCatalogue().list().blocks;
  assert.deepEqual(blocks.map(block => block.type).sort(), [...expectedTypes].sort());
  for (const type of ['hero', 'features', 'lead']) assert.ok(blocks.find(block => block.type === type).variants.length >= 2, type);
});

test('landing layout advertises every optional catalogue type to callers', () => {
  const layout = new AstroCatalogue().list().layouts.find(layout => layout.id === 'landing');
  assert.deepEqual(layout.sections_optional, expectedTypes.filter(type => !['hero', 'lead'].includes(type)).sort());
});

test('[AC-10] pinned ReVerse profile emits every token and only byte-identical pinned assets', async () => {
  const input = reverseInput();
  const reverse = JSON.parse(readFileSync(new URL('../../catalogue/themes/reverse.json', import.meta.url)));
  assert.deepEqual(reverse, profile.tokens, 'ReVerse theme must preserve every v1 profile value');
  input.tokens = reverse;
  input.page.sections[0].content.media.image = 'night-landscape';
  const files = await new AstroCatalogue().build(input);
  checkHtml(files, { posthogHost: input.tracking.host, tracking: true });
  const css = Object.entries(files).find(([path]) => path.endsWith('/theme.css'))[1].toString();
  for (const [group, values] of Object.entries(profile.tokens)) for (const [role, value] of Object.entries(values)) {
    assert.ok(css.includes(`--${group}-${role.replaceAll('_', '-')}:${group === 'font' ? JSON.stringify(value.family) : value};`), `${group}/${role}`);
  }
  const emitted = Object.keys(files).filter(path => path.startsWith('_assets/') && !path.endsWith('/theme.css'));
  assert.equal(emitted.length, Object.keys(input.assets.files).length);
  for (const path of emitted) assert.deepEqual(files[path], input.assets.files[path.split('/').slice(2).join('/')], path);
  const htmlNodes = nodes(parse(files['index.html'].toString()));
  for (const node of htmlNodes) for (const attr of node.attrs ?? []) if (['src', 'href'].includes(attr.name) && !attr.value.startsWith('#')) {
    assert.ok(files[attr.value.slice(1)], attr.value);
  }
  assert.ok(htmlNodes.some(node => node.tagName === 'img' && node.attrs.some(attr => attr.name === 'src' && attr.value.endsWith('/logo/reverse.png'))));
  assert.ok(htmlNodes.some(node => node.tagName === 'img' && node.attrs.some(attr => attr.name === 'src' && attr.value.endsWith('/images/asset02.jpg'))));
  for (const font of Object.values(profile.tokens.font)) for (const file of font.files) assert.ok(css.includes(`/${file.path}`));
});

test('[AC-27] full eight-block page changes only theme token values under ReVerse and Ember', async () => {
  const input = reverseInput();
  const { sampleSection } = await import('../../catalogue/gallery/samples.mjs');
  const blocks = new AstroCatalogue().list().blocks;
  input.page.sections = expectedTypes.map(type => {
    const block = blocks.find(block => block.type === type);
    assert.ok(block, `missing ${type}`);
    const manifest = block.variants.find(variant => variant.id === ({ hero: 'split', features: 'cards', lead: 'split' }[type])) ?? block.variants[0];
    const section = sampleSection(block, manifest, 'normal', true);
    if (section.content.media) section.content.media.image = manifest.media_kinds.includes('screen') ? 'hero-phone' : 'night-landscape';
    return section;
  });
  const originalPage = structuredClone(input.page);
  const catalogue = new AstroCatalogue();
  const first = await catalogue.build(input);
  const renderedText = nodes(parse(first['index.html'].toString())).filter(node => node.nodeName === '#text').map(node => node.value).join(' ');
  function assertShown(value, field = '') {
    if (['media', 'action', 'tone'].includes(field)) return;
    if (typeof value === 'string') assert.ok(renderedText.includes(value), `missing content: ${field}`);
    else if (Array.isArray(value)) value.forEach(item => assertShown(item));
    else for (const [key, child] of Object.entries(value)) assertShown(child, key);
  }
  for (const section of originalPage.sections) assertShown(section.content);
  input.tokens = JSON.parse(readFileSync(new URL('../../catalogue/themes/ember.json', import.meta.url)));
  const second = await catalogue.build(input);
  assert.deepEqual(input.page, originalPage);
  const normalized = files => Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path.replace(/_assets\/[a-f0-9]{64}/g, '_assets/THEME'), path.endsWith('.html') ? Buffer.from(bytes.toString().replace(/_assets\/[a-f0-9]{64}/g, '_assets/THEME')) : bytes]));
  const a = normalized(first), b = normalized(second);
  assert.notDeepEqual(a['_assets/THEME/theme.css'], b['_assets/THEME/theme.css']);
  delete a['_assets/THEME/theme.css']; delete b['_assets/THEME/theme.css'];
  assert.deepEqual(a, b, 'all markup, component CSS, images, logos and other files remain identical');
});

test('points anchors must not repeat another section id', () => {
  const catalogue = new AstroCatalogue();
  const page = JSON.parse(readFileSync(new URL('../../catalogue/examples/reverse-original.json', import.meta.url)));
  const { assets } = reverseInput();
  catalogue.validatePage({ page, assets });
  const clash = structuredClone(page);
  clash.sections[7].options.anchor = 'control';
  assert.throws(() => catalogue.validatePage({ page: clash, assets }), error => error.code === 'invalid_input' && /anchor/.test(error.field));
});
