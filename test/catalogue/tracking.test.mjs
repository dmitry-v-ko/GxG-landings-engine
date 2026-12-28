import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, stat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { AstroCatalogue, checkHtml } from '../../src/adapters/catalogue/astro-catalogue.mjs';
import { runAstroBuild } from '../../src/adapters/catalogue/runner.mjs';
import { assertTracking } from '../../src/analytics.mjs';
import { fixture } from './fixture.mjs';
import { openPage } from '../analytics/browser.mjs';

const tracking = {
  host: 'https://eu.i.posthog.com', projectKey: 'phc_publicTest',
  client_id: 'reverse', hypothesis_key: 'ex-spend', build_id: 'build-1', intent_id: 'intent-1',
  ab: true, theme: 'reverse', environment: 'production', utm_known: ['tg'],
};
const phKeys = store => [...store.keys()].filter(k => /^(?:__)?ph_|^reverse-ph-id$/.test(k));
const plain = value => JSON.parse(JSON.stringify(value));
const input = () => ({ ...fixture(), page: { ...fixture().page, key: 'b' }, tracking });
let built;
const build = () => built ??= new AstroCatalogue().build(input());

test('[AC-12] built catalogue tracker sends all three events with explicit metadata and sanitised UTMs', async () => {
  const files = await build();
  const p = openPage(files, { query: '?utm_source=tg&utm_medium=paid&utm_campaign=ex-spend&utm_content=person@example.com&utm_term=79161234567&email=person@example.com' });
  assert.equal(p.requests.length, 0);
  p.choose('yes'); p.click(); await p.submit();
  assert.deepEqual(p.events().map(e => e.event), ['landing_view', 'cta_click', 'lead_submitted']);
  assert.equal(p.ph.initOptions().api_host, 'https://eu.i.posthog.com');
  assert.deepEqual(p.ph.named('init').map(c => c[1]), ['phc_publicTest']);
  assert.ok(p.requests.some(r => r.url === 'https://eu-assets.i.posthog.com/static/array.js'));
  for (const event of p.events()) {
    assert.deepEqual(plain(event.properties), {
      client_id: 'reverse', hypothesis_key: 'ex-spend', variant: 'b', landing_id: 'reverse/ex-spend',
      build_id: 'build-1', intent_id: 'intent-1', ab: true, theme: 'reverse',
      section_variants: ['hero/center', 'faq/accordion', 'lead/form'],
      environment: 'production', source: event.event === 'landing_view' ? '' : event.event === 'cta_click' ? 'lead' : 'closing',
      utm_source: 'tg', utm_medium: 'other', utm_campaign: 'ex-spend',
      referrer_host: 'news.example', device_type: 'mobile', $geoip_disable: true,
      $current_url: 'https://landing.example/h/ex-spend/b/', $referrer: 'https://news.example', $pathname: '/h/ex-spend/b/',
    });
    assert.ok(event.distinct_id);
    assert.equal(event.distinct_id, p.events()[0].distinct_id);
  }
  assert.ok(p.requests.filter(r => r.url !== '/api/hub-subscribe/').every(r => /^https:\/\/eu(?:-assets)?\.i\.posthog\.com\//.test(r.url)));
  assert.ok(!JSON.stringify(p.events()).includes('@'));
  assert.equal(p.requests.find(r => r.url === '/api/hub-subscribe/').body.email, 'person@example.com');
});

test('[AC-12] a channel source equal to the hypothesis key reaches analytics as other', async () => {
  const files = await build();
  const p = openPage(files, { query: '?utm_source=ex-spend&utm_medium=ex-spend&utm_campaign=ex-spend' });
  p.choose('yes');
  const [view] = p.events();
  assert.equal(view.properties.utm_source, 'other');
  assert.equal(view.properties.utm_medium, 'other');
  assert.equal(view.properties.utm_campaign, 'ex-spend');
});

test('[AC-12] catalogue consent, withdrawal, blocked storage and failed leads preserve privacy', async () => {
  const files = await build();
  for (const options of [{}, { writable: false }, { storage: false }]) {
    const p = openPage(files, options);
    p.click(); await p.submit();
    assert.deepEqual(p.events(), []);
    assert.deepEqual(phKeys(p.store), []);
    assert.equal(p.window.posthog, undefined);
    if (options.writable === false || options.storage === false) { p.choose('yes'); p.click(); assert.deepEqual(p.events(), []); }
  }
  const store = new Map();
  const a = openPage(files, { store }), b = openPage(files, { store });
  a.choose('yes'); b.choose('no'); a.click();
  assert.equal(a.events().length, 1);
  assert.deepEqual(phKeys(store), []);
  assert.deepEqual(a.ph.calls.slice(-2).map(c => c[0]), ['opt_out_capturing', 'reset']);
  for (const subscribe of [async () => Response.json({ error: 'person@example.com' }, { status: 400 }), async () => { throw Error('person@example.com'); }]) {
    const p = openPage(files, { subscribe }); p.choose('yes'); await p.submit();
    assert.equal(p.events().at(-1).event, 'lead_failed');
    assert.ok(!JSON.stringify(p.events()).includes('@'));
    assert.equal(p.events().some(e => e.event === 'lead_submitted'), false);
  }
});

test('[AC-13] catalogue build requires configured tracking before starting Astro', async () => {
  for (const config of [undefined, {}, { ...tracking, projectKey: '' }, { ...tracking, host: 'https://us.i.posthog.com' }, { ...tracking, host: 'https://evil.example' }]) {
    let runs = 0;
    await assert.rejects(new AstroCatalogue({ runBuild: async () => { runs++; } }).build({ ...input(), tracking: config }));
    assert.equal(runs, 0);
  }
});

test('[AC-12] the SDK keeps its ID in localStorage only after consent and the old hand-written ID is removed', async () => {
  const files = await build();
  const p = openPage(files, { store: new Map([['reverse-ph-id', 'person@example.com']]) });
  p.choose('yes');
  assert.equal(p.events().length, 1);
  assert.equal(p.store.has('reverse-ph-id'), false);
  assert.equal(p.ph.initOptions().persistence, 'localStorage');
  assert.ok(p.store.has('ph_phc_publicTest_posthog'));
  assert.ok(!JSON.stringify(p.events()).includes('@'));
});

test('[AC-13] every missing tracking component rejects the named page, including inert markup and individual CTAs', async () => {
  const files = await build(), original = files['index.html'].toString();
  for (const mutate of [
    h => h.replace(/<script\b[^>]*>[\s\S]*?<\/script>/, ''),
    h => h.replace(/<script\b[^>]*>[\s\S]*?<\/script>/, m => `<!--${m}-->`),
    h => h.replace(/<script\b[^>]*>[\s\S]*?<\/script>/, m => `<template>${m}</template>`),
    h => h.replace(/data-posthog-key="[^"]*"/, ''),
    h => h.replace('analytics-consent', 'removed'),
    h => h.replace('data-analytics-choice="no"', ''),
    h => h.replace('data-analytics-settings', 'removed-settings'),
    h => h.replace('data-client-id="reverse"', 'data-client-id="other"'),
    h => h.replace('data-cta="lead"', ''),
    h => h.replace('data-lead-form', 'removed-form'),
    h => h.replace('</body>', '<div data-cta="person@example.com">Click</div></body>'),
  ]) {
    const html = mutate(original);
    assert.notEqual(html, original);
    await assert.rejects(assertTracking([{ html, path: 'h/ex-spend/b/index.html' }], { tracking: { ...tracking, page: input().page } }), /h\/ex-spend\/b\/index.html/);
  }
});

test('[AC-13] build gate rejects a compiler output with a removed slot and cleans up', async () => {
  let root;
  await assert.rejects(new AstroCatalogue({ runBuild: async args => {
    root = args.root; await runAstroBuild(args);
    const path = join(root, 'dist/index.html');
    await writeFile(path, (await readFile(path, 'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/, ''));
  } }).build(input()), /index.html/);
  await assert.rejects(stat(root), { code: 'ENOENT' });
});

test('[AC-13] only the exact emitted tracker is allowed, never extra, changed or inline scripts', async () => {
  const files = await build(), scriptPath = Object.keys(files).find(p => p.endsWith('.js'));
  assert.ok(scriptPath);
  checkHtml(files, { posthogHost: tracking.host, tracking: true });
  for (const extra of [
    { 'evil.js': Buffer.from('alert(1)') },
    { [scriptPath]: Buffer.from('fetch("https://evil.example")') },
    { 'index.html': Buffer.from(files['index.html'].toString().replace('</body>', '<script>alert(1)</script></body>')) },
    { 'index.html': Buffer.from(files['index.html'].toString().replace(' defer', ' type="application/json" defer')) },
  ]) assert.throws(() => checkHtml({ ...files, ...extra }, { posthogHost: tracking.host, tracking: true }));
});

test('[AC-19] configured secrets cannot escape in output bytes, filenames or returned error text', async () => {
  const names = ['VERCEL_TOKEN', 'POSTHOG_READ_KEY', 'LEAD_WEBHOOK_TOKEN', 'HUB_SERVICE_TOKEN', 'HUB_AGENT_TOKEN'];
  const env = Object.fromEntries(names.map((name, i) => [name, `synthetic-sensitive-${i}`]));
  const clean = await build();
  for (const [name, value] of Object.entries(env)) for (const kind of ['bytes', 'path', 'error']) {
    let root;
    const adapter = new AstroCatalogue({ env, runBuild: async args => {
      root = args.root;
      assert.ok(!(await readFile(join(root, 'src/build-data.json'), 'utf8')).includes(value));
      if (kind === 'error') throw Error(value);
      for (const [path, bytes] of Object.entries(clean)) { await mkdir(join(root, 'dist', path, '..'), { recursive: true }); await writeFile(join(root, 'dist', path), bytes); }
      await writeFile(join(root, 'dist', kind === 'path' ? value : 'leak.bin'), kind === 'bytes' ? Buffer.from(value) : Buffer.from('x'));
    } });
    await assert.rejects(adapter.build(input()), error => {
      assert.ok(!error.message.includes(value), name);
      assert.ok(!JSON.stringify(error).includes(value), name);
      return error.code === 'invalid_input';
    });
    await assert.rejects(stat(root), { code: 'ENOENT' });
  }
});
