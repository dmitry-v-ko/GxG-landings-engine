import test from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { FixtureProfileSource } from '../../src/adapters/profile/fixture-profile-source.mjs';
import { fixture, request, manifest, put } from './support.mjs';

const svg = body => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${body}</svg>`;
const rejectsSvgPath = path => error => {
  assert.equal(error.code, 'invalid_input');
  assert.equal(error.retryable, false);
  assert.ok(error.message.includes(path), 'SVG errors must name the rejected relative file path');
  return true;
};
const cases = [
  ['script', svg('<script>alert(1)</script>')],
  ['foreignObject', svg('<foreignObject><div>html</div></foreignObject>')],
  ['event attribute', svg('<path onload="alert(1)"/>')],
  ['mixed-case event attribute', svg('<path oNload="alert(1)"/>')],
  ['https href', svg('<use href="https://untrusted.test/a.svg#id"/>')],
  ['relative href', svg('<use href="other.svg#id"/>')],
  ['xlink href', svg('<use xlink:href="//untrusted.test/x"/>')],
  ['data href', svg('<use href="data:image/svg+xml,evil"/>')],
  ['entity-encoded href', svg('<use href="&#104;ttps://untrusted.test/x"/>')],
  ['external paint', svg('<path fill="url(https://untrusted.test/x)"/>')],
  ['external style', svg('<path style="fill:url(https://untrusted.test/x)"/>')],
  ['escaped CSS', svg('<path style="fill:u\\72l(https://untrusted.test/x)"/>')],
  ['CSS comment bypass', svg('<path style="fill:u/**/rl(https://untrusted.test/x)"/>')],
  ['animate', svg('<animate attributeName="href" values="https://untrusted.test/x"/>')],
  ['set', svg('<set attributeName="onload" to="alert(1)"/>')],
  ['image', svg('<image href="#id"/>')],
  ['style element', svg('<style>@import "https://untrusted.test/x";</style>')],
  ['namespace alias', '<s:svg xmlns:s="http://www.w3.org/2000/svg"><s:script/></s:svg>'],
  ['foreign namespace', '<svg xmlns="http://www.w3.org/1999/xhtml"/>'],
  ['xml base', svg('<g xml:base="https://untrusted.test/"><use href="#id"/></g>')],
  ['doctype', '<!DOCTYPE svg SYSTEM "https://untrusted.test/x">' + svg('')],
  ['processing instruction', '<?xml-stylesheet href="https://untrusted.test/x"?>' + svg('')],
  ['mismatched close', svg('<g></path>')],
  ['duplicate attribute', svg('<path fill="red" fill="blue"/>')],
  ['unclosed quote', svg('<path fill="red/>')],
  ['multiple roots', svg('') + svg('')],
  ['plain HTML', '<html><img src=x onerror=alert(1)></html>'],
];

for (const [name, content] of cases) for (const path of ['logo/mark.svg', 'images/hero.svg']) {
  test(`[AC-32] rejects ${name} in ${path}`, async t => {
    const f = await fixture(t); await put(f.directory, path, content); await manifest(f.directory);
    await assert.rejects(new FixtureProfileSource({ root: f.root, tenant: request.tenant }).get(request), rejectsSvgPath(path));
  });
}

test('[AC-32] static SVG shapes, gradients and local references remain usable as image bytes', async t => {
  const f = await fixture(t);
  const content = svg('<title>A &amp; B</title><defs><linearGradient id="paint"><stop offset="0" stop-color="#ffffff"/></linearGradient><path id="shape" d="M0 0h10v10z"/></defs><g fill="url(#paint)"><use href="#shape"/><use xlink:href="&#35;shape"/></g>');
  await put(f.directory, 'images/hero.svg', content); await manifest(f.directory);
  const result = await new FixtureProfileSource({ root: f.root, tenant: request.tenant }).get(request);
  assert.equal((await result.files('images/hero.svg')).toString(), content);
});

for (const path of ['logo/mark.SVG', 'images/hero.SvG', 'fonts/x/L.SVG']) {
  test(`[AC-32] SVG gate names uppercase or mixed-case path ${path}`, async t => {
    const f = await fixture(t);
    if (path.startsWith('logo/')) {
      await rm(join(f.directory, f.data.logo.primary)); f.data.logo.primary = path;
    } else if (path.startsWith('images/')) {
      await rm(join(f.directory, f.data.images[0].path)); f.data.images[0].path = path;
    } else {
      await rm(join(f.directory, f.data.tokens.font.body.licence.path));
      for (const font of Object.values(f.data.tokens.font)) font.licence.path = path;
    }
    await put(f.directory, path, svg('<script>untrusted-payload</script>')); await f.save();
    await assert.rejects(new FixtureProfileSource({ root: f.root, tenant: request.tenant }).get(request), error => {
      rejectsSvgPath(path)(error);
      assert.ok(!error.message.includes('untrusted-payload'));
      return true;
    });
  });
}

test('[AC-32] valid uppercase SVG logo and mixed-case image extension pass the same gate', async t => {
  const f = await fixture(t), content = svg('<path d="M0 0h10v10z"/>');
  await rm(join(f.directory, f.data.logo.primary)); await rm(join(f.directory, f.data.images[0].path));
  f.data.logo.primary = 'logo/mark.SVG'; f.data.images[0].path = 'images/hero.SvG';
  await put(f.directory, f.data.logo.primary, content); await put(f.directory, f.data.images[0].path, content); await f.save();
  const result = await new FixtureProfileSource({ root: f.root, tenant: request.tenant }).get(request);
  assert.equal((await result.files(f.data.logo.primary)).toString(), content);
  assert.equal((await result.files(f.data.images[0].path)).toString(), content);
});

test('[AC-32] invalid UTF-8 SVG error names its file', async t => {
  const f = await fixture(t), path = 'images/hero.svg';
  await put(f.directory, path, Buffer.from([0xff])); await manifest(f.directory);
  await assert.rejects(new FixtureProfileSource({ root: f.root, tenant: request.tenant }).get(request), rejectsSvgPath(path));
});
