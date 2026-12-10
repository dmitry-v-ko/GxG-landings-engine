import test from 'node:test';
import assert from 'node:assert/strict';
import { FixtureProfileSource } from '../../src/adapters/profile/fixture-profile-source.mjs';
import { fixture, request, manifest, put } from './support.mjs';

const svg = body => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${body}</svg>`;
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
    await assert.rejects(new FixtureProfileSource({ root: f.root, tenant: request.tenant }).get(request), { code: 'invalid_input', retryable: false });
  });
}

test('[AC-32] static SVG shapes, gradients and local references remain usable as image bytes', async t => {
  const f = await fixture(t);
  const content = svg('<title>A &amp; B</title><defs><linearGradient id="paint"><stop offset="0" stop-color="#ffffff"/></linearGradient><path id="shape" d="M0 0h10v10z"/></defs><g fill="url(#paint)"><use href="#shape"/><use xlink:href="&#35;shape"/></g>');
  await put(f.directory, 'images/hero.svg', content); await manifest(f.directory);
  const result = await new FixtureProfileSource({ root: f.root, tenant: request.tenant }).get(request);
  assert.equal((await result.files('images/hero.svg')).toString(), content);
});
