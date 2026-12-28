import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile, mkdtemp } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { checkFaviconPng, applyFavicon } from '../../src/favicon.mjs';
import { build } from '../../src/build.mjs';
import { loadProfile, studioFavicon } from '../../src/profiles.mjs';
import { refreshInputs, refreshFiles } from '../../scripts/operator-refresh-tracking.mjs';
import { trackingPath } from '../../src/adapters/posthog/tracking.mjs';
import { FixtureProfileSource } from '../profile/fixture-profile-source.mjs';
import { fixture, request, manifest, put } from '../profile/support.mjs';
import { fixtureRoot } from '../support/fixture.mjs';

const asset = (client, name) => readFileSync(new URL(`../../clients/${client}/landings/assets/${name}`, import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const png = (width, height = width, pad = 0) => {
  const bytes = Buffer.alloc(33 + pad);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.writeUInt32BE(13, 8); bytes.write('IHDR', 12, 'latin1'); bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20);
  return bytes;
};

test('brand favicons are square PNGs within their size limits; anything else is refused', () => {
  for (const client of ['reverse', 'gxg-test']) {
    assert.equal(checkFaviconPng(asset(client, 'favicon-32.png'), 'icon'), 32);
    assert.ok(checkFaviconPng(asset(client, 'apple-touch-icon.png'), 'apple_touch_icon') >= 180);
  }
  assert.throws(() => checkFaviconPng(Buffer.from('<svg/>'), 'icon'), /not a PNG/);
  assert.throws(() => checkFaviconPng(png(32, 16), 'icon'), /square/);
  assert.throws(() => checkFaviconPng(png(180), 'icon'), /16-64 px/);
  assert.throws(() => checkFaviconPng(png(32), 'apple_touch_icon'), /120-512 px/);
  assert.throws(() => checkFaviconPng(png(32, 32, 20000), 'icon'), /larger than/);
});

test('applyFavicon replaces every icon link in the head, keeps the rest of the page and is idempotent', () => {
  const tags = '<link rel="icon" type="image/png" sizes="32x32" href="/a.png"><link rel="apple-touch-icon" href="/b.png">';
  const page = '<!doctype html><html><head>\n    <link rel="icon" href="/assets/asset00.png" />\n    <link rel="stylesheet" href="/landing.css" />\n    <LINK REL="Shortcut Icon" href="/x.ico">\n  </head><body><link rel="icon" href="/body-is-untouched.png"></body></html>';
  const once = applyFavicon(page, tags);
  assert.equal(once, '<!doctype html><html><head>\n    <link rel="stylesheet" href="/landing.css" />\n    ' + tags + '</head><body><link rel="icon" href="/body-is-untouched.png"></body></html>');
  assert.equal(applyFavicon(once, tags), once);
  assert.throws(() => applyFavicon('<p>no head</p>', tags), /no <\/head>/);
});

test('a studio profile favicon must name PNG files in landings/assets', async () => {
  const assets = new URL('../../clients/reverse/landings/assets/', import.meta.url).pathname;
  const { html } = await studioFavicon({ icon: 'favicon-32.png', apple_touch_icon: 'apple-touch-icon.png' }, assets);
  assert.equal(html, '<link rel="icon" type="image/png" sizes="32x32" href="/assets/favicon-32.png"><link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">');
  for (const bad of [null, {}, { icon: '../profile.json' }, { icon: 'favicon-32.png', extra: 'x.png' }, { icon: 'asset01.jpg' }])
    await assert.rejects(studioFavicon(bad, assets), /favicon/);
  await assert.rejects(studioFavicon({ icon: 'asset00.png' }, assets), /favicon asset00.png/, 'the logo PNG is no favicon');
  assert.equal((await studioFavicon(undefined, assets)).html, '');
});

test('reverse and GxG studio profiles configure their own favicon; _template has none', async () => {
  const root = new URL('../../', import.meta.url).pathname;
  for (const client of ['reverse', 'gxg-test']) {
    const { favicon } = await loadProfile(root, {}, client);
    assert.match(favicon.html, /^<link rel="icon" type="image\/png" sizes="32x32" href="\/assets\/favicon-32\.png"><link rel="apple-touch-icon" href="\/assets\/apple-touch-icon\.png">$/);
  }
  assert.equal((await loadProfile(root, {}, '_template')).favicon.html, '');
});

test('studio build pages use the client favicon and copy its files into the output', async () => {
  const root = await fixtureRoot();
  const result = await build({ root, codes: ['budget'], outputRoot: await mkdtemp(join(tmpdir(), 'favicon-build-')) });
  const html = await readFile(join(result.directory, 'public/v/budget/index.html'), 'utf8');
  const head = html.slice(0, html.indexOf('</head>'));
  assert.equal((head.match(/rel="(?:icon|apple-touch-icon)"/g) ?? []).length, 2);
  assert.ok(head.includes('<link rel="icon" type="image/png" sizes="32x32" href="/assets/favicon-32.png"><link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">'));
  assert.ok(!head.includes('asset00.png'), 'the transparent logo is no longer the tab icon');
  for (const name of ['favicon-32.png', 'apple-touch-icon.png'])
    assert.ok((await readFile(join(result.directory, 'public/assets', name))).equals(asset('reverse', name)));
});

test('the bundle profile favicon is validated: PNG only, listed in the checksums, within limits', async t => {
  const f = await fixture(t);
  f.data.favicon = { icon: 'favicon/favicon-32.png', apple_touch_icon: 'favicon/apple-touch-icon.png' };
  await put(f.directory, 'favicon/favicon-32.png', asset('gxg-test', 'favicon-32.png'));
  await put(f.directory, 'favicon/apple-touch-icon.png', asset('gxg-test', 'apple-touch-icon.png'));
  await f.save();
  const source = () => new FixtureProfileSource({ root: f.root, tenant: request.tenant });
  const { profile, files } = await source().get(request);
  assert.ok((await files(profile.favicon.icon)).equals(asset('gxg-test', 'favicon-32.png')));
  await put(f.directory, 'favicon/favicon-32.png', asset('gxg-test', 'apple-touch-icon.png'));
  await manifest(f.directory);
  await assert.rejects(source().get(request), error => error.code === 'invalid_input' && /favicon/.test(error.message));
  f.data.favicon = { icon: 'favicon/favicon.svg' };
  await f.save();
  await assert.rejects(source().get(request), error => error.code === 'invalid_input');
});

test('operator refresh puts the profile favicon into every live page head and the deployment, idempotently', async () => {
  const profileDirectory = new URL('../fixtures/profiles/clients/reverse/v5/', import.meta.url).pathname;
  const profile = JSON.parse(await readFile(join(profileDirectory, 'profile.json'), 'utf8'));
  const inputs = await refreshInputs('reverse', profile, profileDirectory);
  const icon = await readFile(join(profileDirectory, 'favicon/favicon-32.png'));
  const apple = await readFile(join(profileDirectory, 'favicon/apple-touch-icon.png'));
  const iconPath = `_assets/${sha(icon)}/favicon/favicon-32.png`, applePath = `_assets/${sha(apple)}/favicon/apple-touch-icon.png`;
  const tags = `<link rel="icon" type="image/png" sizes="32x32" href="/${iconPath}"><link rel="apple-touch-icon" href="/${applePath}">`;
  const page = head => `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>Page</title>${head}</head><body data-posthog-key="phc_x"><h1>Hi</h1><script src="/_tracking/${'0'.repeat(64)}.js" data-catalogue-tracker></script></body></html>`;
  const live = {
    'h/budget/a/index.html': Buffer.from(page('<link rel="stylesheet" href="/_assets/x/theme.css">')),
    'abc123/index.html': Buffer.from(page('<link rel="icon" href="/old.png">')),
    '_assets/x/theme.css': Buffer.from('body{}'),
  };
  const { files, pages } = refreshFiles(live, inputs);
  assert.deepEqual(pages.sort(), ['abc123/index.html', 'h/budget/a/index.html']);
  for (const path of pages) {
    const html = files[path].toString();
    const head = html.slice(0, html.indexOf('</head>'));
    assert.ok(head.endsWith(tags), path);
    assert.equal((head.match(/rel="(?:icon|apple-touch-icon)"/g) ?? []).length, 2);
    assert.ok(html.includes(`src="${trackingPath}"`));
    assert.ok(html.includes('="2358199994938969"'), 'tracker attributes are refreshed as before');
  }
  assert.ok(files['h/budget/a/index.html'].toString().includes('<link rel="stylesheet" href="/_assets/x/theme.css">'));
  assert.ok(files[iconPath].equals(icon));
  assert.ok(files[applePath].equals(apple));
  assert.ok(files['_assets/x/theme.css'].equals(live['_assets/x/theme.css']));
  const again = refreshFiles(files, inputs).files;
  assert.deepEqual(Object.keys(again).sort(), Object.keys(files).sort());
  for (const path of Object.keys(files)) assert.ok(Buffer.from(again[path]).equals(Buffer.from(files[path])), `refresh is idempotent: ${path}`);
});

test('operator refresh refuses a favicon path outside favicon/ and leaves pages without a favicon profile as before', async () => {
  const profile = { client_id: 'reverse', favicon: { icon: '../../secret.png' } };
  await assert.rejects(refreshInputs('reverse', profile, '/tmp'), /favicon is invalid/);
  const inputs = await refreshInputs('reverse', { client_id: 'reverse' }, '/tmp');
  const html = `<html><head><link rel="icon" href="/kept.png"></head><body><h1>x</h1><script src="/_tracking/${'1'.repeat(64)}.js" data-catalogue-tracker></script></body></html>`;
  const { files } = refreshFiles({ 'abc123/index.html': Buffer.from(html) }, inputs);
  assert.ok(files['abc123/index.html'].toString().includes('<link rel="icon" href="/kept.png">'));
});
