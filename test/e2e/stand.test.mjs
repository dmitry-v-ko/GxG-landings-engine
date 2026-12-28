import test from 'node:test';
import assert from 'node:assert/strict';
import { stand } from '../fixtures/e2e/stand.mjs';

async function waitFor(check, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Timed out waiting for the stand');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

test('local stand rehearsal of manual AC-22: an auto-approved agent publishes two variants with no human action', async t => {
  const s = await stand(t);
  const { status, body } = await s.call(s.input);
  assert.equal(status, 200, JSON.stringify(body));
  const result = body.result.structuredContent ?? JSON.parse(body.result.content[0].text);
  assert.ok(result.intent_id);
  assert.deepEqual(result.planned_urls, {
    a: `https://reverse.example.test/h/${s.input.hypothesis.key}/a/`,
    b: `https://reverse.example.test/h/${s.input.hypothesis.key}/b/`,
  });
  assert.equal(s.deployedFiles.size, 0, 'propose must not deploy');

  const final = await waitFor(async () => {
    const effect = await (await s.request(`https://approval.example.test/effects/status?intent_id=${result.intent_id}`)).json();
    return ['succeeded', 'failed', 'outcome_unknown'].includes(effect.status) && effect;
  });
  assert.deepEqual(s.failures, []);
  assert.equal(final.status, 'succeeded');
  assert.ok(s.sandbox.launches >= 1, 'the build ran through the build runner');

  for (const [key, url] of Object.entries(result.planned_urls)) {
    const response = await s.request(url);
    assert.equal(response.status, 200, url);
    const html = await response.text();
    assert.match(html, /analytics-consent/);
    assert.ok(html.includes(s.input.hypothesis.key));
    if (key === 'b') assert.ok(html.includes('Планируйте расходы с ReVerse'));
    for (const secret of [s.env.VERCEL_TOKEN, s.env.HUB_AGENT_TOKEN, s.env.HUB_GATEWAY_TOKEN]) assert.ok(!html.includes(secret));
  }
});

test('local stand rehearsal of manual AC-23: a visitor who accepts consent sends landing_view with hypothesis and variant', async t => {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { return t.skip('playwright is not installed'); }
  const s = await stand(t);
  const { body } = await s.call(s.input);
  const result = body.result.structuredContent ?? JSON.parse(body.result.content[0].text);
  await waitFor(async () => (await (await s.request(`https://approval.example.test/effects/status?intent_id=${result.intent_id}`)).json()).status === 'succeeded');

  let browser;
  try { browser = await chromium.launch(); } catch { return t.skip('no Chromium binary for this playwright version'); }
  t.after(() => browser.close());
  // The consent bar and PostHog's bot filter ignore automated browsers; present an ordinary one.
  const context = await browser.newContext({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36' });
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
    Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => undefined });
  });
  const page = await context.newPage();
  const external = [];
  await page.route('**/*', async route => {
    const url = route.request().url();
    let mapped;
    try { mapped = s.mapUrl(url); } catch { external.push(url); return route.abort(); }
    const request = route.request();
    const response = await fetch(mapped, { method: request.method(), headers: request.headers(), body: request.postDataBuffer() ?? undefined });
    return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
  });
  const phStorage = () => page.evaluate(() => [localStorage, sessionStorage].flatMap(s => Object.keys(s)).filter(k => /^(?:__)?ph_/.test(k)));
  const events = () => s.captures.flatMap(c => Array.isArray(c) ? c : c.batch ?? [c]);
  await page.goto(`${result.planned_urls.b}?utm_source=qa&utm_content=person@example.com&email=person@example.com#person@example.com`);
  await page.waitForTimeout(500);
  assert.equal(s.captures.length, 0, 'nothing is sent before consent');
  assert.deepEqual(s.posthogRequests, [], 'the SDK is not even loaded before consent');
  assert.deepEqual(await phStorage(), [], 'no PostHog storage before consent');
  // Statistics only: the visit is measured, nothing goes to Meta.
  await page.click('#cc-main .cm button:has-text("Manage preferences")');
  await page.locator('#cc-main .pm input.section__toggle[value="analytics"]').evaluate(e => e.click());
  await page.click('#cc-main .pm button:has-text("Save preferences")');
  const view = await waitFor(() => events().find(e => e.event === 'landing_view'), 15000);
  assert.ok(s.posthogRequests.includes('/posthog-assets/static/array.js'), 'the official SDK is loaded from the EU assets host');
  assert.equal(view.properties.hypothesis_key, s.input.hypothesis.key);
  assert.equal(view.properties.variant, 'b');
  assert.equal(view.properties.intent_id, result.intent_id);
  assert.equal(view.properties.$current_url, result.planned_urls.b);
  assert.equal(view.properties.$lib, 'web');
  assert.equal(view.properties.$process_person_profile, false);
  assert.equal(view.properties.$geoip_disable, true);
  await page.click('[data-cta]');
  await waitFor(() => events().find(e => e.event === 'cta_click'), 15000);
  await page.waitForTimeout(500);
  assert.deepEqual(events().map(e => e.event).sort(), ['cta_click', 'landing_view'], 'only the landing events, no automatic ones');
  assert.ok(!JSON.stringify(s.captures).includes('person@'), 'no email from the URL reaches PostHog');
  assert.ok((await phStorage()).length > 0);
  // Withdrawal through "Cookie settings": nothing more is sent and the SDK's storage is gone.
  await page.click('[data-analytics-settings]');
  await page.locator('#cc-main .pm').waitFor({ state: 'visible' });
  await page.click('#cc-main .pm button:has-text("Reject all")');
  await page.waitForTimeout(300);
  const sent = events().length;
  await page.click('[data-cta]');
  await page.waitForTimeout(1000);
  assert.equal(events().length, sent, 'nothing is sent after withdrawal');
  assert.deepEqual(await phStorage(), [], 'no PostHog storage after withdrawal');
  assert.deepEqual(external, []);
});

test('with profileSource directory the agent proposes from the mounted profile and Hub storage is never called', async t => {
  const s = await stand(t, { profileSource: 'directory' });
  const { status, body } = await s.call(s.input);
  assert.equal(status, 200, JSON.stringify(body));
  const result = body.result.structuredContent ?? JSON.parse(body.result.content[0].text);
  assert.ok(result.intent_id, JSON.stringify(result));
  assert.deepEqual(s.storage.calls, []);
});

test('with profileSource directory the engine refuses to start when a configured client has no directory', async t => {
  await assert.rejects(stand(t, { profileSource: 'directory', profileDirectories: [] }), /profile directory/);
});

test('with profileSource directory the engine refuses to start when an existing root lacks a client or its latest.json', async t => {
  const { mkdtemp, mkdir, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = await mkdtemp(join(tmpdir(), 'landing-profiles-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const start = () => stand(t, { profileSource: 'directory', profileDirectories: [{ tenant: 't-pilot', root }] });
  await assert.rejects(start(), /valid latest\.json/);
  await mkdir(join(root, 'reverse'));
  await writeFile(join(root, 'reverse/latest.json'), '{"version":0}');
  await assert.rejects(start(), /valid latest\.json/);
});
