import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadCatalogue, thumbnail } from '../../catalogue/map/thumbnail.mjs';

const run = promisify(execFile);
const repo = fileURLToPath(new URL('../../', import.meta.url));
const cli = join(repo, 'catalogue/map/build.mjs');
const reverse = join(repo, 'catalogue/examples/reverse.json');
const count = (svg, shape) => (svg.match(new RegExp(`data-shape="${shape}"`, 'g')) ?? []).length;
const lines = (svg, field) => (svg.match(new RegExp(`data-shape="title-line" data-field="${field}"`, 'g')) ?? []).length;

async function tmp() { return mkdtemp(join(tmpdir(), 'landing-map-')); }
async function buildMap(page, name = 'page.json') {
  const dir = await tmp();
  const input = join(dir, name);
  await writeFile(input, typeof page === 'string' ? page : JSON.stringify(page));
  const out = join(dir, 'map.html');
  const result = await run(process.execPath, [cli, input, '--out', out]).catch(error => error);
  const html = await readFile(out, 'utf8').catch(() => null);
  return { dir, out, html, result };
}

test('[AC-1] every catalogue variant produces a thumbnail without page content', async () => {
  const catalogue = await loadCatalogue();
  const variants = Object.values(catalogue).flatMap(type => Object.values(type.variants).map(manifest => ({ type, manifest })));
  assert.ok(variants.length >= 14, `expected the full catalogue, found ${variants.length}`);
  for (const { type, manifest } of variants) {
    let svg;
    try { svg = thumbnail({ schema: type.schema, manifest }); } catch (error) { assert.fail(`${type.id}/${manifest.id} threw: ${error.message}`); }
    assert.ok(typeof svg === 'string' && /<svg[\s\S]*data-shape=/.test(svg), `${type.id}/${manifest.id} returned an empty thumbnail`);
  }
});

test('[AC-2] a new variant with only a manifest gets a thumbnail', async () => {
  const dir = await tmp();
  try {
    await cp(join(repo, 'catalogue/src/sections'), join(dir, 'sections'), { recursive: true });
    const variant = join(dir, 'sections/hero/variants/brand-new');
    await mkdir(variant, { recursive: true });
    await writeFile(join(variant, 'manifest.json'), JSON.stringify({ id: 'brand-new', type: 'hero', media_kinds: ['portrait'], shown_fields: ['title', 'buttons', 'media'], options: { type: 'object', properties: {} } }));
    const catalogue = await loadCatalogue(join(dir, 'sections'));
    const svg = thumbnail({ schema: catalogue.hero.schema, manifest: catalogue.hero.variants['brand-new'] });
    assert.ok(count(svg, 'title-line') > 0 && count(svg, 'button') > 0 && count(svg, 'media') === 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('[AC-3] card counts come from page content', async () => {
  const { features } = await loadCatalogue();
  const item = { title: 'Карточка', description: 'Описание' };
  const draw = n => thumbnail({ schema: features.schema, manifest: features.variants.cards, content: { title: 'Плюсы', items: Array(n).fill(item) } });
  assert.equal(count(draw(3), 'card'), 3);
  assert.equal(count(draw(5), 'card'), 5);
});

test('[AC-4] buttons and media areas follow content', async () => {
  const { hero } = await loadCatalogue();
  const device = thumbnail({ schema: hero.schema, manifest: hero.variants.device, content: { title: 'T', buttons: [{ label: 'A', action: 'lead' }], media: { image: 'hero-phone' } } });
  const center = thumbnail({ schema: hero.schema, manifest: hero.variants.center, content: { title: 'T', buttons: [{ label: 'A', action: 'lead' }, { label: 'B', action: 'lead' }] } });
  assert.equal(count(device, 'button'), 1);
  assert.equal(count(device, 'media'), 1);
  assert.equal(count(center, 'button'), 2);
  assert.equal(count(center, 'media'), 0);
});

test('[AC-5] empty list fields draw minItems and never exceed maxItems', async () => {
  const catalogue = await loadCatalogue();
  const { control, how, hero } = catalogue;
  const storyOnly = thumbnail({ schema: control.schema, manifest: { ...control.variants.assurance, shown_fields: ['story'] } });
  assert.equal(count(storyOnly, 'item'), control.schema.properties.story.minItems);
  const steps = thumbnail({ schema: how.schema, manifest: how.variants.steps, content: { title: 'T', description: 'D' } });
  assert.equal(count(steps, 'item'), how.schema.properties.items.minItems);
  const buttons = thumbnail({ schema: hero.schema, manifest: hero.variants.center });
  assert.ok(count(buttons, 'button') <= hero.schema.properties.buttons.maxItems);
  for (const type of Object.values(catalogue)) for (const manifest of Object.values(type.variants)) {
    const svg = thumbnail({ schema: type.schema, manifest });
    for (const field of manifest.shown_fields) {
      const max = type.schema.properties[field]?.maxItems;
      if (max === undefined) continue;
      const drawn = (svg.match(new RegExp(`data-item-of="${field}"`, 'g')) ?? []).length;
      assert.ok(drawn <= max, `${type.id}/${manifest.id} ${field}: ${drawn} > ${max}`);
    }
  }
});

test('[AC-6] a longer title draws more title lines', async () => {
  const { hero } = await loadCatalogue();
  const draw = title => thumbnail({ schema: hero.schema, manifest: hero.variants.center, content: { title } });
  assert.ok(lines(draw('х'.repeat(180)), 'title') > lines(draw('х'.repeat(20)), 'title'));
});

test('[AC-7] [AC-8] reverse map is self-contained and lists 8 blocks in order', async () => {
  const { dir, html, result } = await buildMap(JSON.parse(await readFile(reverse, 'utf8')), 'reverse.json');
  try {
    assert.equal(result.code ?? 0, 0, String(result.stderr));
    assert.doesNotMatch(html, /<img[^>]*\ssrc=/i);
    assert.doesNotMatch(html, /url\(/i);
    assert.doesNotMatch(html, /<link/i);
    assert.doesNotMatch(html, /@import/i);
    assert.doesNotMatch(html, /<script[^>]*\ssrc/i);
    const blocks = [...html.matchAll(/<button class="block" data-index="(\d+)"[^>]*data-type="([^"]+)" data-variant="([^"]+)"[\s\S]*?<\/button>/g)];
    assert.deepEqual(blocks.map(b => b[1]), ['1', '2', '3', '4', '5', '6', '7', '8']);
    assert.deepEqual([blocks[0][2], blocks[0][3]], ['hero', 'device']);
    assert.deepEqual([blocks[7][2], blocks[7][3]], ['lead', 'form']);
    for (const block of blocks) assert.match(block[0], /<svg[\s\S]*data-shape=/);
    assert.match(html, /<h1[^>]*>re:verse — больше времени на жизнь<\/h1>/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('[AC-9] the heading falls back to the file name', async () => {
  const { dir, html } = await buildMap({ sections: [{ type: 'hero', variant: 'center', content: { title: 'T' } }] }, 'promo.json');
  try { assert.match(html, /<h1[^>]*>promo<\/h1>/); } finally { await rm(dir, { recursive: true, force: true }); }
});

test('[AC-11] unknown type or variant gets a named placeholder', async () => {
  const page = { sections: [
    { type: 'hero', variant: 'center', content: { title: 'T' } },
    { type: 'pricing', variant: 'table', content: { title: 'P' } },
    { type: 'hero', variant: 'nope', content: { title: 'N' } },
    { type: 'faq', variant: 'dividers', content: { title: 'F', items: [{ question: 'Q', answer: 'A' }] } },
  ] };
  const { dir, html, result } = await buildMap(page);
  try {
    assert.equal(result.code ?? 0, 0);
    const blocks = [...html.matchAll(/<button class="block" data-index="(\d+)"[\s\S]*?<\/button>/g)].map(b => b[0]);
    assert.equal(blocks.length, 4);
    assert.match(blocks[1], /data-shape="placeholder"[\s\S]*неизвестный блок: pricing\/table/);
    assert.match(blocks[2], /data-shape="placeholder"[\s\S]*неизвестный блок: hero\/nope/);
    for (const i of [0, 3]) assert.doesNotMatch(blocks[i], /placeholder/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('[AC-12] page content is escaped', async () => {
  const page = { sections: [{ type: 'hero', variant: 'center', content: { title: '<script>alert(1)</script>', buttons: [{ label: '" onmouseover="x', action: 'lead' }] } }] };
  const { dir, html } = await buildMap(page);
  try {
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(!html.includes('" onmouseover="x'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('[AC-13] invalid input exits non-zero naming the file and writes nothing', async () => {
  for (const [name, body] of [['broken.json', '{ not json'], ['nosections.json', JSON.stringify({ seo: { title: 'x' } })]]) {
    const { dir, out, result } = await buildMap(body, name);
    try {
      assert.notEqual(result.code ?? 0, 0, `${name} must fail`);
      assert.match(String(result.stderr), new RegExp(name.replace('.', '\\.')));
      await assert.rejects(access(out));
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
});

test('[AC-14] default output goes to the git-ignored builds/landing-map', async () => {
  const out = join(repo, 'builds/landing-map/reverse.html');
  await rm(out, { force: true });
  await run(process.execPath, [cli, 'catalogue/examples/reverse.json'], { cwd: repo });
  await access(out);
  const { stdout } = await run('git', ['check-ignore', 'builds/landing-map/reverse.html'], { cwd: repo });
  assert.equal(stdout.trim(), 'builds/landing-map/reverse.html');
});

test('[AC-10] [AC-15] [AC-16] [AC-17] [AC-18] map and overlay in a 360 px browser', { timeout: 120_000 }, async t => {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { return t.skip('playwright is not installed'); }
  const { dir, out } = await buildMap(JSON.parse(await readFile(reverse, 'utf8')), 'reverse.json');
  let browser;
  try {
    try { browser = await chromium.launch(); } catch { return t.skip('no Chromium binary for this playwright version; run npx playwright install chromium'); }
    const context = await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true });
    const requests = [];
    context.on('request', request => { if (!request.url().startsWith('file:')) requests.push(request.url()); });
    const page = await context.newPage();
    await page.goto('file://' + out);
    const dialog = page.locator('dialog');

    await t.test('[AC-10] visible map text holds no section content', async () => {
      const text = await page.locator('main').innerText();
      assert.ok(!text.includes('Вступить в бета-тест'));
      assert.ok(!text.includes('re:verse помогает с планами'));
      assert.ok(!text.includes('Ваши деньги. Ваша жизнь.'));
      assert.equal(text.split('re:verse — больше времени на жизнь').length - 1, 1);
    });

    await t.test('[AC-15] no horizontal overflow at 360 px', async () => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 360);
      const widths = await page.locator('.block').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().right));
      assert.equal(widths.length, 8);
      for (const right of widths) assert.ok(right <= 360, `block right edge ${right}`);
    });

    await t.test('[AC-16] block 1 opens a bottom sheet with its details', async () => {
      await page.locator('.block[data-index="1"]').tap();
      await assert.doesNotReject(dialog.waitFor({ state: 'visible' }));
      const box = await dialog.boundingBox();
      assert.ok(Math.abs(box.y + box.height - 740) <= 1, `sheet bottom at ${box.y + box.height}`);
      const text = await dialog.innerText();
      for (const expected of ['hero', 'device', 'Ваши деньги. Ваша жизнь.', 're:verse помогает с планами расходов', 'Вступить в бета-тест', 'hero-phone', 'нет', '≤ 200', '≤ 2000', '≤ 2']) assert.ok(text.includes(expected), `missing ${expected}`);
      assert.match(text, /title[\s\S]*≤ 200/);
      assert.match(text, /buttons[\s\S]*≤ 2 /);
    });

    await t.test('[AC-17] close button, Escape and outside tap close; inside tap does not', async () => {
      await page.locator('.sheet-body').tap();
      assert.ok(await dialog.isVisible(), 'inside tap must keep the sheet open');
      await page.locator('[data-close]').tap();
      await dialog.waitFor({ state: 'hidden' });
      await page.locator('.block[data-index="1"]').tap();
      await dialog.waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await page.locator('.block[data-index="1"]').tap();
      await dialog.waitFor({ state: 'visible' });
      const box = await dialog.boundingBox();
      await page.touchscreen.tap(180, Math.max(5, box.y - 20));
      await dialog.waitFor({ state: 'hidden' });
    });

    await t.test('[AC-18] features/cards overlay lists the item count and limits', async () => {
      await page.locator('.block[data-index="5"]').tap();
      await dialog.waitFor({ state: 'visible' });
      const text = await dialog.innerText();
      assert.ok(text.includes('features') && text.includes('cards'));
      assert.match(text, /items[\s\S]*элементов: 4/);
      assert.match(text, /items[\s\S]*от 1 до 6/);
      await page.keyboard.press('Escape');
    });
    assert.deepEqual(requests, []);
  } finally {
    await browser?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
