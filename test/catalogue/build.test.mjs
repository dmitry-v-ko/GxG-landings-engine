import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'parse5';
import { readFile, writeFile, stat, readdir, mkdir, mkdtemp, rm, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AstroCatalogue, checkHtml, snapshotLimits } from '../../src/adapters/catalogue/astro-catalogue.mjs';
import { runAstroBuild } from '../../src/adapters/catalogue/runner.mjs';
import { fixture } from './fixture.mjs';

function nodes(node) { return [node, ...(node.childNodes ?? []).flatMap(nodes)]; }

test('final HTML gate rejects unsafe output, missing assets, JavaScript and incorrect h1 count', () => {
  checkHtml({ 'index.html': Buffer.from('<h1>Safe</h1>') });
  for (const html of [
    '<h2>No h1</h2>', '<h1>One</h1><h1>Two</h1>', '<h1>Safe</h1><script>alert(1)</script>',
    '<h1 onclick="alert(1)">Unsafe</h1>', '<h1>Safe</h1><a href="javascript:alert(1)">Unsafe</a>',
    '<h1>Safe</h1><img src="https://example.test/x">', '<h1>Safe</h1><img src="/missing.svg">',
    '<h1>Safe</h1><form action="https://example.test/collect"></form>',
  ]) assert.throws(() => checkHtml({ 'index.html': Buffer.from(html) }), error => error.code === 'invalid_input');
  assert.throws(() => checkHtml({}), /missing index.html/);
  assert.throws(() => checkHtml({ 'index.html': Buffer.from('<h1>Safe</h1>'), 'app.js': Buffer.from('alert(1)') }), /JavaScript/);
});

test('[AC-9] output gate checks every HTML page including inert template contents', () => {
  const safe = Buffer.from('<h1>Safe</h1>');
  for (const html of [
    '<h1>Other</h1><script>alert(1)</script>',
    '<h1>Other</h1><img src="https://example.test/image.png">',
    '<h1>Other</h1><template><p onclick="alert(1)">Unsafe</p></template>',
  ]) assert.throws(() => checkHtml({ 'index.html': safe, 'nested/index.html': Buffer.from(html) }), error => error.code === 'invalid_input' && /nested\/index.html/.test(error.message));
  checkHtml({ 'index.html': safe, 'nested/index.html': safe });
});

test('[AC-9] output gate rejects refresh redirects and external HTML or CSS references', () => {
  for (const markup of [
    '<meta http-equiv=" Refresh " content="0;url=https://example.test">',
    '<video poster="https://example.test/image.png"></video>',
    '<img srcset="/safe.png 1x, //example.test/image.png 2x">',
    '<a href="java&#10;script:alert(1)">Unsafe</a>',
    '<div style="background:url(https://example.test/image.png)"></div>',
    '<style>p { background: url(//example.test/image.png) }</style>',
    '<style>p { background: url("\\68ttps://example.test/image.png") }</style>',
    '<style>p { background: u\\72l(https://example.test/image.png) }</style>',
    '<style>@import "https://example.test/style.css";</style>',
    '<style>p { background: image-set("https://example.test/image.png" 1x) }</style>',
    '<svg><use xlink:href="https://example.test/icons.svg#icon" /></svg>',
    '<base href="https://example.test/">',
    '<iframe srcdoc="&lt;script&gt;alert(1)&lt;/script&gt;"></iframe>',
    '<noscript><img src="https://example.test/image.png"></noscript>',
  ]) assert.throws(() => checkHtml({ 'index.html': Buffer.from('<h1>Safe</h1>' + markup), 'safe.png': Buffer.from('image') }), error => error.code === 'invalid_input', markup);
  assert.throws(() => checkHtml({ 'index.html': Buffer.from('<h1>Safe</h1><link href="/style.css" rel="stylesheet">'), 'style.css': Buffer.from('p{background:url(https://example.test/image.png)}') }), error => error.code === 'invalid_input');
});

test('[AC-9] output allows local CSS URLs and only the explicitly configured PostHog origin', () => {
  const files = { 'index.html': Buffer.from('<h1>Safe</h1><style>p{background:url(/safe.png)}</style>'), 'safe.png': Buffer.from('image') };
  checkHtml(files);
  const host = 'https://eu.i.posthog.com';
  files['index.html'] = Buffer.from(`<h1>Safe</h1><link rel="preconnect" href="${host}">`);
  assert.throws(() => checkHtml(files), error => error.code === 'invalid_input');
  checkHtml(files, { posthogHost: host });
  for (const url of ['https://eu.i.posthog.com.example.test', 'https://eu.i.posthog.com@example.test', 'http://eu.i.posthog.com']) {
    files['index.html'] = Buffer.from(`<h1>Safe</h1><img src="${url}">`);
    assert.throws(() => checkHtml(files, { posthogHost: host }), error => error.code === 'invalid_input');
  }
});

test('[AC-26] real Astro build keeps caches private and does not write through node_modules', async () => {
  const modules = new URL('../../node_modules/', import.meta.url);
  async function snapshot() {
    const paths = (await readdir(modules, { recursive: true })).sort();
    return Promise.all(paths.map(async path => {
      const info = await stat(new URL(path, modules));
      return [path, info.mtimeMs, info.size];
    }));
  }
  const before = await snapshot();
  await new AstroCatalogue({ runBuild: async ({ root }) => {
    await runAstroBuild({ root });
    assert.deepEqual(await snapshot(), before, 'shared dependencies must remain unchanged');
    assert.ok((await stat(join(root, '.cache/astro'))).isDirectory());
  } }).build(fixture());
});

test('[AC-9] real Astro build escapes text and SEO, emits static local files and one h1', async t => {
  const f = fixture();
  const attack = '<script>alert(1)</script> " onmouseover="x javascript:alert(1)';
  f.page.seo = { title: attack, description: attack };
  f.page.sections[0].content.title = attack;
  f.page.sections[0].content.description = attack;
  f.page.sections[0].content.buttons[0].label = attack;
  f.page.sections[1].content.items[0] = { question: attack, answer: attack };
  f.page.sections[2].content.title = attack;
  f.page.sections[2].content.button = attack;
  f.assets.logo.alt = attack;
  f.assets.images[0].alt = attack;
  const start = performance.now();
  const files = await new AstroCatalogue().build(f);
  t.diagnostic(`one-page build: ${((performance.now() - start) / 1000).toFixed(2)}s`);
  assert.ok(Buffer.isBuffer(files['index.html']));
  const html = files['index.html'].toString();
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('" onmouseover="x'));
  assert.ok(!html.includes('javascript:alert(1)'));
  const all = nodes(parse(html));
  assert.equal(all.filter(n => n.tagName === 'h1').length, 1);
  const scripts = all.filter(n => n.tagName === 'script');
  assert.equal(scripts.length, 1);
  assert.ok(scripts[0].attrs.some(a => a.name === 'data-catalogue-tracker'));
  assert.equal(all.find(n => n.tagName === 'title').childNodes[0].value, attack);
  assert.equal(all.find(n => n.tagName === 'meta' && n.attrs.some(a => a.name === 'name' && a.value === 'description')).attrs.find(a => a.name === 'content').value, attack);
  for (const node of all) for (const attr of node.attrs ?? []) {
    assert.ok(!/^on/i.test(attr.name));
    assert.ok(!/^javascript:/i.test(attr.value));
    if (['src', 'href'].includes(attr.name) && !attr.value.startsWith('#')) {
      assert.ok(!/^https?:|^\/\//.test(attr.value));
      assert.ok(files[attr.value.replace(/^\//, '')], `missing ${attr.value}`);
    }
  }
  assert.ok(html.includes('catalogue:tracking'));
  assert.deepEqual(Object.keys(files).filter(p => /\.(?:m?js|map)$/.test(p)), [scripts[0].attrs.find(a => a.name === 'src').value.slice(1)]);
  assert.ok(Object.values(files).some(data => data.equals(f.assets.files['fonts/geist/cyrillic.woff2'])));
});

test('[AC-9] javascript-like plain SEO text is encoded and preserved, never treated as a URL', async () => {
  const f = fixture();
  f.page.seo = { title: 'javascript:alert(1)', description: 'javascript:alert(1)' };
  const files = await new AstroCatalogue().build(f);
  const html = files['index.html'].toString();
  assert.ok(!html.includes('javascript:alert(1)'));
  const all = nodes(parse(html));
  assert.equal(all.find(n => n.tagName === 'title').childNodes[0].value, f.page.seo.title);
  assert.equal(all.find(n => n.tagName === 'meta' && n.attrs.some(a => a.name === 'name' && a.value === 'description')).attrs.find(a => a.name === 'content').value, f.page.seo.description);
});

test('build rejects missing, remote and escaping asset paths before compilation', async () => {
  for (const mutate of [
    f => delete f.assets.files['images/product.svg'],
    f => f.assets.images[0].path = '../outside.svg',
    f => f.assets.images[0].path = 'https://example.test/image.svg',
  ]) {
    const f = fixture(); mutate(f); let runs = 0;
    await assert.rejects(new AstroCatalogue({ runBuild: async () => { runs++; } }).build(f), error => error.code === 'invalid_input');
    assert.equal(runs, 0);
  }
});

test('real child build has no inherited secrets and cleans its private workspace', async t => {
  const names = ['VERCEL_TOKEN', 'POSTHOG_READ_KEY', 'LEAD_WEBHOOK_TOKEN', 'HUB_SERVICE_TOKEN', 'HUB_AGENT_TOKEN', 'NODE_OPTIONS'];
  const before = names.map(name => [name, process.env[name]]);
  t.after(() => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  for (const name of names) process.env[name] = 'catalogue-test-sentinel';
  let buildRoot;
  const files = await new AstroCatalogue({ runBuild: async ({ root }) => {
    buildRoot = root;
    const path = join(root, 'src/pages/index.astro');
    const source = await readFile(path, 'utf8');
    await writeFile(path, source.replace('<main>', '<p data-env-probe>{Object.keys(process.env).join(",")}</p><main>'));
    await runAstroBuild({ root });
  } }).build(fixture());
  const html = files['index.html'].toString();
  const probe = nodes(parse(html)).find(n => n.attrs?.some(a => a.name === 'data-env-probe'));
  const keys = probe.childNodes[0].value.split(',');
  for (const name of names) assert.ok(!keys.includes(name), name);
  for (const bytes of Object.values(files)) assert.ok(!bytes.includes('catalogue-test-sentinel'));
  await assert.rejects(stat(buildRoot), { code: 'ENOENT' });
});

test('failed build cleans its private workspace and returns no file set', async () => {
  let buildRoot;
  await assert.rejects(new AstroCatalogue({ runBuild: async ({ root }) => {
    buildRoot = root;
    throw Error('test compilation failure');
  } }).build(fixture()), /test compilation failure/);
  await assert.rejects(stat(buildRoot), { code: 'ENOENT' });
});

test('two token sets build the same page and cannot overwrite each other’s assets', async () => {
  const a = fixture();
  const b = fixture();
  b.tokens.color = { background: '#101010', surface: '#202020', text: '#ffffff', muted: '#cccccc', accent: '#ffcc55', on_accent: '#101010', border: '#888888' };
  b.tokens.radius.lg = '32px';
  const catalogue = new AstroCatalogue();
  const first = await catalogue.build(a);
  const second = await catalogue.build(b);
  const normalize = html => html.replaceAll(/\/_assets\/[a-f0-9]{64}/g, '/_assets/THEME');
  assert.equal(normalize(first['index.html'].toString()), normalize(second['index.html'].toString()));
  const cssA = Object.keys(first).find(path => path.endsWith('/theme.css'));
  const cssB = Object.keys(second).find(path => path.endsWith('/theme.css'));
  assert.notEqual(cssA, cssB);
  assert.ok(first[cssA].includes('--color-background:#ffffff'));
  assert.ok(second[cssB].includes('--color-background:#101010'));
  for (const path of Object.keys(first).filter(path => path.startsWith('_astro/'))) assert.deepEqual(first[path], second[path]);
});

test('a build may return only the page, hashed stylesheets and unchanged engine files', async () => {
  const extra = {
    'vercel.json': '{}', 'api/subscribe.js': 'export default () => {}', '_astro/page.abcdefgh.js': 'x', 'robots.txt': 'x',
    'nested/index.html': '<h1>x</h1>', '_assets/0000000000000000000000000000000000000000000000000000000000000000/theme.css': 'x',
  };
  for (const [path, content] of Object.entries(extra)) {
    await assert.rejects(new AstroCatalogue({ runBuild: async ({ root }) => {
      await runAstroBuild({ root });
      await mkdir(dirname(join(root, 'dist', path)), { recursive: true });
      await writeFile(join(root, 'dist', path), content);
    } }).build(fixture()), error => error.code === 'invalid_input' && /may not add/.test(error.message), path);
  }
  await assert.rejects(new AstroCatalogue({ runBuild: async ({ root }) => {
    await runAstroBuild({ root });
    const [theme] = (await readdir(join(root, 'dist'), { recursive: true })).filter(path => path.endsWith('/theme.css'));
    await writeFile(join(root, 'dist', theme), ':root{}');
  } }).build(fixture()), error => error.code === 'invalid_input' && /changed an engine file/.test(error.message));
});

test('the catalogue build has one end-to-end deadline and bounds the catalogue before reading it', async t => {
  let runs = 0, passed;
  await assert.rejects(new AstroCatalogue({ runBuild: async () => { runs++; } }).build(fixture(), { deadline: Date.now() - 1 }),
    error => error.code === 'invalid_input' && /deadline/.test(error.message));
  assert.equal(runs, 0);
  await assert.rejects(new AstroCatalogue({ budgetMs: 60000, runBuild: async ({ deadline }) => { passed = deadline; throw Error('stop'); } }).build(fixture()), /stop/);
  assert.ok(passed > Date.now() && passed <= Date.now() + 60000, 'the runner receives the same deadline');
  const root = await mkdtemp(join(tmpdir(), 'catalogue-limits-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'huge.bin'), '');
  await truncate(join(root, 'huge.bin'), snapshotLimits.bytes + 1);
  assert.throws(() => new AstroCatalogue({ root }).list(), /too large/);
});

test('a build whose last checks finish after the deadline is refused', async () => {
  let checked = false;
  await assert.rejects(new AstroCatalogue({ runBuild: async ({ root, deadline }) => {
    await runAstroBuild({ root });
    const path = join(root, 'dist/index.html');
    // A large but valid page makes the HTML checks after the build outlast the remaining 30 ms.
    await writeFile(path, (await readFile(path, 'utf8')).replace('</main>', `<p>${'безопасный текст '.repeat(80000)}</p></main>`));
    await new Promise(resolve => setTimeout(resolve, deadline - Date.now() - 30));
    checked = true;
  } }).build(fixture(), { deadline: Date.now() + 8000 }), error => error.code === 'invalid_input' && /deadline/.test(error.message));
  assert.ok(checked, 'the build itself finished inside the budget');
});

test('trusted footer links are allowed only as the listed a href', () => {
  const links = ['https://revrs.ai/legal', 'mailto:hello@revrs.ai'];
  checkHtml({ 'index.html': Buffer.from('<h1>Safe</h1><a href="https://revrs.ai/legal">Legal</a><a href="mailto:hello@revrs.ai">Mail</a>') }, { links });
  for (const html of [
    '<a href="https://revrs.ai/other">Other</a>',
    '<img src="https://revrs.ai/legal" alt="">',
    '<link rel="stylesheet" href="https://revrs.ai/legal">',
  ]) assert.throws(() => checkHtml({ 'index.html': Buffer.from('<h1>Safe</h1>' + html) }, { links }), error => error.code === 'invalid_input', html);
});
