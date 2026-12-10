import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const astroRequire = createRequire(import.meta.resolve('astro'));
const svgoPath = astroRequire.resolve('svgo');
const svgoRequire = createRequire(svgoPath);
const { parse, stringify } = await import(svgoRequire.resolve('css-what'));

test('Astro SVG parser rejects unescaped CSS structural delimiters', () => {
  assert.throws(() => parse('a@media'));
  const escaped = String.raw`a\@media`;
  assert.equal(stringify(parse(escaped)), escaped);
});

test('Astro SVG optimizer remains compatible with the patched selector parser', async () => {
  const { optimize } = await import('svgo');
  const result = optimize('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><style>.mark { fill: red }</style><rect class="mark" width="20" height="20"/></svg>');
  assert.match(result.data, /(?:fill="|fill:)(?:red|#f00)/);
  assert.doesNotMatch(result.data, /<style|class=/);
});
