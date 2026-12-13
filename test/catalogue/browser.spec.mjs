import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { buildQuarantineGallery, quarantineMarkers } from './quarantine-fixture.mjs';

const output = fileURLToPath(new URL('../../builds/catalogue-gallery/', import.meta.url));
const widths = [375, 768, 1280];
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };

test('[AC-28] all gallery variants pass axe and overflow checks at 375/768/1280', { timeout: 900_000 }, async t => {
  const { cases } = await buildQuarantineGallery({ output });
  const quarantined = await quarantineMarkers({ cases, output });
  const kairo = cases.find(sample => sample.key === 'hero/device');
  const kairoHtml = await readFile(join(output, kairo.path), 'utf8');
  const kairoScope = kairoHtml.match(/class="copy" (data-astro-cid-[a-z0-9]+)/)?.[1];
  assert.ok(kairoScope, 'Approved device preview must retain its scoped markup');
  assert.equal(kairo.production, true);
  const server = createServer(async (request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const file = resolve(output, '.' + (path.endsWith('/') ? path + 'index.html' : path));
      if (!file.startsWith(resolve(output) + sep)) { response.writeHead(403).end(); return; }
      const bytes = await readFile(file);
      response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' }).end(bytes);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  const results = [];
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort('blockedbyclient'));
    const page = await context.newPage();
    const errors = [];
    const loadedCode = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(`Failed request: ${request.url()}`));
    page.on('response', response => { if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${response.url()}`); });
    page.on('response', response => {
      if (['document', 'stylesheet', 'script'].includes(response.request().resourceType())) loadedCode.push(response);
    });
    await mkdir(join(output, 'screenshots'), { recursive: true });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await t.test(`gallery index at ${width}`, async () => {
        await page.goto(origin, { waitUntil: 'networkidle' });
        assert.equal(await page.locator('h1').innerText(), 'Catalogue review gallery');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const axe = await new AxeBuilder({ page }).analyze();
        assert.deepEqual(axe.violations, []);
      });
      for (const sample of cases) await t.test(`${sample.key} ${sample.theme} ${sample.copy} ${sample.optional ? 'full' : 'required'} at ${width}`, async () => {
        errors.length = 0;
        loadedCode.length = 0;
        await page.goto(`${origin}/${sample.path}`, { waitUntil: 'load' });
        await page.evaluate(() => document.fonts.ready);
        if (sample.composed) {
          assert.ok(loadedCode.some(response => response.request().resourceType() === 'stylesheet'));
          for (const response of loadedCode) {
            const source = await response.text();
            for (const marker of quarantined) assert.ok(!source.includes(marker), `[AC-40] ${response.url()} contains quarantined marker ${marker}`);
            assert.ok(!source.includes('quarantine-probe'), `[AC-40] ${response.url()} contains test candidate CSS`);
          }
          const broken = await page.locator('img').evaluateAll(async images => {
            await Promise.all(images.map(image => { image.loading = 'eager'; return image.decode().catch(() => {}); }));
            return images.filter(image => !image.complete || !image.naturalWidth).map(image => image.src);
          });
          assert.deepEqual(broken, [], 'every composed-page image must load');
          assert.equal(await page.locator('form').count(), 1, 'one lead form at the end');
          assert.equal(await page.locator('video').count(), 0, 'device hero uses screen media');
          const hero = page.locator('main section').first();
          assert.equal(await hero.locator(`[${kairoScope}]`).count() > 0, true);
          assert.match(await hero.locator('img').getAttribute('src'), /images\/asset01\.jpg$/);
          const heading = await hero.locator('h1').boundingBox();
          const description = await hero.locator('p').boundingBox();
          const cta = await hero.locator('[data-cta="lead"]').boundingBox();
          const phone = await hero.locator('img').boundingBox();
          assert.ok(heading.y + heading.height <= description.y && description.y + description.height <= cta.y && cta.y + cta.height <= phone.y, 'title, description and CTA precede the phone');
          assert.ok(Math.abs(phone.x + phone.width / 2 - width / 2) <= 1, 'hero phone is centered');
          assert.ok(cta.y >= 0 && cta.y + cta.height <= 900, 'assembled hero CTA is visible');
          assert.equal(await page.locator('.device-pair .device').count(), 2);
          assert.equal(await page.locator('.product-preview').count(), 4);
          assert.equal(await page.locator('.photo-scene img').count(), 1);
          assert.equal(await page.locator('.privacy-scene .device img').count(), 1);
          assert.equal(await page.locator('.photo-story p').count(), 2);
          assert.equal(await page.locator('.cards .product-label').first().evaluate(el => getComputedStyle(el).fontSize), '11px');
          assert.equal(await page.locator('.preview-primary').first().evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(232, 238, 242)');
          const card = await page.locator('.cards .card').first().boundingBox();
          assert.ok(card.height < 280, 'product action cards remain compact');

          await page.locator('input[name="consent"]').check();
          assert.equal(await page.locator('input[name="consent"]').isChecked(), true);
          await page.locator('input[name="consent"]').uncheck();

        }
        const summary = page.locator('summary').first();
        if (await summary.count()) {
          await summary.focus();
          await page.keyboard.press('Space');
          assert.equal(await page.locator('details').first().getAttribute('open'), '');
          await page.evaluate(() => document.querySelectorAll('details').forEach(element => { element.open = true; }));
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'horizontal document overflow');
        const overflowing = await page.evaluate(() => [...document.querySelectorAll('main *')].filter(element => {
          const rect = element.getBoundingClientRect();
          return rect.width && (rect.right > innerWidth + 1 || rect.left < -1);
        }).map(element => element.tagName));
        assert.deepEqual(overflowing, [], 'element extends outside viewport');
        const axe = await new AxeBuilder({ page }).analyze();
        assert.deepEqual(axe.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })), []);
        assert.equal(await page.locator('script').count(), 0, 'static preview must not ship script');
        assert.equal(await page.evaluate(() => document.getAnimations().length), 0, 'reduced motion must be static');
        if (sample.key.startsWith('hero/') && sample.copy === 'normal' && sample.optional) {
          await page.evaluate(() => scrollTo(0, 0));
          const box = await page.locator('[data-cta="lead"]').first().boundingBox();
          assert.ok(box.y >= 0 && box.y + box.height <= 900, 'normal hero CTA must be visible before the device');
          await page.screenshot({ path: join(output, 'screenshots', `${sample.id}-${width}.png`), fullPage: true });
        } else if (sample.copy === 'normal' && sample.optional) await page.screenshot({ path: join(output, 'screenshots', `${sample.id}-${width}.png`), fullPage: true });
        assert.deepEqual(errors, []);
        results.push({ id: sample.id, width, axeViolations: 0, horizontalOverflow: false, reducedMotion: 'reduce' });
      });
    }
    // Card 40 adds only opacity/transform reveals; reduced motion remains static above.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    for (const sample of cases.filter(c => c.copy === 'normal' && c.optional)) {
      await page.goto(`${origin}/${sample.path}`);
      const properties = await page.evaluate(() => document.getAnimations().flatMap(animation => animation.effect.getKeyframes().flatMap(frame => Object.keys(frame).filter(key => !['offset', 'computedOffset', 'easing', 'composite'].includes(key)))));
      if (sample.composed) {
        assert.ok(properties.length > 0, 'composed page must actually reveal on scroll under normal motion');
        const actionOpacity = await page.locator('.preview-primary').first().evaluate(element => {
          let opacity = 1;
          for (let node = element; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
          return opacity;
        });
        assert.equal(actionOpacity, 1, 'product action color stays opaque during normal scroll reveals');
        assert.equal(await page.locator('main section').first().locator('img').isVisible(), true, 'device screen stays visible under normal motion');
        await page.evaluate(() => scrollTo(0, 1200));
        assert.equal(await page.locator('.site-header').evaluate(header => header.getBoundingClientRect().top), 0, 'header stays visible while scrolling');
      }
      assert.ok(properties.every(property => ['opacity', 'transform'].includes(property)), 'normal motion only animates opacity or transform');
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`${origin}/reverse/`);
    await page.evaluate(() => document.fonts.ready);
    const longWords = await page.locator('h1').evaluate(heading => {
      heading.textContent = 'Самостоятельность и прогнозирование';
      const text = heading.firstChild;
      let start = 0;
      const linesPerWord = heading.textContent.split(' ').map(word => {
        const range = document.createRange(); range.setStart(text, start); range.setEnd(text, start + word.length);
        start += word.length + 1; return range.getClientRects().length;
      });
      return { linesPerWord, overflow: heading.scrollWidth > heading.clientWidth, hyphens: getComputedStyle(heading).hyphens };
    });
    assert.deepEqual(longWords, { linesPerWord: [1, 1, 1], overflow: false, hyphens: 'none' }, 'long Russian words stay whole at 390px');
    await writeFile(join(output, 'browser-results.json'), JSON.stringify({ widths, previewChecks: results.length, results }, null, 2));
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
