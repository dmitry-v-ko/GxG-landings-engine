import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'parse5';
import { ajv, invalid, validate, profileSchema } from '../../../catalogue/checks/schema.mjs';
import { checkTheme, assetBytes, themeCss } from '../../../catalogue/checks/theme.mjs';
import { checkPage } from '../../../catalogue/checks/page.mjs';
import { checkVariant, checkCss } from '../../../catalogue/checks/variant.mjs';
import { runAstroBuild } from './runner.mjs';

const defaultRoot = fileURLToPath(new URL('../../../catalogue/', import.meta.url));
const modules = fileURLToPath(new URL('../../../node_modules', import.meta.url));
const manifestValidator = ajv.compile({
  type: 'object', additionalProperties: false,
  required: ['id', 'type', 'description', 'media_kinds', 'shown_fields', 'options', 'h1_count', 'source'],
  properties: {
    id: { type: 'string' }, type: { type: 'string' }, description: { type: 'string', minLength: 1 },
    media_kinds: { type: 'array', uniqueItems: true, items: { enum: ['screen', 'wide', 'square', 'video'] } },
    shown_fields: { type: 'array', uniqueItems: true, items: { type: 'string' } },
    options: { type: 'object' }, h1_count: { enum: [0, 1] },
    source: {
      type: 'object', additionalProperties: false,
      required: ['url', 'date', 'author', 'licence_status', 'licence', 'strength', 'breakdown'],
      properties: {
        url: { type: 'string', pattern: '^https://[^\\s]+$' }, date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        author: { type: 'string', minLength: 1 }, licence_status: { enum: ['allowed', 'rebuilt'] },
        licence: { type: 'string', minLength: 1 }, strength: { type: 'string', minLength: 1 }, breakdown: { type: 'string', minLength: 1 },
      },
    },
  },
});

function snapshot(root) {
  const files = {};
  function walk(path = '') {
    for (const entry of readdirSync(join(root, path)).sort()) {
      const relative = path ? `${path}/${entry}` : entry;
      const stat = lstatSync(join(root, relative));
      if (stat.isSymbolicLink()) invalid(relative, 'catalogue symlinks are forbidden');
      if (stat.isDirectory()) walk(relative);
      else if (stat.isFile()) files[relative] = readFileSync(join(root, relative));
      else invalid(relative, 'unsupported catalogue file');
    }
  }
  walk();
  return files;
}

function catalogueData(files) {
  const blocks = [];
  for (const path of Object.keys(files).filter(path => /^src\/sections\/[^/]+\/schema\.json$/.test(path))) {
    const type = path.split('/')[2];
    const content_schema = JSON.parse(files[path]);
    const variants = [];
    for (const manifestPath of Object.keys(files).filter(p => p.startsWith(`src/sections/${type}/variants/`) && p.endsWith('/manifest.json'))) {
      const id = manifestPath.split('/')[4];
      const manifest = JSON.parse(files[manifestPath]);
      validate(manifestValidator, manifest, `${type}/${id}/manifest`);
      if (manifest.id !== id || manifest.type !== type) invalid(`${type}/${id}`, 'manifest identity differs from its path');
      if (!files[manifestPath.replace('manifest.json', 'index.astro')]) invalid(`${type}/${id}`, 'missing index.astro');
      for (const field of manifest.shown_fields) if (!Object.hasOwn(content_schema.properties, field)) invalid(`${type}/${id}`, `shown field ${field} is absent from the type schema`);
      for (const field of content_schema.required) if (!manifest.shown_fields.includes(field)) invalid(`${type}/${id}`, `required field ${field} is not shown`);
      if (manifest.options.type !== 'object' || manifest.options.additionalProperties !== false) invalid(`${type}/${id}`, 'options must be a closed object schema');
      ajv.compile(manifest.options);
      variants.push(manifest);
    }
    if (!variants.length) invalid(type, 'type requires a variant');
    blocks.push({ type, content_schema, variants });
  }
  if (!blocks.length) invalid('catalogue', 'no section types');
  const hash = createHash('sha256');
  for (const [path, bytes] of Object.entries(files)) hash.update(path).update('\0').update(bytes).update('\0');
  hash.update(JSON.stringify(profileSchema.properties.tokens));
  return { version: hash.digest('hex'), layouts: [{ id: 'landing', sections_required: ['hero', 'lead'], sections_optional: ['faq'] }], blocks };
}

async function checkSources(files) {
  for (const [path, bytes] of Object.entries(files)) {
    if (path.startsWith('src/sections/') && path.endsWith('index.astro')) {
      const parts = path.split('/');
      if (!files[path.replace('index.astro', 'manifest.json')]) invalid(`${parts[2]}/${parts[4]}`, 'missing source manifest');
      await checkVariant({ source: bytes.toString(), id: `${parts[2]}/${parts[4]}`, filename: path });
    } else if (path.startsWith('src/primitives/') && path.endsWith('.astro')) {
      await checkVariant({ source: bytes.toString(), id: path, filename: path, primitive: true });
    } else if (path.endsWith('.css')) checkCss(bytes.toString(), path);
  }
}

function prepareAssets(tokens, assets) {
  const ids = new Set();
  for (const image of assets.images ?? []) {
    if (ids.has(image.id)) invalid('assets/images', `duplicate image id ${image.id}`);
    ids.add(image.id);
    if ((image.kind === 'video') !== /\.(mp4|webm)$/.test(image.path)) invalid(`assets/images/${image.id}`, 'media kind does not match file extension');
  }
  const files = {};
  function add(path, field) { files[path] = assetBytes(assets, path, field); }
  for (const image of assets.images ?? []) add(image.path, `assets/images/${image.id}`);
  if (assets.logo) for (const role of ['primary', 'on_dark']) if (assets.logo[role]) add(assets.logo[role], `assets/logo/${role}`);
  for (const font of Object.values(tokens.font)) {
    for (const file of font.files) add(file.path, 'assets/fonts');
    add(font.licence.path, 'assets/fonts/licence');
  }
  const hash = createHash('sha256').update(JSON.stringify(tokens));
  for (const path of Object.keys(files).sort()) hash.update(path).update('\0').update(files[path]);
  const base = `/_assets/${hash.digest('hex')}`;
  return { files, base };
}

async function readOutput(directory, prefix = '') {
  const files = {};
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) Object.assign(files, await readOutput(directory, `${path}/`));
    else if (entry.isFile()) files[path] = await readFile(join(directory, path));
    else invalid(path, 'unsupported output file');
  }
  return files;
}

function escapePlainText(html) {
  const edits = [];
  function escape(location, attribute) {
    if (!location) return;
    const original = html.slice(location.startOffset, location.endOffset);
    let escaped = original.replace(/javascript:/gi, match => match.slice(0, -1) + '&#58;');
    if (attribute) escaped = escaped.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    else escaped = escaped.replaceAll('"', '&quot;');
    if (original !== escaped) edits.push({ ...location, escaped });
  }
  function walk(node) {
    for (const location of Object.values(node.sourceCodeLocation?.attrs ?? {})) escape(location, true);
    if (node.nodeName === '#text') escape(node.sourceCodeLocation, false);
    for (const child of node.childNodes ?? []) walk(child);
  }
  walk(parse(html, { sourceCodeLocationInfo: true }));
  for (const edit of edits.sort((a, b) => b.startOffset - a.startOffset)) html = html.slice(0, edit.startOffset) + edit.escaped + html.slice(edit.endOffset);
  return html;
}

export function checkHtml(files) {
  if (!files['index.html']) invalid('build', 'missing index.html');
  if (Object.keys(files).some(path => /\.(m?js|map)$/.test(path))) invalid('build', 'static output must not contain JavaScript');
  let headings = 0;
  function walk(node) {
    if (node.tagName === 'script') invalid('build/index.html', 'scripts are forbidden before the T6 tracking gate');
    if (node.tagName === 'h1') headings++;
    for (const attribute of node.attrs ?? []) {
      if (/^on/i.test(attribute.name)) invalid('build/index.html', 'unsafe attribute');
      if (['src', 'href', 'action', 'formaction', 'poster', 'srcset', 'xlink:href'].includes(attribute.name) && /^\s*javascript:/i.test(attribute.value)) invalid('build/index.html', 'unsafe URL');
      if (attribute.name === 'action' && attribute.value !== '/api/subscribe') invalid('build/index.html', 'unexpected form endpoint');
      if (['src', 'href'].includes(attribute.name) && !attribute.value.startsWith('#')) {
        if (!attribute.value.startsWith('/') || !files[attribute.value.slice(1)]) invalid('build/index.html', 'reference must name an emitted local file');
      }
    }
    for (const child of node.childNodes ?? []) walk(child);
  }
  walk(parse(files['index.html'].toString()));
  if (headings !== 1) invalid('build/index.html', 'exactly one h1 is required');
}

export class AstroCatalogue {
  constructor({ root = defaultRoot, runBuild = runAstroBuild } = {}) {
    this.root = root instanceof URL ? fileURLToPath(root) : root;
    this.runBuild = runBuild;
  }

  list() { return catalogueData(snapshot(this.root)); }

  validatePage(input) { checkPage(input, this.list().blocks); }

  async build(input) {
    const { page, tokens, assets } = structuredClone(input);
    const sources = snapshot(this.root);
    const catalogue = catalogueData(sources);
    checkPage({ page, assets }, catalogue.blocks);
    checkTheme(tokens, assets);
    const { files: assetFiles, base } = prepareAssets(tokens, assets);
    await checkSources(sources);
    const temporary = await realpath(await mkdtemp(join(tmpdir(), 'astro-catalogue-')));
    try {
      for (const [path, bytes] of Object.entries(sources)) {
        if (!path.startsWith('src/') && path !== 'astro.config.mjs') continue;
        await mkdir(dirname(join(temporary, path)), { recursive: true });
        await writeFile(join(temporary, path), bytes);
      }
      await symlink(modules, join(temporary, 'node_modules'), 'dir');
      for (const [path, bytes] of Object.entries(assetFiles)) {
        const output = join(temporary, 'public', base, path);
        await mkdir(dirname(output), { recursive: true });
        await writeFile(output, bytes);
      }
      await writeFile(join(temporary, 'public', base, 'theme.css'), themeCss(tokens, base));
      const sections = page.sections.map(section => {
        const media = section.content.media && assets.images.find(image => image.id === section.content.media.image);
        return { ...section, media: media ? { ...media, src: `${base}/${media.path}` } : null };
      });
      const logo = assets.logo ? { src: `${base}/${assets.logo.primary}`, alt: assets.logo.alt ?? '' } : null;
      await writeFile(join(temporary, 'src/build-data.json'), JSON.stringify({ page, sections, logo, themeUrl: `${base}/theme.css` }));
      await this.runBuild({ root: temporary });
      const files = await readOutput(join(temporary, 'dist'));
      if (files['index.html']) files['index.html'] = Buffer.from(escapePlainText(files['index.html'].toString()));
      checkHtml(files);
      return files;
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }
}
