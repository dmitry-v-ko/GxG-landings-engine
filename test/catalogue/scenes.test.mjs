import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { checkCss, checkVariant } from '../../src/adapters/catalogue/checks/variant.mjs';

test('[AC-40] only the exact core scene stylesheet receives the bounded CSS extension', async () => {
  const { checkStylesheet } = await import('../../src/adapters/catalogue/checks/stylesheet.mjs');
  const css = '.scene { position: relative; background-image: linear-gradient(transparent, var(--color-background)); text-wrap: balance; }';
  checkStylesheet(css, 'src/styles/scenes.css');
  for (const path of ['scenes.css', 'src/styles/scenes-copy.css', 'src/styles/../styles/scenes.css', './src/styles/scenes.css', 'src/sections/scenes.css', '/src/styles/scenes.css']) {
    assert.throws(() => checkStylesheet(css, path), /not allowed|contract|token/);
  }
  assert.throws(() => checkCss(css, 'hero/center'));
  await assert.rejects(checkVariant({ source: `<style>${css}</style>`, id: 'hero/center' }));
});

test('[AC-40] scene CSS rejects network, executable values and motion beyond opacity/transform', async () => {
  const { checkStylesheet } = await import('../../src/adapters/catalogue/checks/stylesheet.mjs');
  for (const css of [
    '@import "https://example.com/x.css";',
    '.x{background-image:url(https://example.com/x.png)}',
    '.x{background-image:url(/unvalidated.png)}',
    '.x{width:expression(alert(1))}',
    '.x{--image:url(https://example.com/x)}',
    '.x{transition:all 1s}', '.x{transition:color 1s}',
    '@keyframes reveal{from{height:0}to{height:100px}}',
    '@font-face{font-family:evil;src:url(https://example.com/font)}',
    '@media print{.x{display:none}}',
    '.x{animation:unknown 1s}',
  ]) assert.throws(() => checkStylesheet(css, 'src/styles/scenes.css'), undefined, css);
  checkStylesheet('@media (prefers-reduced-motion: no-preference){.x{animation:scene-reveal .8s ease both;animation-timeline:view();animation-range:entry 0% entry 100%;transition:transform .2s}}@keyframes scene-reveal{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:none}}', 'src/styles/scenes.css');
});

test('[AC-40] scene implementation and page use the checked shared stylesheet', async () => {
  const { checkStylesheet } = await import('../../src/adapters/catalogue/checks/stylesheet.mjs');
  const css = await readFile(new URL('../../catalogue/src/styles/scenes.css', import.meta.url), 'utf8');
  checkStylesheet(css, 'src/styles/scenes.css');
  for (const path of ['../../catalogue/src/pages/index.astro', '../../catalogue/gallery/preview.astro']) {
    assert.match(await readFile(new URL(path, import.meta.url), 'utf8'), /styles\/scenes.css/);
  }
});
