import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stand } from '../fixtures/e2e/stand.mjs';

const example = JSON.parse(await readFile(new URL('../../catalogue/examples/reverse.json', import.meta.url)));

async function waitFor(check, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Timed out waiting for the stand');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

test('the full ReVerse catalogue landing is published end to end by an agent', async t => {
  const s = await stand(t);
  const input = structuredClone(s.input);
  input.hypothesis = { key: 'reverse-full', statement: 'A finance assistant gives people back time' };
  // Identity mode: the page gets a short public address, loaded below by a real browser with all its assets.
  delete input.utm_campaign;
  input.operation = 'new';
  input.idempotency_key = 'hyp:reverse-full:v1';
  input.analytics.ab = false;
  input.variants = [{ key: 'a', locale: example.locale, seo: example.seo, sections: example.sections }];

  const { status, body } = await s.call(input);
  assert.equal(status, 200, JSON.stringify(body));
  const result = body.result.structuredContent ?? JSON.parse(body.result.content[0].text);
  assert.ok(result.intent_id, JSON.stringify(body));
  const final = await waitFor(async () => {
    const effect = await (await s.request(`https://approval.example.test/effects/status?intent_id=${result.intent_id}`)).json();
    return ['succeeded', 'failed', 'outcome_unknown'].includes(effect.status) && effect;
  });
  assert.deepEqual(s.failures, []);
  assert.equal(final.status, 'succeeded', JSON.stringify(final));

  const url = result.planned_urls.a;
  assert.match(new URL(url).pathname, /^\/[a-z0-9]{6}\/$/);
  const response = await s.request(url);
  assert.equal(response.status, 200, url);
  const html = await response.text();
  for (const section of example.sections) {
    if (section.content.title) assert.ok(html.includes(section.content.title.replace(/«|»/g, '')), `${section.type}: ${section.content.title}`);
  }
  assert.ok(html.includes(example.seo.title), 'page title');
  assert.match(html, /<form[^>]*>/, 'lead form');
  assert.match(html, /analytics-consent/);
  for (const href of ['mailto:hello@revrs.ai', 'https://revrs.ai/legal', 'https://revrs.ai/terms', 'https://revrs.ai/cookies']) assert.ok(html.includes(`href="${href}"`), `footer link ${href} from the client profile`);
  assert.ok(html.includes('Regulatory disclosure'), 'footer disclosure from the client profile');
  for (const secret of [s.env.VERCEL_TOKEN, s.env.HUB_AGENT_TOKEN, s.env.HUB_GATEWAY_TOKEN]) assert.ok(!html.includes(secret));

  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { return t.skip('playwright is not installed'); }
  let browser;
  try { browser = await chromium.launch(); } catch { return t.skip('no Chromium binary for this playwright version'); }
  t.after(() => browser.close());
  for (const width of [390, 1440]) {
    // The consent bar hides itself from automated browsers; present an ordinary one.
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }));
    const page = await context.newPage();
    const external = [], broken = [];
    await page.route('**/*', async route => {
      let mapped;
      try { mapped = s.mapUrl(route.request().url()); } catch { external.push(route.request().url()); return route.abort(); }
      const request = route.request();
      const upstream = await fetch(mapped, { method: request.method(), headers: request.headers(), body: request.postDataBuffer() ?? undefined });
      if (upstream.status >= 400) broken.push(`${upstream.status} ${request.url()}`);
      return route.fulfill({ status: upstream.status, headers: Object.fromEntries(upstream.headers), body: Buffer.from(await upstream.arrayBuffer()) });
    });
    await page.goto(url, { waitUntil: 'load' });
    for (let y = 0; y < await page.evaluate(() => document.body.scrollHeight); y += 600) await page.evaluate(top => window.scrollTo(0, top), y);
    await page.waitForFunction(() => [...document.images].every(img => img.complete), null, { timeout: 15000 });
    const images = await page.$$eval('img', list => list.map(img => ({ src: img.currentSrc, ok: img.complete && img.naturalWidth > 0 })));
    assert.ok(images.length >= 4, `images at ${width}`);
    assert.deepEqual(images.filter(img => !img.ok), [], `broken images at ${width}`);
    assert.deepEqual(external, [], `external requests at ${width}`);
    assert.deepEqual(broken, [], `failed requests at ${width}`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 0, `horizontal overflow ${overflow}px at ${width}`);
    const consent = await page.$eval('#cc-main .cm', bar => ({ position: getComputedStyle(bar).position, bottom: innerHeight - bar.getBoundingClientRect().bottom < 40 }));
    assert.deepEqual(consent, { position: 'fixed', bottom: true }, 'the consent prompt is the bottom bar');
    assert.equal(await page.$eval('.analytics-consent', box => box.hidden), true, 'one prompt only');
    if (process.env.REVERSE_SCREENSHOT_DIR) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: `${process.env.REVERSE_SCREENSHOT_DIR}/reverse-${width}-top.png` });
      await page.screenshot({ path: `${process.env.REVERSE_SCREENSHOT_DIR}/reverse-${width}.png`, fullPage: true });
    }
    await context.close();
  }
});
