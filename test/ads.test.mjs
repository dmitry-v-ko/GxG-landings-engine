import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { mkdtemp, readFile, readdir, rm, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { hash, parseCSV as landingCSV } from '../src/engine.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
let api, schema, templates, storeAPI, backgrounds, browser, project, temp, store, rendered;
const env = { AD_STORAGE: 'local', AD_LOCAL_REASON: 'Offline acceptance tests; no S3 credentials supplied' };
before(async () => {
  api = await import('../src/ads/render.mjs');
  schema = await import('../src/ads/schema.mjs');
  templates = await import('../src/ads/templates.mjs');
  storeAPI = await import('../src/ads/store.mjs');
  backgrounds = await import('../src/ads/backgrounds.mjs');
  const { chromium } = await import('playwright');
  browser = await chromium.launch();
  temp = await mkdtemp(path.join(tmpdir(), 'ads-'));
  project = await api.loadProject(root);
  store = await storeAPI.createStore({ ...env, AD_LOCAL_DIR: path.join(temp, 'store') });
});
after(async () => { await browser?.close(); if (temp) await rm(temp, { recursive: true, force: true }); });

function imageHeader(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])))
    return ['png', bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  for (let i = 2; i < bytes.length;) {
    assert.equal(bytes[i], 0xff);
    if ([0xc0, 0xc1, 0xc2].includes(bytes[i + 1]))
      return ['jpeg', bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5)];
    i += bytes.readUInt16BE(i + 2) + 2;
  }
  assert.fail('JPEG has no size header');
}
async function keys(s = store) { const result = []; for await (const item of s.list('')) result.push(item.key); return result; }
async function demo() {
  rendered ??= await api.renderBatch({ root, store, browser, env });
  assert.deepEqual(rendered.errors, []);
  return rendered;
}

test('[AC-5] schema rejects required, undeclared, enum and unknown column fields', () => {
  const row = project.rows[0], layout = project.templates.product.layout;
  for (const [change, field] of [[{ header: '' }, 'header'], [{ body: 'oops' }, 'body'], [{ cta_button: 'NOPE' }, 'cta_button']])
    assert.throws(() => schema.validateRow({ ...row, ...change }, layout), new RegExp(field));
  assert.throws(() => schema.parseCSV('code,alien\na,b\n'), /alien/);
  assert.throws(() => schema.parseCSV('code,code\na,b\n'), /duplicate/);
  assert.throws(() => schema.validateRow({ ...row, header: 'https://example.com' }, layout), /header/);
  assert.throws(() => schema.validateRow({ ...row, background_asset: '../outside.png' }, layout), /background_asset/);
  assert.equal(schema.isCreativeId('reverse-product-9x16'), true);
  for (const id of ['ab-1x1', 'ad-1234567-1x1', 'morning-set.1x1']) assert.equal(schema.isCreativeId(id), false);
});

test('[AC-6] exact public naming and Ads Manager fields never enter image HTML', async () => {
  assert.deepEqual(schema.META_FIELDS, { primary_text: 'Primary Text', headline: 'Headline', description: 'Description', cta_button: 'CTA Button' });
  assert.deepEqual(schema.STYLES, { header: 'Header/Display', subheader: 'Subheader', body: 'Body', highlight: 'Highlight/Offer', badge: 'Badge/Label', cta_text: 'CTA Text', caption: 'Caption/Subtitles', disclaimer: 'Disclaimer/Fine Print' });
  const row = { ...project.rows[0], primary_text: 'UNIQUE_META_PRIMARY', headline: 'UNIQUE_META_HEADLINE', description: 'UNIQUE_META_DESCRIPTION', cta_button: 'SHOP_NOW' };
  const html = await templates.renderAd(project.templates.product, row, project.brand, '1x1', { dataUrl: '' }, root);
  for (const value of Object.keys(schema.META_FIELDS).map(k => row[k])) assert.ok(!html.includes(value));
  assert.match(html, /data-style="header"/);
  const roundtrip = schema.parseCSV(schema.toCSV([{ ...row, header: 'Привет, "мир"\nвторая строка' }]));
  assert.equal(roundtrip[0].header, 'Привет, "мир"\nвторая строка');
});

test('[AC-7] brand is pinned to landing design C with matching local fonts and logo', async () => {
  const brand = project.brand;
  assert.equal(brand.source.commit, '5408b18');
  const css = await readFile(path.join(root, 'public/landing.css'), 'utf8');
  // Pin the source bytes from 5408b18 without requiring history in CI's shallow checkout.
  assert.equal(hash(css), 'b9a7a86c30e403bab5556acff2bfd9020c3ffa6b2f902ae33358f54ed40bc07b');
  for (const [name, value] of Object.entries(brand.colors)) assert.match(css, new RegExp(`--${name}: ${value}`));
  assert.deepEqual(brand.colors, { bg: '#070c10', surface: '#11181e', ink: '#e8eef2', accent: '#9cc3d9' });
  for (const font of brand.fonts) {
    assert.match(font.family, /^Geist( Mono)?$/);
    assert.ok((await readFile(path.join(root, font.path))).length > 100);
    assert.ok(css.includes(path.basename(font.path)));
  }
  assert.equal(brand.logo, 'public/assets/asset00.png');
  assert.ok((await readFile(path.join(root, 'templates/landing.html'), 'utf8')).includes('/assets/asset00.png'));
  for (const source of ['public/landing.css', 'data/versions.csv', 'templates/landing.html', 'public/assets/']) assert.ok(brand.source.paths.includes(source));
});

test('[AC-9] free-text Meta fields and all styles are verbatim landing copy; CTA is an enum', async () => {
  const normalize = s => s.replace(/\s+/g, ' ').trim();
  const csv = await readFile(path.join(root, 'data/versions.csv'), 'utf8');
  const html = await readFile(path.join(root, 'templates/landing.html'), 'utf8');
  const source = normalize(landingCSV(csv).flatMap(r => Object.values(r)).join('\n') + html.replace(/<[^>]+>/g, ' '));
  const claims = text => normalize(text).match(/\d+(?:[.,]\d+)?\s*[%₽$€]/g) || [];
  const assertClaims = (value, landing, field) => {
    const allowed = new Set(claims(landing));
    for (const claim of claims(value)) assert.ok(allowed.has(claim), `${field}: numeric claim absent from landing: ${claim}`);
  };
  for (const symbol of ['%', '₽', '$', '€']) {
    assert.throws(() => assertClaims(`25${symbol}`, `125${symbol}`, 'header'), /numeric claim absent/);
    assert.throws(() => assertClaims(`25 ${symbol}`, '', 'description'), /numeric claim absent/);
    assertClaims(`25 ${symbol}`, `Цена: 25 ${symbol}`, 'body');
  }
  assert.equal(project.rows.length, 3);
  assert.deepEqual(project.rows.map(r => r.template).sort(), ['event','product','service']);
  for (const row of project.rows) {
    for (const field of ['primary_text','headline','description', ...Object.keys(schema.STYLES)]) {
      if (row[field]) {
        assert.ok(source.includes(normalize(row[field])), `${row.code}.${field}: not landing copy`);
        assertClaims(row[field], source, `${row.code}.${field}`);
      }
    }
    assert.equal(row.cta_button, 'SIGN_UP');
  }
});

test('[AC-12] storage defaults fail closed before rendering, local needs reason and refuses production', async () => {
  assert.throws(() => storeAPI.loadStoreConfig({}), /AD_S3_BUCKET/);
  assert.throws(() => storeAPI.loadStoreConfig({ AD_STORAGE: 'local', NODE_ENV: 'production' }), /production/);
  assert.throws(() => storeAPI.loadStoreConfig({ AD_STORAGE: 'local' }), /AD_LOCAL_REASON/);
  assert.throws(() => storeAPI.loadStoreConfig({ AD_STORAGE: 'invalid' }), /AD_STORAGE/);
  const result = spawnSync(process.execPath, ['src/ads/cli.mjs', 'render'], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, AD_S3_SECRET_ACCESS_KEY: 'MARKER_SECRET' } });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /AD_S3_BUCKET/); assert.ok(!result.stderr.includes('MARKER_SECRET'));
  for (const item of (await demo()).renders) { assert.equal(item.storage.mode, 'local'); assert.ok(item.storage.reason); }
});

test('[AC-2] all three templates produce exact PNG and JPEG dimensions in all formats', async () => {
  const { renders } = await demo();
  assert.equal(renders.length, 3);
  for (const manifest of renders) {
    assert.equal(manifest.outputs.length, 6);
    assert.equal(manifest.brandHash.length, 64);
    assert.ok(manifest.backgroundKey.startsWith('backgrounds/'));
    assert.deepEqual(Object.keys(manifest.meta), Object.keys(schema.META_FIELDS));
    for (const output of manifest.outputs) {
      const bytes = await store.get(output.key);
      assert.deepEqual(imageHeader(bytes), [output.type, 1080, { '1x1':1080, '4x5':1350, '9x16':1920 }[output.format]]);
      assert.equal(output.sha256.length, 64);
      assert.equal(output.size, bytes.length);
    }
    assert.ok(manifest.checks.every(c => c.fit && c.safeZone && c.networkRequests === 0));
  }
});

test('[AC-3] 400 character header fails with format before any render files are written', async () => {
  const s = await storeAPI.createStore({ ...env, AD_LOCAL_DIR: path.join(temp, 'overflow') });
  const result = await api.renderBatch({ root, store: s, browser, env, rows: [{ ...project.rows[0], header: 'W'.repeat(400), formats: '4x5' }] });
  assert.match(result.errors[0].error, /header.*4x5/);
  assert.deepEqual((await keys(s)).filter(k => k.startsWith('renders/')), []);
});

test('[AC-4] bottom Reels text fails and safe-zone edge coordinates pass', async () => {
  const page = await browser.newPage();
  try {
    const base = await templates.renderAd(project.templates.product, { ...project.rows[0], header: 'Header' }, project.brand, '9x16', { dataUrl: '' }, root);
    const html = y => base.replace('</body>', `<style>[data-style]{display:none!important}[data-style="header"]{display:block!important;position:fixed!important;top:${y}px!important;left:65px!important;width:950px!important;height:100px!important;font-size:48px!important;margin:0!important;max-height:none!important}</style></body>`);
    await assert.rejects(() => api.renderPage(page, html(1700), '9x16', project.templates.product.layout, project.brand), /safe.zone.*header.*9x16/);
    const check = await api.renderPage(page, html(269), '9x16', project.templates.product.layout, project.brand);
    assert.equal(check.safeZone, true);
  } finally { await page.close(); }
});

test('[AC-8] renderer has no outbound requests and fails an unloaded font or URL', async () => {
  const page = await browser.newPage(); let outbound = 0;
  page.on('request', r => { if (!r.url().startsWith('data:')) outbound++; });
  try {
    const html = await templates.renderAd(project.templates.product, project.rows[0], project.brand, '1x1', { dataUrl: '' }, root);
    await api.renderPage(page, html, '1x1', project.templates.product.layout, project.brand);
    assert.equal(outbound, 0);
    await assert.rejects(() => api.renderPage(page, html.replace('</body>', '<style>[data-style]{font-family:MissingFont!important}</style></body>'), '1x1', project.templates.product.layout, project.brand), /font/i);
    await assert.rejects(() => api.renderPage(page, html.replace('</body>', '<img src="https://example.com/tracker.png"></body>'), '1x1', project.templates.product.layout, project.brand), /network|image|decode|external/i);
  } finally { await page.close(); }
});

test('[AC-11] sidecar is required, commercial use enforced and bytes are content addressed', async () => {
  const { renders } = await demo();
  const key = renders[0].backgroundKey;
  const sidecar = key.replace(/\.[^.]+$/, '.json');
  const provenance = JSON.parse(await store.get(sidecar));
  assert.equal(provenance.source, 'reverse-landing'); assert.equal(provenance.commit, '5408b18');
  assert.match(provenance.assetPath, /^public\/assets\//); assert.equal(provenance.license, "brand's own asset");
  assert.ok(provenance.retrievedAt); assert.equal(provenance.commercialUse, true);
  const row = { ...project.rows[0], background_asset: key };
  await store.delete(sidecar);
  await assert.rejects(() => backgrounds.resolveBackground(row, { root, store, env }), /provenance/);
  await store.put(sidecar, Buffer.from(JSON.stringify({ ...provenance, commercialUse: false })), { contentType:'application/json' });
  await assert.rejects(() => backgrounds.resolveBackground(row, { root, store, env }), /commercialUse/);
  await store.put(sidecar, Buffer.from(JSON.stringify(provenance)), { contentType:'application/json' });
});

test('[AC-13] absent OpenRouter key fails only generated row and never fetches arbitrary URLs', async () => {
  const isolatedStore = await storeAPI.createStore({ ...env, AD_LOCAL_DIR:path.join(temp,'isolated') });
  const result = await api.renderBatch({ root, store:isolatedStore, browser, env, rows: [
    { ...project.rows[0], code: 'generated-ad', background_source:'generated', background_prompt:'abstract blue light', background_asset:'' },
    { ...project.rows[1], formats:'1x1' },
  ] });
  assert.equal(result.renders.length, 1); assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].error, /OPENROUTER_API_KEY/);
  let calls = 0;
  await assert.rejects(() => backgrounds.resolveBackground({ ...project.rows[0], background_source:'clipart', background_asset:'https://example.com/pic.jpg' }, { root, store, env, fetchImpl: async () => { calls++; } }), /background_asset|catalog/);
  assert.equal(calls, 0);
});

test('[AC-8] every rendered character is covered by bundled font glyphs; missing glyphs fail', async () => {
  const { validateGlyphs } = await import('../src/ads/templates.mjs');
  assert.equal(typeof validateGlyphs, 'function');
  for (const row of project.rows) await validateGlyphs(root,project.brand,row);
  await assert.rejects(() => validateGlyphs(root,project.brand,{...project.rows[0],header:'漢'}), /glyph.*header/i);
  for (const row of project.rows) for (const field of ['primary_text','headline','description',...Object.keys(schema.STYLES)]) assert.doesNotMatch(row[field], /[A-Za-z]/, `${row.code}.${field}: English ad copy`);
  for (const font of project.brand.fonts) assert.match(font.license, /Open Font License 1\.1/);
});

test('[AC-14] marker secrets never enter output, manifests, CSV, gallery or CLI logs', async () => {
  const markers = { OPENROUTER_API_KEY:'MARKER_OPENROUTER', AD_S3_ACCESS_KEY_ID:'MARKER_ACCESS', AD_S3_SECRET_ACCESS_KEY:'MARKER_SECRET', AD_S3_BUCKET:'MARKER_BUCKET' };
  const s = await storeAPI.createStore({ ...env, ...markers, AD_LOCAL_DIR:path.join(temp, 'markers') });
  const result = await api.renderBatch({ root, store:s, browser, env:{ ...env, ...markers }, rows:[{ ...project.rows[0], formats:'1x1' }] });
  assert.deepEqual(result.errors, []);
  const { buildGallery, exportAds } = await import('../src/ads/export.mjs');
  const gallery = path.join(temp, 'marker-gallery'); await buildGallery(s, gallery);
  const buffers = [Buffer.from(JSON.stringify(result)), Buffer.from(await exportAds(s)), await readFile(path.join(gallery,'index.html'))];
  for (const key of await keys(s)) buffers.push(await s.get(key));
  for (const bytes of buffers) for (const marker of Object.values(markers)) assert.equal(bytes.includes(Buffer.from(marker)), false);
  const cli = spawnSync(process.execPath, ['src/ads/cli.mjs', 'check'], { cwd:root, encoding:'utf8', env:{ PATH:process.env.PATH, ...markers } });
  assert.equal(cli.status, 0); for (const marker of Object.values(markers)) assert.ok(!(cli.stdout + cli.stderr).includes(marker));
});

test('[AC-15] CSV contains one ad-format row with all Meta fields and relative image keys', async () => {
  const { exportAds } = await import('../src/ads/export.mjs');
  await demo();
  const csv = await exportAds(store);
  const rows = schema.parseCSV(csv, ['code','format', ...Object.values(schema.META_FIELDS),'image_key']);
  assert.equal(rows.length, 9);
  for (const row of rows) {
    assert.ok(row['Primary Text']); assert.equal(row['CTA Button'], 'SIGN_UP');
    assert.match(row.image_key, /^renders\/.+\.png$/); assert.doesNotMatch(row.image_key, /https?:/);
  }
});

test('[AC-16] standalone gallery includes exactly 18 labelled images and only public metadata', async () => {
  const { buildGallery } = await import('../src/ads/export.mjs');
  // Use the three original complete renders, independent of the partial-format isolation test.
  const s = await storeAPI.createStore({ ...env, AD_LOCAL_DIR:path.join(temp, 'gallery-store') });
  await api.renderBatch({ root, store:s, browser, env });
  const dir = path.join(temp,'gallery'); await buildGallery(s, dir);
  const files = await readdir(dir); assert.equal(files.length, 19);
  const html = await readFile(path.join(dir,'index.html'),'utf8');
  assert.doesNotMatch(html, /<script|<form|analytics|AD_|OPENROUTER|X-Amz-|https?:\/\/|[\w.+-]+@[\w.-]+/i);
  const page = await browser.newPage({ viewport: { width:390,height:844 } });
  try {
    await page.goto(new URL(`file://${path.join(dir,'index.html')}`).href);
    assert.equal(await page.locator('img').count(), 18);
    for (const label of Object.values(schema.META_FIELDS)) assert.equal(await page.getByText(label, { exact:true }).count(), 3);
    for (const ratio of ['1:1','4:5','9:16']) for (const type of ['PNG','JPEG']) assert.equal(await page.getByText(`${ratio} · ${type}`, { exact:true }).count(), 3);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.locator('img').evaluateAll(images => images.every(i => i.complete && i.naturalWidth === 1080)), true);
  } finally { await page.close(); }
});

test('template contracts reject missing/unknown blocks and variables; empty required list works', () => {
  const original = project.templates.product;
  assert.throws(() => templates.validateTemplate({ ...original, html:original.html + '{{headline}}' }), /headline/);
  assert.throws(() => templates.validateTemplate({ ...original, html:original.html.replace('block:header','block:body') }), /header|body/);
  assert.throws(() => templates.validateTemplate({ ...original, layout:{ ...original.layout, safeZones:{ '9x16':{ bottom:0.1 } } } }), /safeZone/);
  templates.validateTemplate({ layout:{ id:'empty',name:'Empty',formats:['1x1'],styles:{required:[],optional:[]},safeZones:{} },html:'<main></main>' });
});

test('local store rejects traversal and symlinks, and retention keeps three completed renders', async () => {
  const s = await storeAPI.createStore({ ...env, AD_LOCAL_DIR:path.join(temp,'retention') });
  for (const key of ['../secret','/absolute','foo/../../secret','foo\\bar']) await assert.rejects(() => s.put(key, Buffer.from('no')), /key/);
  await mkdir(s.config.directory,{recursive:true});
  await symlink(temp,path.join(s.config.directory,'link'));
  await assert.rejects(() => s.put('link/outside.txt',Buffer.from('no')), /symlink/);
  await rm(path.join(s.config.directory,'link'));
  for (let n=1; n<=5; n++) {
    const base = `renders/example-ad/2026010${n}T000000Z-abcdef`;
    await s.put(`${base}/1x1.png`, Buffer.from('image'));
    await s.put(`${base}/manifest.json`, Buffer.from(JSON.stringify({ code:'example-ad', renderId:base.split('/').at(-1), backgroundKey:'backgrounds/kept.png' })));
  }
  await s.put('renders/example-ad/20250101T000000Z-deadbe/1x1.png', Buffer.from('incomplete'));
  await storeAPI.prune(s, { keep:3 });
  assert.equal((await keys(s)).filter(k => k.endsWith('manifest.json')).length, 3);
  assert.ok((await keys(s)).every(k => !k.includes('20260101') && !k.includes('20260102') && !k.includes('deadbe')));
});

test('generated and clipart adapters use only fixed providers, preserve provenance and cache by content', async () => {
  const s=await storeAPI.createStore({...env,AD_LOCAL_DIR:path.join(temp,'providers')});
  const image=await readFile(path.join(root,'public/assets/asset04.jpg'));
  const calls=[];
  const fakeFetch=async (url,options) => {
    calls.push({url,options});
    if (url==='https://openrouter.ai/api/v1/images') return new Response(JSON.stringify({data:[{b64_json:image.toString('base64'),media_type:'image/jpeg'}]}));
    return new Response(image);
  };
  const providerEnv={OPENROUTER_API_KEY:'not-a-real-key',AD_IMAGE_MODEL:'test/image',AD_IMAGE_LICENSE:'Test terms',AD_IMAGE_LICENSE_URL:'https://example.org/terms',AD_IMAGE_COMMERCIAL_USE:'true'};
  const row={...project.rows[0],background_source:'generated',background_asset:'',background_prompt:'abstract light'};
  const bg=await backgrounds.resolveBackground(row,{root,store:s,env:providerEnv,fetchImpl:fakeFetch});
  assert.equal(calls.length,1); assert.equal(calls[0].url,'https://openrouter.ai/api/v1/images');
  const request=JSON.parse(calls[0].options.body);
  assert.match(request.prompt,/no text, no letters, no logos/); assert.equal(request.response_format,'b64_json');
  assert.equal(bg.provenance.provider,'OpenRouter'); assert.equal(bg.provenance.model,'test/image');
  const cached=await backgrounds.resolveBackground({...row,background_asset:bg.key},{root,store:s,env:{},fetchImpl:fakeFetch});
  assert.equal(cached.key,bg.key); assert.equal(calls.length,1);
  const clipStore=await storeAPI.createStore({...env,AD_LOCAL_DIR:path.join(temp,'clipart')});
  const clip=await backgrounds.resolveBackground({...row,background_source:'clipart',background_asset:'mountain'},{root,store:clipStore,env:{},fetchImpl:fakeFetch});
  assert.equal(clip.provenance.source,'Unsplash'); assert.equal(clip.provenance.commercialUse,true);
  assert.equal(new URL(calls[1].url).hostname,'images.unsplash.com'); assert.equal(calls[1].options.redirect,'error');
  await assert.rejects(() => backgrounds.resolveBackground(row,{root,store:s,env:providerEnv,fetchImpl:async()=>new Response(JSON.stringify({data:[{url:'https://attacker.invalid/image'}]}))}), /generation failed/);
});

test('background retention keeps referenced assets and removes unreferenced assets only after 30 days', async () => {
  const s=await storeAPI.createStore({...env,AD_LOCAL_DIR:path.join(temp,'background-retention')});
  for (const [name,date] of [['old','2026-01-01'],['new','2026-12-05'],['kept','2026-01-01']]) {
    await s.put(`backgrounds/${name}.png`,Buffer.from('image'));
    await s.put(`backgrounds/${name}.json`,Buffer.from(JSON.stringify({retrievedAt:date})));
  }
  await s.put('renders/example-ad/20261206T000000Z-abcdef/manifest.json',Buffer.from(JSON.stringify({code:'example-ad',renderId:'20261206T000000Z-abcdef',backgroundKey:'backgrounds/kept.png'})));
  const removed=await storeAPI.prune(s,{keep:3,now:Date.parse('2026-12-06'),dryRun:true});
  assert.deepEqual(removed.sort(),['backgrounds/old.json','backgrounds/old.png']);
  assert.ok(await s.get('backgrounds/old.png'));
  await storeAPI.prune(s,{keep:3,now:Date.parse('2026-12-06')});
  assert.equal(await s.get('backgrounds/old.png'),null); assert.ok(await s.get('backgrounds/kept.png'));
});

test('manifest commits last and completed renders cannot be changed', async () => {
  const s=await storeAPI.createStore({...env,AD_LOCAL_DIR:path.join(temp,'immutable')});
  const base='renders/example-ad/20261206T000000Z-abcdef';
  await s.put(`${base}/1x1.png`,Buffer.from('first'));
  await s.put(`${base}/manifest.json`,Buffer.from('{}'));
  await assert.rejects(() => s.put(`${base}/1x1.png`,Buffer.from('second')));
  await assert.rejects(() => s.put(`${base}/9x16.png`,Buffer.from('late')), /immutable/);
});

test('[AC-10] committed gallery is exactly the 18 verified render outputs with matching brand and provenance', async () => {
  const directory=path.join(root,'ads-output/reverse/store');
  const committed=await storeAPI.createStore({...env,AD_LOCAL_DIR:directory});
  const entries=await storeAPI.manifests(committed);
  assert.equal(entries.length,3);
  assert.deepEqual(entries.map(m=>m.template).sort(),['event','product','service']);
  const galleryFiles=await readdir(path.join(root,'ads-output/reverse/gallery'));
  assert.equal(galleryFiles.length,19);
  for (const manifest of entries) {
    assert.equal(manifest.brandHash,hash(JSON.stringify(project.brand)));
    assert.equal(manifest.storage.mode,'local');assert.ok(manifest.storage.reason);
    assert.equal(manifest.backgroundProvenance.commit,'5408b18');
    assert.equal(manifest.outputs.length,6);assert.equal(manifest.checks.length,3);
    assert.ok(manifest.checks.every(c=>c.fit && c.safeZone && c.networkRequests===0));
    const row=project.rows.find(r=>r.code===manifest.code);
    for(const field of Object.keys(schema.META_FIELDS))assert.equal(manifest.meta[field],row[field]);
    for(const output of manifest.outputs) {
      const bytes=await committed.get(output.key);
      assert.equal(hash(bytes),output.sha256);
      const ext=output.type==='jpeg'?'jpg':'png';
      const publicBytes=await readFile(path.join(root,'ads-output/reverse/gallery',`${manifest.code}-${output.format}.${ext}`));
      assert.equal(hash(publicBytes),output.sha256);
      assert.deepEqual(imageHeader(publicBytes),[output.type,1080,{'1x1':1080,'4x5':1350,'9x16':1920}[output.format]]);
    }
  }
});
