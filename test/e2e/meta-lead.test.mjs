import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../../src/build.mjs';
import { simulatedFbevents } from './meta-pixel.mjs';

// Meta Lead follows a confirmed server write only. Meta is simulated: no request leaves the browser.
const root = fileURLToPath(new URL('../..', import.meta.url));
const PIXEL = '2358199994938969';
const META = /^https:\/\/(?:[a-z0-9-]+\.)*(?:facebook\.net|facebook\.com)\//;
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2' };

async function browser(t) {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { return t.skip('playwright is not installed'); }
  try { const b = await chromium.launch(); t.after(() => b.close()); return b; } catch { return t.skip('no Chromium binary for this playwright version'); }
}

async function page(t) {
  const out = await mkdtemp(join(tmpdir(), 'meta-lead-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  await cp(join(root, 'clients'), join(out, 'clients'), { recursive: true });
  const file = join(out, 'clients/reverse/profile.json');
  const profile = JSON.parse(await readFile(file, 'utf8'));
  profile.analytics = { metaPixelId: PIXEL, consentBanner: 'cookieconsent' };
  await writeFile(file, JSON.stringify(profile));
  const built = await build({ root, target: 'staging', outputRoot: join(out, 'builds'), env: { CLIENT_PROFILES_DIR: join(out, 'clients'), LOCAL_LEAD_CLIENT: 'reverse' } });
  return join(built.directory, 'public');
}

// One visit: answer the bar, submit the form `submits` times; the API answers with `api`.
async function visit(b, directory, { api, marketing = true, demo = false, submits = 1, query = '', then = '' }) {
  const origin = 'https://lp.example.test';
  const context = await b.newContext();
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }));
  const page = await context.newPage();
  const meta = [], posted = [];
  await page.route('**/*', async r => {
    const url = new URL(r.request().url());
    if (META.test(url.href)) {
      meta.push(url.href);
      return url.pathname.endsWith('/fbevents.js') ? r.fulfill({ contentType: 'application/javascript', body: simulatedFbevents }) : r.fulfill({ status: 204, body: '' });
    }
    if (url.origin !== origin) return r.abort();
    if (url.pathname.startsWith('/api/')) {
      posted.push(JSON.parse(r.request().postData()));
      return r.fulfill({ status: api.status ?? 200, contentType: 'application/json', body: JSON.stringify(api.body) });
    }
    const path = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
    try {
      let body = await readFile(join(directory, path));
      if (path.endsWith('.html')) body = body.toString().replace(/data-demo="(true|false)"/, `data-demo="${demo}"`);
      return r.fulfill({ status: 200, contentType: types[extname(path)] ?? 'application/octet-stream', body });
    } catch { return r.fulfill({ status: 404, body: '' }); }
  });
  await page.goto(`${origin}/v/budget/${query}`);
  await page.locator(`#cc-main .cm button:has-text("${marketing ? 'Accept all' : 'Reject all'}")`).click();
  if (then) await page.goto(`${origin}/v/budget/${then}`);
  const opener = page.locator('[data-open="closing-form"]');
  if (await opener.count()) await opener.click();
  const form = page.locator('form.signup:visible, form[data-lead-form]:visible').last();
  await form.locator('input[type=email]').fill('lead-test@example.com');
  await form.locator('input[name=consent]').check();
  for (let i = 0; i < submits; i++) {
    // After a success the fields are hidden; a repeat is a scripted second submit of the same form.
    if (i === 0) await form.locator('button[type=submit]').click();
    else await form.evaluate(f => f.requestSubmit());
    await page.waitForTimeout(300);
  }
  await context.close();
  const events = meta.filter(u => u.includes('/tr/')).map(u => new URL(u).searchParams.get('ev'));
  return { leads: events.filter(e => e === 'Lead').length, events, posted, metaUrls: meta };
}

test('Meta Lead only after a confirmed write, once, with marketing consent, never with the email', async t => {
  const directory = await page(t);
  const b = await browser(t);
  if (!b) return;
  const saved = { body: { ok: true, saved: 'loops' } };
  const ok = await visit(b, directory, { api: saved, submits: 2 });
  assert.equal(ok.leads, 1, ok.events.join());
  assert.equal(ok.posted.length, 1, 'a repeated submit sends nothing');
  assert.ok(ok.metaUrls.every(u => !u.includes('lead-test') && !u.includes('example.com')), 'the email never reaches Meta');
  assert.equal((await visit(b, directory, { api: saved, marketing: false })).leads, 0, 'no marketing consent');
  assert.equal((await visit(b, directory, { api: { status: 502, body: { error: 'delivery_failed' } } })).leads, 0, 'server error');
  assert.equal((await visit(b, directory, { api: { status: 503, body: { error: 'receiver_not_configured' } } })).leads, 0, 'no receiver');
  assert.equal((await visit(b, directory, { api: { body: { ok: true, local: true } } })).leads, 0, 'local test save is not a confirmed write');
  const demo = await visit(b, directory, { api: saved, demo: true });
  assert.equal(demo.leads + demo.posted.length, 0, 'demo mode');
});

test('UTM and the Meta ad id survive a move inside the site and go with the lead, without overwriting the link', async t => {
  const directory = await page(t);
  const b = await browser(t);
  if (!b) return;
  const saved = { body: { ok: true, saved: 'loops' } };
  const query = '?utm_source=meta&utm_medium=paid&utm_campaign=l-test&utm_content=pabcdefghijklmnop&utm_term=t1&ad_id=120212345678901234';
  const moved = await visit(b, directory, { api: saved, query, then: '?' });
  assert.deepEqual(moved.posted[0].utm, { utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'l-test', utm_content: 'pabcdefghijklmnop', utm_term: 't1' });
  assert.equal(moved.posted[0].ad_id, '120212345678901234');
  const own = await visit(b, directory, { api: saved, query, then: '?utm_source=google' });
  assert.deepEqual(own.posted[0].utm, { utm_source: 'google' }, 'the link’s own parameters win');
  assert.equal(own.posted[0].ad_id, undefined);
});
