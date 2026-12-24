import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanIntake } from '../../intake/scan.mjs';
import { AstroCatalogue, checkHtml, footerLinks } from '../../src/adapters/catalogue/astro-catalogue.mjs';
import { runAstroBuild } from '../../src/adapters/catalogue/runner.mjs';
import { resolveSectionMedia } from '../../src/adapters/catalogue/media.mjs';
import { checkPage } from '../../src/adapters/catalogue/checks/page.mjs';
import { checkTheme, themeCss } from '../../src/adapters/catalogue/checks/theme.mjs';
import { checkVariant } from '../../src/adapters/catalogue/checks/variant.mjs';
import { checkStylesheet } from '../../src/adapters/catalogue/checks/stylesheet.mjs';
import { galleryThemes, sampleSection } from './samples.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const outputMarker = 'GxG catalogue review gallery v1\n';
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

async function write(root, path, bytes) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), bytes);
}

export async function buildGallery({ output = join(repo, 'builds/catalogue-gallery'), root: sourceRoot = repo } = {}) {
  try {
    const info = await lstat(output);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Output is not a gallery output directory');
    if ((await readdir(output)).length) {
      const marker = await readFile(join(output, '.catalogue-gallery'), 'utf8').catch(() => null);
      if (marker !== outputMarker) throw new Error('Output is not a gallery output directory; choose an empty directory');
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const entries = await scanIntake({ root: sourceRoot });
  const productionBlocks = new AstroCatalogue({ root: join(sourceRoot, 'catalogue') }).list().blocks;
  // Astro imports every variant file it finds, so nothing outside the admitted set may reach a build.
  const admitted = new Set(entries.filter(e => e.production).map(e => e.key));
  for (const type of await readdir(join(sourceRoot, 'catalogue/src/sections'))) {
    const variants = join(sourceRoot, 'catalogue/src/sections', type, 'variants');
    if (!(await lstat(join(sourceRoot, 'catalogue/src/sections', type))).isDirectory()) continue;
    for (const id of await readdir(variants).catch(() => [])) if (!admitted.has(`${type}/${id}`)) throw new Error(`Variant ${type}/${id} has no admitted intake entry`);
  }
  const blocks = structuredClone(productionBlocks);
  // Admission to this separate review build never changes a candidate's licence status.
  for (const entry of entries.filter(e => !e.production)) blocks.find(b => b.type === entry.manifest.type).variants.push(entry.manifest);
  const { themes, assets } = galleryThemes();
  for (const tokens of Object.values(themes)) checkTheme(tokens, assets);
  const cases = [];
  for (const entry of entries) for (const theme of Object.keys(themes)) for (const copy of ['short', 'normal', 'limit']) for (const optional of [false, true]) {
    const section = sampleSection(blocks.find(b => b.type === entry.manifest.type), entry.manifest, copy, optional);
    const hero = sampleSection(blocks.find(b => b.type === 'hero'), blocks.find(b => b.type === 'hero').variants.find(v => v.id === 'center'), 'short', false);
    const lead = sampleSection(blocks.find(b => b.type === 'lead'), blocks.find(b => b.type === 'lead').variants.find(v => v.id === 'form'), 'short', false);
    const sections = entry.manifest.type === 'hero' ? [section, lead] : entry.manifest.type === 'lead' ? [hero, section] : [hero, section, lead];
    const page = { locale: 'ru', seo: { title: entry.key, description: 'Catalogue review fixture' }, sections };
    checkPage({ page, assets }, blocks);
    const id = `${entry.card.id}-${theme}-${copy}-${optional ? 'full' : 'required'}`;
    cases.push({ id, key: entry.key, theme, copy, optional, production: entry.production, path: `${id}/index.html`, title: `${entry.key} · ${theme} · ${copy}`, themeUrl: `/themes/${theme}.css`, sections: sections.map(s => ({ ...s, media: resolveSectionMedia(s, assets, '/assets') })) });
  }
  for (const example of ['reverse', 'reverse-original']) {
  const page = JSON.parse(await readFile(join(sourceRoot, `catalogue/examples/${example}.json`)));
  checkPage({ page, assets }, productionBlocks);
  cases.push({ id: example, key: `${example}/page`, locale: page.locale, theme: 'reverse', copy: 'normal', optional: true, composed: true, production: true, path: `${example}/index.html`, title: page.seo.title, themeUrl: '/themes/reverse.css', footer: page.footer, logo: { src: `/assets/${assets.logo.primary}`, alt: assets.logo.alt }, sections: page.sections.map(section => ({ ...section, options: section.options ?? {}, media: resolveSectionMedia(section, assets, '/assets') })) });
  }
  const temporary = await realpath(await mkdtemp(join(tmpdir(), 'catalogue-gallery-')));
  try {
    // Separate module graphs keep quarantined preview CSS out of composed pages.
    for (const composed of [true, false]) {
      const root = join(temporary, composed ? 'production' : 'review');
      await cp(join(sourceRoot, 'catalogue/src'), join(root, 'src'), { recursive: true });
      await rm(join(root, 'src/pages'), { recursive: true });
      for (const type of await readdir(join(root, 'src/sections'))) await rm(join(root, 'src/sections', type, 'variants'), { recursive: true, force: true });
      for (const path of await readdir(join(root, 'src/primitives'))) {
        if (!path.endsWith('.astro')) throw new Error(`Unexpected primitive ${path}`);
        await checkVariant({ source: await readFile(join(root, 'src/primitives', path), 'utf8'), id: path, primitive: true });
      }
      for (const path of await readdir(join(root, 'src/styles'))) checkStylesheet(await readFile(join(root, 'src/styles', path), 'utf8'), `src/styles/${path}`);
      for (const entry of entries.filter(e => e.production || !composed)) {
        await write(root, `src/sections/${entry.manifest.type}/variants/${entry.manifest.id}/index.astro`, await readFile(entry.component));
      }
      await write(root, 'src/pages/[sample].astro', await readFile(new URL('./preview.astro', import.meta.url)));
      await write(root, 'src/gallery-data.json', JSON.stringify(cases.filter(sample => Boolean(sample.composed) === composed)));
      await cp(join(repo, 'catalogue/astro.config.mjs'), join(root, 'astro.config.mjs'));
      await symlink(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
      for (const [path, bytes] of Object.entries(assets.files)) await write(root, `public/assets/${path}`, bytes);
      for (const [name, tokens] of Object.entries(themes)) await write(root, `public/themes/${name}.css`, themeCss(tokens, '/assets'));
      await runAstroBuild({ root });
      await cp(join(root, 'dist'), join(temporary, 'dist'), { recursive: true });
    }
    const files = {};
    for (const path of await readdir(join(temporary, 'dist'), { recursive: true, withFileTypes: true })) if (path.isFile()) {
      const file = join(path.parentPath, path.name);
      files[file.slice(join(temporary, 'dist').length + 1)] = await readFile(file);
    }
    checkHtml({ ...files, 'index.html': Buffer.from('<h1>Gallery output validation</h1>') }, { links: cases.flatMap(sample => footerLinks(sample.footer)) });
    const cards = entries.map(entry => {
      const previews = cases.filter(c => c.key === entry.key);
      return `<section><h2>${escape(entry.key)}</h2><p>${escape(entry.card.upstream.name)} · <strong>${entry.production ? escape(entry.card.source.licence_status) : 'unclear — review only; production blocked'}</strong></p><p>${escape(entry.manifest.description)}</p><p>Licence: ${escape(entry.card.source.licence)}. Owner review: ${escape(entry.card.review.status)}.</p><details><summary>Source and breakdown</summary><p>Evidence: ${escape(entry.card.source.url)}</p><p>Commit: ${escape(entry.card.upstream.commit ?? 'unidentified')}</p>${Object.entries(entry.card.breakdown).map(([key, value]) => `<p><strong>${escape(key)}:</strong> ${escape(value)}</p>`).join('')}</details>${Object.keys(themes).map(theme => {
        const normal = previews.find(c => c.theme === theme && c.copy === 'normal' && c.optional);
        return `<h3>${escape(theme)} theme</h3><iframe title="${escape(entry.key)} ${theme} normal preview" src="/${normal.path}" loading="lazy" sandbox="allow-same-origin"></iframe><ul>${previews.filter(c => c.theme === theme).map(c => `<li><a href="/${c.path}">${c.copy} text · ${c.optional ? 'all fields' : 'required fields'}</a></li>`).join('')}</ul>`;
      }).join('')}</section>`;
    }).join('');
    const index = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Catalogue review gallery</title><style>body{margin:0 auto;padding:1rem;max-width:80rem;font:1rem/1.6 system-ui;color:#161616;background:#fff;overflow-wrap:anywhere}section{border-top:1px solid #767676;padding-block:2rem}iframe{display:block;width:100%;height:40rem;box-sizing:border-box;border:1px solid #767676}a{color:#1544bb}a:focus-visible,summary:focus-visible{outline:2px solid #1544bb;outline-offset:2px}summary{cursor:pointer}</style></head><body><main><h1>Catalogue review gallery</h1><p><a href="/reverse/">Open the assembled ReVerse landing — Design C</a></p><p><a href="/reverse-original/">Open the ReVerse original-site reproduction (all ten sections)</a></p><p>All ${entries.length} variants, generated from their manifests. Review fixtures, not client content. Check at 375, 768 and 1280 pixels; ReVerse uses the pinned v1 profile tokens; Ember is the alternate token set.</p><p>Quarantined candidates stay outside the production catalogue. This gallery must never be deployed as a landing build.</p>${cards}</main></body></html>`;
    await write(temporary, 'dist/index.html', index);
    await write(temporary, 'dist/cases.json', JSON.stringify(cases, null, 2));
    // The ownership check above permits replacement without retaining removed candidates.
    await rm(output, { recursive: true, force: true });
    await mkdir(output, { recursive: true });
    await cp(join(temporary, 'dist'), output, { recursive: true });
    await writeFile(join(output, '.catalogue-gallery'), outputMarker);
    return { entries, cases, output };
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await buildGallery({ output: process.argv[2] ? resolve(process.argv[2]) : undefined });
  console.log(`Gallery: ${result.output} (${result.entries.length} variants, ${result.cases.length} previews).`);
}
