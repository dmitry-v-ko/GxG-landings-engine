import { readdirSync, lstatSync, openSync, fstatSync, readSync, closeSync, constants } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'parse5';
import { parse as parseCss, walk as walkCss } from 'css-tree';
import { ajv, invalid, validate, profileSchema } from './checks/schema.mjs';
import { checkTheme, assetBytes, themeCss } from './checks/theme.mjs';
import { resolveSectionMedia } from './media.mjs';
import { checkPage } from './checks/page.mjs';
import { checkVariant } from './checks/variant.mjs';
import { checkStylesheet } from './checks/stylesheet.mjs';
import { runAstroBuild } from './runner.mjs';
import { faviconAssets } from '../../favicon.mjs';
import { assertCatalogueTracking } from '../posthog/assert-tracking.mjs';
import { trackingAttributes, trackingScript, trackingPath, isTrackingScript, EU_HOST, configuredSecretValues, assertNoSecrets } from '../posthog/tracking.mjs';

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

// One descriptor, at most `size` bytes read: a file that is not the regular file of that size is refused.
function readAtMost(path, size, field) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size !== size) invalid(field, 'catalogue file changed while read');
    const bytes = Buffer.alloc(size + 1);
    if (readSync(fd, bytes, 0, size + 1, 0) !== size) invalid(field, 'catalogue file changed while read');
    return bytes.subarray(0, size);
  } finally { closeSync(fd); }
}

export const snapshotLimits = { files: 500, bytes: 16 * 1024 * 1024 };

function snapshot(root) {
  const files = {};
  let count = 0, total = 0;
  function walk(path = '') {
    for (const entry of readdirSync(join(root, path)).sort()) {
      const relative = path ? `${path}/${entry}` : entry;
      const stat = lstatSync(join(root, relative));
      if (++count > snapshotLimits.files) invalid('catalogue', 'too many catalogue files');
      if (stat.isSymbolicLink()) invalid(relative, 'catalogue symlinks are forbidden');
      if (stat.isDirectory()) walk(relative);
      else if (stat.isFile()) {
        // Sizes are checked before anything is read into memory.
        if ((total += stat.size) > snapshotLimits.bytes) invalid('catalogue', 'catalogue is too large');
        files[relative] = readAtMost(join(root, relative), stat.size, relative);
      }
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
  return { version: hash.digest('hex'), layouts: [{ id: 'landing', sections_required: ['hero', 'lead'], sections_optional: blocks.map(block => block.type).filter(type => !['hero', 'lead'].includes(type)).sort() }], blocks };
}

async function checkSources(files) {
  for (const [path, bytes] of Object.entries(files)) {
    if (path.startsWith('src/sections/') && path.endsWith('index.astro')) {
      const parts = path.split('/');
      if (!files[path.replace('index.astro', 'manifest.json')]) invalid(`${parts[2]}/${parts[4]}`, 'missing source manifest');
      await checkVariant({ source: bytes.toString(), id: `${parts[2]}/${parts[4]}`, filename: path });
    } else if (path.startsWith('src/primitives/') && path.endsWith('.astro')) {
      await checkVariant({ source: bytes.toString(), id: path, filename: path, primitive: true });
    } else if (path.endsWith('.css')) checkStylesheet(bytes.toString(), path);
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

// A build may only return the page and Astro's hashed stylesheets; any other path (platform configuration such as
// vercel.json, an api/ function, scripts) is refused, and engine-written files must come back unchanged.
export function checkOutputPaths(files, own) {
  if (!Object.hasOwn(files, 'index.html')) invalid('catalogue/output', 'missing index.html');
  for (const [path, bytes] of Object.entries(files)) {
    if (path === 'index.html' || /^_astro\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{8}\.css$/.test(path)) continue;
    if (!Object.hasOwn(own, path)) invalid(`catalogue/output/${path}`, 'the build may not add this file');
    if (!Buffer.from(bytes).equals(own[path])) invalid(`catalogue/output/${path}`, 'the build changed an engine file');
  }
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
    if (node.content) walk(node.content);
  }
  walk(parse(html, { sourceCodeLocationInfo: true }));
  for (const edit of edits.sort((a, b) => b.startOffset - a.startOffset)) html = html.slice(0, edit.startOffset) + edit.escaped + html.slice(edit.endOffset);
  return html;
}

// links: the footer's trusted profile links (https pages and mailto), allowed only as an a href.
export const footerLinks = footer => footer ? [footer.contact_href, ...footer.columns.flatMap(column => column.links ?? []).map(link => link.href)].filter(Boolean) : [];

export function checkHtml(files, { posthogHost, tracking = false, links = [] } = {}) {
  const allowedLinks = new Set(links);
  if (!files['index.html']) invalid('build', 'missing index.html');
  for (const [path, bytes] of Object.entries(files)) if (/\.(m?js|map)$/i.test(path) &&
    !(tracking && path === trackingPath.slice(1) && Buffer.from(bytes).equals(trackingScript)))
    invalid('build', 'static output must not contain JavaScript other than the trusted tracker');
  let trackingOrigin;
  if (posthogHost !== undefined) {
    if (posthogHost !== EU_HOST) invalid('build', 'PostHog host must be the EU capture origin');
    let host;
    try { host = new URL(posthogHost); } catch { invalid('build', 'invalid PostHog host'); }
    if (host.protocol !== 'https:' || host.username || host.password || host.search || host.hash || host.pathname !== '/') invalid('build', 'PostHog host must be an HTTPS origin');
    trackingOrigin = host.origin;
  }
  function checkUrl(value, field) {
    if (value.startsWith('#')) return;
    let url;
    const localOrigin = 'https://catalogue.invalid';
    try { url = new URL(value, localOrigin); } catch { invalid(field, 'unsafe URL'); }
    if (url.username || url.password) invalid(field, 'URL credentials are forbidden');
    if (url.origin !== localOrigin) {
      if (trackingOrigin && url.origin === trackingOrigin) return;
      invalid(field, 'external URL is forbidden');
    }
    if (!value.startsWith('/') || value.startsWith('//') || !Object.hasOwn(files, url.pathname.slice(1))) invalid(field, 'reference must name an emitted local file');
  }
  function checkOutputCss(source, field, context = 'stylesheet') {
    let ast;
    try { ast = parseCss(source, { context, parseCustomProperty: true }); } catch { invalid(field, 'invalid output CSS'); }
    walkCss(ast, node => {
      // Fail closed on opaque syntax and alternate resource-loading forms.
      if (node.type === 'Raw' || (node.type === 'Atrule' && (node.name.toLowerCase() === 'import' || node.name.includes('\\'))) ||
          (node.type === 'Function' && (['image-set', '-webkit-image-set', 'src'].includes(node.name.toLowerCase()) || node.name.includes('\\')))) invalid(field, 'unsupported output CSS resource syntax');
      if (node.type === 'Url') checkUrl(node.value, field);
    });
  }
  const urlAttributes = new Set(['src', 'href', 'poster', 'background', 'data', 'cite', 'longdesc', 'manifest', 'codebase']);
  const cssAttributes = new Set(['fill', 'stroke', 'filter', 'clip-path', 'mask', 'cursor', 'marker', 'marker-start', 'marker-mid', 'marker-end']);
  for (const [path, bytes] of Object.entries(files)) {
    const field = `build/${path}`;
    if (/\.css$/i.test(path)) checkOutputCss(bytes.toString(), field);
    if (!/\.html$/i.test(path)) continue;
    let headings = 0;
    let scripts = 0;
    function walk(node, inert = false) {
      if (node.tagName === 'script') {
        if (!tracking || inert || !isTrackingScript(node)) invalid(field, 'unsafe output script');
        scripts++;
      }
      if (['noscript', 'base', 'iframe', 'object', 'embed'].includes(node.tagName)) invalid(field, `unsafe output element ${node.tagName}`);
      if (node.tagName === 'h1' && !inert) headings++;
      const attrs = node.attrs ?? [];
      if (node.tagName === 'meta' && attrs.some(attribute => attribute.name === 'http-equiv' && attribute.value.trim().toLowerCase() === 'refresh')) invalid(field, 'meta refresh is forbidden');
      for (const attribute of attrs) {
        if (/^on/i.test(attribute.name) || attribute.name === 'srcdoc') invalid(field, 'unsafe attribute');
        if (['action', 'formaction'].includes(attribute.name) && attribute.value !== '/api/subscribe') invalid(field, 'unexpected form endpoint');
        if (urlAttributes.has(attribute.name) && !(node.tagName === 'a' && attribute.name === 'href' && allowedLinks.has(attribute.value))) checkUrl(attribute.value, field);
        if (attribute.name === 'ping') for (const value of attribute.value.trim().split(/\s+/)) checkUrl(value, field);
        if (['srcset', 'imagesrcset'].includes(attribute.name)) for (const candidate of attribute.value.split(',')) checkUrl(candidate.trim().split(/\s+/)[0], field);
        if (attribute.name === 'style') checkOutputCss(attribute.value, field, 'declarationList');
        if (cssAttributes.has(attribute.name)) checkOutputCss(attribute.value, field, 'value');
      }
      if (node.tagName === 'style') checkOutputCss((node.childNodes ?? []).map(child => child.value ?? '').join(''), field);
      for (const child of node.childNodes ?? []) walk(child, inert);
      if (node.content) walk(node.content, true);
    }
    walk(parse(bytes.toString()));
    if (headings !== 1) invalid(field, 'exactly one h1 is required');
    if (tracking && scripts !== 1) invalid(field, 'exactly one tracking script is required');
  }
}

export class AstroCatalogue {
  // budgetMs: one end-to-end deadline per publication (all its builds), covering preparation, the builds and reading
  // their output; the engine sets it for the container builder.
  constructor({ root = defaultRoot, runBuild = runAstroBuild, env = process.env, secretValues = [], budgetMs } = {}) {
    this.budgetMs = budgetMs;
    this.root = root instanceof URL ? fileURLToPath(root) : root;
    this.runBuild = runBuild;
    this.env = env;
    this.secretValues = secretValues;
  }

  list() { return catalogueData(snapshot(this.root)); }

  validatePage(input) { checkPage(input, this.list().blocks); }

  async build(input, { deadline = this.budgetMs ? Date.now() + this.budgetMs : Infinity } = {}) {
    const secrets = configuredSecretValues(this.env, this.secretValues);
    try { return await this.#buildTracked(input, secrets, deadline); }
    catch (error) {
      assertNoSecrets({ error: Buffer.from(String(error?.message ?? error) + JSON.stringify(error)) }, secrets);
      throw error;
    }
  }

  async #buildTracked(input, secrets, deadline) {
    const check = () => { if (Date.now() > deadline) invalid('catalogue/build', 'build deadline exceeded'); };
    check();
    const { page, tokens, assets } = structuredClone(input);
    assertNoSecrets({ input: Buffer.from(JSON.stringify(input)) }, secrets);
    const sources = snapshot(this.root);
    const catalogue = catalogueData(sources);
    checkPage({ page, assets }, catalogue.blocks);
    const attributes = trackingAttributes(input.tracking, page);
    checkTheme(tokens, assets);
    const { files: assetFiles, base } = prepareAssets(tokens, assets);
    await checkSources(sources);
    check();
    const temporary = await realpath(await mkdtemp(join(tmpdir(), 'astro-catalogue-')));
    try {
      for (const [path, bytes] of Object.entries(sources)) {
        if (!path.startsWith('src/') && path !== 'astro.config.mjs') continue;
        await mkdir(dirname(join(temporary, path)), { recursive: true });
        await writeFile(join(temporary, path), bytes);
      }
      await symlink(modules, join(temporary, 'node_modules'), 'dir');
      // Every static file except the page and its stylesheets comes from the engine, never from the build.
      const own = { [`${base.slice(1)}/theme.css`]: Buffer.from(themeCss(tokens, base)), [trackingPath.slice(1)]: Buffer.from(trackingScript) };
      for (const [path, bytes] of Object.entries(assetFiles)) own[`${base.slice(1)}/${path}`] = Buffer.from(bytes);
      // Favicons are content-addressed per file, the same URLs the operator refresh writes into live pages.
      let favicon;
      try { favicon = await faviconAssets(assets.favicon, path => assetBytes(assets, path, 'assets/favicon')); }
      catch (error) { invalid('assets/favicon', error.message); }
      Object.assign(own, favicon.files);
      for (const [path, bytes] of Object.entries(own)) {
        await mkdir(dirname(join(temporary, 'public', path)), { recursive: true });
        await writeFile(join(temporary, 'public', path), bytes);
      }
      const sections = page.sections.map(section => ({ ...section, media: resolveSectionMedia(section, assets, base) }));
      const logo = assets.logo ? { src: `${base}/${assets.logo.primary}`, alt: assets.logo.alt ?? '' } : null;
      const footer = page.footer ?? assets.footer;
      await writeFile(join(temporary, 'src/build-data.json'), JSON.stringify({ page: footer ? { ...page, footer } : page, sections, logo, themeUrl: `${base}/theme.css`, favicon: favicon.links, tracking: { attributes, src: trackingPath } }));
      check();
      await this.runBuild({ root: temporary, deadline });
      const files = await readOutput(join(temporary, 'dist'));
      check();
      checkOutputPaths(files, own);
      assertNoSecrets(files, secrets);
      for (const path of Object.keys(files).filter(path => /\.html$/i.test(path))) files[path] = Buffer.from(escapePlainText(files[path].toString()));
      assertNoSecrets(files, secrets);
      checkHtml(files, { posthogHost: input.tracking.host ?? EU_HOST, tracking: true, links: footerLinks(page.footer ?? assets.footer) });
      assertCatalogueTracking(Object.entries(files).filter(([path]) => /\.html$/i.test(path)).map(([path, bytes]) => ({ path, html: bytes.toString() })), { ...input.tracking, page });
      // Last, right before the result is accepted: anything that finishes after the deadline is refused.
      check();
      return files;
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }
}
