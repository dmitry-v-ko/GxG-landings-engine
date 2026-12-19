import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AstroCatalogue } from '../../src/adapters/catalogue/astro-catalogue.mjs';
import { checkTheme, tokenSchema, themeCss } from '../../src/adapters/catalogue/checks/theme.mjs';
import { checkVariant } from '../../src/adapters/catalogue/checks/variant.mjs';
import { fixture } from './fixture.mjs';

const catalogue = new AstroCatalogue();
const root = new URL('../../catalogue/', import.meta.url);
const variantFile = new URL('src/sections/hero/variants/center/index.astro', root);

test('catalogue list exposes the same schemas and manifests as page validation', async () => {
  const list = catalogue.list();
  const expected = await Promise.all((await readdir(new URL('src/sections/', root))).sort().map(async type => ({
    type,
    content_schema: JSON.parse(await readFile(new URL(`src/sections/${type}/schema.json`, root))),
    variants: await Promise.all((await readdir(new URL(`src/sections/${type}/variants/`, root))).sort().map(async variant => JSON.parse(await readFile(new URL(`src/sections/${type}/variants/${variant}/manifest.json`, root))))),
  })));
  assert.match(list.version, /^[a-f0-9]{64}$/);
  assert.deepEqual(list.blocks, expected);
  assert.equal(list.layouts[0].id, 'landing');
  assert.equal(list.blocks.find(b => b.type === 'hero').variants[0].id, 'center');
  assert.equal(list.blocks.find(b => b.type === 'hero').content_schema.additionalProperties, false);
  catalogue.validatePage(fixture());
  list.blocks.length = 0;
  assert.deepEqual(catalogue.list().blocks, expected);
});

test('theme token vocabulary comes directly from client-profile v1', async () => {
  const schema = JSON.parse(await readFile(new URL('../../docs/schemas/client-profile.v1.schema.json', import.meta.url)));
  assert.deepEqual(tokenSchema.properties, schema.properties.tokens.properties);
  const { tokens, assets } = fixture();
  checkTheme(tokens, assets);
});

test('theme rejects local fonts without Cyrillic coverage', async () => {
  const f = fixture();
  f.assets.files['fonts/geist/cyrillic.woff2'] = await readFile(new URL('./fixtures/latin.woff2', import.meta.url));
  assert.throws(() => checkTheme(f.tokens, f.assets), /Cyrillic/);
});

test('every supplied client role becomes a CSS property, including optional roles', () => {
  const { tokens } = fixture();
  tokens.color.glow = '#1544bb88';
  tokens.effects = { glow: 0.2, grain: 0.1 };
  tokens.font.mono = structuredClone(tokens.font.body);
  const css = themeCss(tokens, '/_assets/test');
  for (const [group, values] of Object.entries(tokens)) for (const [role, value] of Object.entries(values)) {
    assert.ok(css.includes(`--${group}-${role.replaceAll('_', '-')}:${group === 'font' ? '"' + value.family + '"' : value};`));
  }
  tokens.font.body.family = 'Font";src:url(https://example.test/x);/*';
  assert.ok(!themeCss(tokens, '/_assets/test').includes('src:url(https:'));
});

const themeCases = [
  ['missing role', f => delete f.tokens.color.text, /tokens.*text/],
  ['unknown role', f => f.tokens.color.custom = '#ffffff', /tokens.*custom/],
  ['CSS injection', f => f.tokens.radius.sm = '1px; color:red', /tokens.*radius/],
  ['insufficient contrast', f => f.tokens.color.text = '#eeeeee', /contrast/],
  ['transparent foreground', f => f.tokens.color.text = '#16161600', /contrast/],
  ['missing font', f => delete f.assets.files['fonts/geist/cyrillic.woff2'], /fonts.*cyrillic/],
  ['bad font', f => f.assets.files['fonts/geist/cyrillic.woff2'] = Buffer.from('not a font'), /font/],
  ['missing licence', f => delete f.assets.files['fonts/geist/OFL.txt'], /licence/],
  ['remote font', f => f.tokens.font.body.files[0].path = 'https://example.test/font.woff2', /tokens.*path/],
];
for (const [name, change, expected] of themeCases) test(`theme rejects ${name}`, () => {
  const f = fixture(); change(f);
  assert.throws(() => checkTheme(f.tokens, f.assets), error => error.code === 'invalid_input' && expected.test(error.message));
});

const pageCases = [
  ['null assets', f => f.assets = null, /assets/],
  ['invalid images metadata', f => f.assets.images = 'not an array', /assets/],
  ['unknown type', f => f.page.sections[0].type = 'imaginary', /sections.*type/],
  ['unknown variant', f => f.page.sections[0].variant = 'imaginary', /sections.*variant/],
  ['unknown content field', f => f.page.sections[0].content.secret = 'hidden', /content.*secret/],
  ['unshown content', f => f.page.sections[0].content.callouts = ['Hidden'], /callouts.*show/],
  ['long text', f => f.page.sections[0].content.title = 'x'.repeat(201), /title/],
  ['missing media id', f => f.page.sections[0].content.media.image = 'missing', /media.*image/],
  ['wrong media kind', f => f.assets.images[0].kind = 'screen', /media.*kind/],
  ['URL instead of image id', f => f.page.sections[0].content.media.image = 'https://example.test/x', /media/],
  ['unknown option', f => f.page.sections[0].options = { custom: true }, /options.*custom/],
  ['invalid option', f => f.page.sections[0].options = { align: 'sideways' }, /options.*align/],
  ['hero not first', f => f.page.sections.reverse(), /hero.*first/],
  ['lead not last', f => f.page.sections.push(structuredClone(f.page.sections[1])), /lead.*last/],
  ['two h1 sections', f => f.page.sections.splice(1, 0, structuredClone(f.page.sections[0])), /one hero|h1/],
  ['missing lead', f => f.page.sections.pop(), /lead/],
  ['unknown page field', f => f.page.script = 'bad', /page.*script/],
  ['bad locale', f => f.page.locale = '" onload="x', /locale/],
  ['unknown action', f => f.page.sections[0].content.buttons[0].action = 'javascript:alert(1)', /action/],
];
for (const [name, change, expected] of pageCases) test(`page rejects ${name}`, () => {
  const f = fixture(); change(f);
  assert.throws(() => catalogue.validatePage(f), error => error.code === 'invalid_input' && expected.test(error.message));
});

const variantCases = [
  ['literal color', s => s + '<style>p{color:red}</style>'],
  ['literal transparent color', s => s + '<style>p{color:transparent}</style>'],
  ['wrong role for color', s => s + '<style>p{color:var(--space-sm)}</style>'],
  ['literal size', s => s + '<style>p{font-size:19px}</style>'],
  ['literal radius', s => s + '<style>p{border-radius:17px}</style>'],
  ['unknown token', s => s + '<style>p{color:var(--made-up)}</style>'],
  ['token fallback', s => s + '<style>p{color:var(--color-text, red)}</style>'],
  ['custom token override', s => s + '<style>p{--color-text:#ffffff}</style>'],
  ['foreign import', s => s.replace('---', '---\nimport bad from "../../../../../../outside.mjs";')],
  ['package import', s => s.replace('---', '---\nimport fs from "node:fs";')],
  ['own script', s => s + '<script>alert(1)</script>'],
  ['external request', s => s.replace('---', '---\nawait fetch("https://example.test");')],
  ['dynamic import', s => s + '{import("node:net")}'],
  ['computed global access', s => s + '{globalThis["fetch"]("https://example.test")}'],
  ['callback scope leak', s => s + '{content.buttons.map(process => null)}{process.env.HOME}'],
  ['callback scope leak within expression', s => s + '{content.buttons.map(process => null) && process.env.HOME}'],
  ['unsafe HTML', s => s + '<div set:html={content.title}></div>'],
  ['template-literal attribute', s => s + '<p class=`${globalThis.fetch("https://example.test")}`></p>'],
  ['literal template attribute', s => s + '<p class=`copy`></p>'],
  ['attribute conditional', s => s + '<p class={content.title ? "a" : "b"}></p>'],
  ['attribute map call', s => s + '<p class={content.buttons.map(button => button.label)}></p>'],
  ['attribute literal expression', s => s + '<p class={"copy"}></p>'],
  ['Fragment unsafe HTML', s => s + '<Fragment set:html={content.title} />'],
  ['Fragment set text', s => s + '<Fragment set:text={content.title} />'],
  ['Fragment unknown set directive', s => s + '<Fragment set:future={content.title} />'],
  ['nested Fragment directive', s => s + '{content.title && <Fragment set:html={content.title} />}'],
  ['inline event', s => s + '<p onclick="alert(1)">bad</p>'],
  ['inline style', s => s + '<p style="color:red">bad</p>'],
  ['remote CSS', s => s + '<style>@import "https://example.test/a.css";</style>'],
  ['CSS request', s => s + '<style>p{background:url(https://example.test/x)}</style>'],
  ['raw h1', s => s + '<h1>Extra</h1>'],
];
for (const [name, change] of variantCases) test(`[AC-26] variant rejects ${name}`, async t => {
  const source = change(await readFile(variantFile, 'utf8'));
  await assert.rejects(checkVariant({ source, id: 'hero/center', filename: variantFile }), error => error.code === 'invalid_input' && /hero\/center/.test(error.message));
  const dir = await mkdtemp(join(tmpdir(), 'catalogue-invalid-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(root, dir, { recursive: true });
  await writeFile(join(dir, 'src/sections/hero/variants/center/index.astro'), source);
  let runs = 0;
  await assert.rejects(new AstroCatalogue({ root: dir, runBuild: async () => { runs++; } }).build(fixture()), error => error.code === 'invalid_input' && /hero\/center/.test(error.message));
  assert.equal(runs, 0);
});

test('[AC-26] missing source card, unclear licence and invalid source code stop before runner', async t => {
  for (const fault of ['missing', 'unclear', 'script']) {
    const dir = await mkdtemp(join(tmpdir(), 'catalogue-check-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await cp(root, dir, { recursive: true });
    const manifestPath = join(dir, 'src/sections/hero/variants/center/manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath));
    if (fault === 'missing') delete manifest.source;
    if (fault === 'unclear') manifest.source.licence_status = 'unclear';
    await writeFile(manifestPath, JSON.stringify(manifest));
    if (fault === 'script') await writeFile(join(dir, 'src/sections/hero/variants/center/index.astro'), '<script>alert(1)</script>');
    let runs = 0;
    const adapter = new AstroCatalogue({ root: dir, runBuild: async () => { runs++; } });
    await assert.rejects(adapter.build(fixture()), /hero\/center/);
    assert.equal(runs, 0);
  }
});
