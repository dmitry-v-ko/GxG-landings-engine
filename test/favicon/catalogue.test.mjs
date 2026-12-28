import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parse } from 'parse5';
import { AstroCatalogue } from '../../src/adapters/catalogue/astro-catalogue.mjs';
import { applyFavicon } from '../../src/favicon.mjs';
import { fixture } from '../catalogue/fixture.mjs';

const nodes = node => [node, ...(node.childNodes ?? []).flatMap(nodes)];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const brand = client => ({
  icon: readFileSync(new URL(`../../clients/${client}/landings/assets/favicon-32.png`, import.meta.url)),
  apple: readFileSync(new URL(`../../clients/${client}/landings/assets/apple-touch-icon.png`, import.meta.url)),
});

for (const client of ['reverse', 'gxg-test']) {
  test(`a catalogue page links the ${client} favicon from its profile in the head`, async () => {
    const f = fixture();
    const { icon, apple } = brand(client);
    f.assets.favicon = { icon: 'favicon/favicon-32.png', apple_touch_icon: 'favicon/apple-touch-icon.png' };
    f.assets.files['favicon/favicon-32.png'] = icon;
    f.assets.files['favicon/apple-touch-icon.png'] = apple;
    const files = await new AstroCatalogue().build(f);
    const html = files['index.html'].toString();
    const head = nodes(parse(html)).find(n => n.tagName === 'head');
    const links = nodes(head).filter(n => n.tagName === 'link' && /icon/.test(n.attrs.find(a => a.name === 'rel').value))
      .map(n => Object.fromEntries(n.attrs.map(a => [a.name, a.value])));
    const iconHref = `/_assets/${sha(icon)}/favicon/favicon-32.png`, appleHref = `/_assets/${sha(apple)}/favicon/apple-touch-icon.png`;
    assert.deepEqual(links, [{ rel: 'icon', type: 'image/png', sizes: '32x32', href: iconHref }, { rel: 'apple-touch-icon', href: appleHref }]);
    assert.ok(files[iconHref.slice(1)].equals(icon));
    assert.ok(files[appleHref.slice(1)].equals(apple));
    // The operator refresh writes the same tags: a refreshed page keeps the same icon links.
    const refreshed = applyFavicon(html, `<link rel="icon" type="image/png" sizes="32x32" href="${iconHref}"><link rel="apple-touch-icon" href="${appleHref}">`);
    assert.equal((refreshed.match(/rel="(?:icon|apple-touch-icon)"/g) ?? []).length, 2);
  });
}

test('a catalogue page without a profile favicon has no icon link, and a bad favicon file is refused', async () => {
  const f = fixture();
  assert.doesNotMatch((await new AstroCatalogue().build(f))['index.html'].toString(), /rel="(?:icon|apple-touch-icon)"/);
  f.assets.favicon = { icon: 'favicon/favicon-32.png' };
  f.assets.files['favicon/favicon-32.png'] = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
  await assert.rejects(new AstroCatalogue().build(f), error => error.code === 'invalid_input' && /assets\/favicon/.test(error.message));
  f.assets.favicon = { icon: 'favicon/icon.svg' };
  await assert.rejects(new AstroCatalogue().build(f), error => error.code === 'invalid_input');
});
