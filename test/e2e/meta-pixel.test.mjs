import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../../src/build.mjs';
import { trackingAttributes } from '../../src/adapters/posthog/tracking.mjs';
import { stand } from '../fixtures/e2e/stand.mjs';
import { checkMetaPixel } from './meta-pixel.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const PIXEL = '2358199994938969';
const pick = (result, keys) => Object.fromEntries(keys.map(k => [k, result[k]]));
const KEYS = ['promptShown', 'beforeConsent', 'afterRefusal', 'promptAfterRefusal', 'statisticsOnly', 'firstView', 'afterSecondYes', 'secondView', 'afterWithdrawal', 'afterWithdrawalReload', 'otherEvents', 'noscript'];
const expected = { promptShown: true, beforeConsent: 0, afterRefusal: 0, promptAfterRefusal: false, statisticsOnly: 0, firstView: 1, afterSecondYes: 1, secondView: 2, afterWithdrawal: 0, afterWithdrawalReload: 2, otherEvents: [], noscript: 0 };

async function browser(t) {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { return t.skip('playwright is not installed'); }
  try {
    const value = await chromium.launch();
    t.after(() => value.close());
    return value;
  } catch { return t.skip('no Chromium binary for this playwright version'); }
}

const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2', '.mp4': 'video/mp4' };
function serve(directory, origin) {
  return async request => {
    const url = new URL(request.url());
    if (url.origin !== origin) return null;
    const path = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
    try { return { status: 200, contentType: types[extname(path)] ?? 'application/octet-stream', body: await readFile(join(directory, path)) }; }
    catch { return { status: 404, body: '' }; }
  };
}

// Builds the studio versions of one client with the given client analytics settings, in a copy of the profiles.
async function buildWith(t, client, analytics) {
  const out = await mkdtemp(join(tmpdir(), 'meta-pixel-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  await cp(join(root, 'clients'), join(out, 'clients'), { recursive: true });
  const file = join(out, 'clients', client, 'profile.json');
  const profile = JSON.parse(await readFile(file, 'utf8'));
  if (analytics) profile.analytics = analytics; else delete profile.analytics;
  await writeFile(file, JSON.stringify(profile));
  return build({ root, target: 'staging', outputRoot: join(out, 'builds'), env: { CLIENT_PROFILES_DIR: join(out, 'clients'), LOCAL_LEAD_CLIENT: client } });
}

test('studio versions with the page prompt: Meta Pixel only after advertising consent, one PageView per view', async t => {
  const reverse = await buildWith(t, 'reverse', { metaPixelId: PIXEL });
  const html = await readFile(join(reverse.directory, 'public/v/budget/index.html'), 'utf8');
  assert.match(html, new RegExp(`<body data-meta-pixel="${PIXEL}" `));
  assert.doesNotMatch(html, /fbevents|connect\.facebook|facebook\.com\/tr|<noscript/);
  const b = await browser(t);
  if (!b) return;
  const origin = 'https://lp.example.test';
  const result = await checkMetaPixel(b, `${origin}/v/budget/`, { route: serve(join(reverse.directory, 'public'), origin), pixelId: PIXEL, settle: 300 });
  assert.deepEqual(pick(result, KEYS), expected);
});

test('studio versions with the CookieConsent bar: one banner, Meta Pixel only after marketing consent', async t => {
  const reverse = await buildWith(t, 'reverse', { metaPixelId: PIXEL, consentBanner: 'cookieconsent' });
  const html = await readFile(join(reverse.directory, 'public/v/budget/index.html'), 'utf8');
  assert.match(html, new RegExp(`<body data-meta-pixel="${PIXEL}" data-consent-banner="cookieconsent" `));
  const b = await browser(t);
  if (!b) return;
  const origin = 'https://lp.example.test';
  const result = await checkMetaPixel(b, `${origin}/v/budget/`, { route: serve(join(reverse.directory, 'public'), origin), pixelId: PIXEL, settle: 300, consent: 'banner' });
  assert.deepEqual(pick(result, KEYS), expected);
  assert.equal(result.ownPromptShown, false, 'the page prompt stays hidden next to the bar');
});

test('other clients get no Meta Pixel, Tag Manager or banner from the reverse settings', async t => {
  const other = await buildWith(t, 'gxg-test');
  for (const { code } of other.manifest.versions)
    assert.doesNotMatch(await readFile(join(other.directory, `public/v/${code}/index.html`), 'utf8'), /data-meta-pixel|data-gtm|data-consent-banner/);
  await assert.rejects(buildWith(t, 'gxg-test', { metaPixelId: '<script>' }), /Meta Pixel ID/);
  await assert.rejects(buildWith(t, 'gxg-test', { customCode: 'x' }), /unknown setting/);
});

test('engine pages take the ids only from the pinned profile and validate them', () => {
  const base = { host: 'https://eu.i.posthog.com', projectKey: 'phc_publicTest', client_id: 'reverse', hypothesis_key: 'ex', build_id: 'b', intent_id: 'i', ab: false, theme: 'reverse' };
  const page = { key: 'a', sections: [] };
  const attributes = trackingAttributes({ ...base, meta_pixel_id: PIXEL, consent_banner: 'cookieconsent' }, page);
  assert.equal(attributes['data-meta-pixel'], PIXEL);
  assert.equal(attributes['data-consent-banner'], 'cookieconsent');
  assert.equal(trackingAttributes(base, page)['data-meta-pixel'], undefined);
  assert.throws(() => trackingAttributes({ ...base, meta_pixel_id: '1"><script>' }, page), /Meta Pixel ID/);
});

test('a new engine page carries the pixel and the consent bar from the client profile and follows the same rules', async t => {
  const s = await stand(t);
  const { status, body } = await s.call(s.input);
  assert.equal(status, 200, JSON.stringify(body));
  const result = body.result.structuredContent ?? JSON.parse(body.result.content[0].text);
  for (let i = 0; ; i++) {
    const effect = await (await s.request(`https://approval.example.test/effects/status?intent_id=${result.intent_id}`)).json();
    if (effect.status === 'succeeded') break;
    assert.ok(i < 600 && !['failed', 'outcome_unknown'].includes(effect.status), JSON.stringify(effect));
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const url = Object.values(result.planned_urls)[0];
  const html = await (await s.request(url)).text();
  assert.match(html, new RegExp(`data-meta-pixel="${PIXEL}"`));
  assert.match(html, /data-consent-banner="cookieconsent"/);
  assert.doesNotMatch(html, /fbevents|<noscript/);
  const b = await browser(t);
  if (!b) return;
  const route = async request => {
    let mapped;
    try { mapped = s.mapUrl(request.url()); } catch { return null; }
    const upstream = await fetch(mapped, { method: request.method(), headers: request.headers(), body: request.postDataBuffer() ?? undefined });
    return { status: upstream.status, headers: Object.fromEntries(upstream.headers), body: Buffer.from(await upstream.arrayBuffer()) };
  };
  const checked = await checkMetaPixel(b, url, { route, pixelId: PIXEL, settle: 300, consent: 'banner' });
  assert.deepEqual(pick(checked, KEYS), expected);
  assert.equal(checked.ownPromptShown, false);
  const actions = new Map(checked.bannerActions.map(([text, ...rest]) => [text, rest]));
  assert.deepEqual([...actions.keys()], ['Accept All', 'Reject', 'Preferences']);
  const [accept, reject, prefs] = ['Accept All', 'Reject', 'Preferences'].map(k => actions.get(k));
  assert.notEqual(accept[0], reject[0], 'accept is filled and reject remains a visible button');
  assert.ok(accept[1] > reject[1] * 1.8 && accept[2] >= reject[2], `Accept All spans the row above the others: ${accept} ${reject}`);
  assert.ok(Math.abs(reject[1] - prefs[1]) <= 2 && reject[2] >= 40 && prefs[2] >= 40, `Reject and Preferences are equal real buttons: ${reject} ${prefs}`);
});
