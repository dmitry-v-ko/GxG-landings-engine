import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sectionsDir = fileURLToPath(new URL('../src/sections/', import.meta.url));
const W = 320;
const PAD = 16;
const DEFAULT_ITEMS = 3;
const MAX_DRAWN_ITEMS = 12;
const text = { title: { perLine: 22, cap: 4, h: 10, gap: 6 }, body: { perLine: 44, cap: 5, h: 5, gap: 5 } };
const mediaShapes = { wide: [288, 140], square: [150, 150], screen: [76, 140], video: [288, 140] };

export const escapeHtml = value => String(value)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

async function readJson(path) { return JSON.parse(await readFile(path, 'utf8')); }

export async function loadCatalogue(dir = sectionsDir) {
  const catalogue = {};
  for (const type of (await readdir(dir, { withFileTypes: true })).filter(d => d.isDirectory())) {
    const root = join(dir, type.name);
    const schema = await readJson(join(root, 'schema.json'));
    const variants = {};
    for (const variant of (await readdir(join(root, 'variants'), { withFileTypes: true }).catch(() => [])).filter(d => d.isDirectory())) {
      const manifest = await readJson(join(root, 'variants', variant.name, 'manifest.json')).catch(() => null);
      if (manifest) variants[manifest.id ?? variant.name] = manifest;
    }
    catalogue[type.name] = { id: type.name, schema, variants };
  }
  return catalogue;
}

const isButtonField = name => /^buttons?$/.test(name);
const isMediaField = (name, spec) => name === 'media' || (spec?.type === 'object' && /media|image/.test(name));
const role = (name, spec) => {
  if (isMediaField(name, spec)) return 'media';
  if (isButtonField(name)) return 'button';
  if (spec?.type === 'array') return 'list';
  if (spec?.type === 'object') return 'group';
  return name === 'title' ? 'title' : 'text';
};
const order = { eyebrow: 0, title: 1, text: 2, group: 3, list: 4, button: 5, media: 6 };

function textLines(kind, value, spec) {
  const { perLine, cap } = text[kind];
  const length = typeof value === 'string' ? value.length : Math.min(spec?.maxLength ?? perLine, perLine * cap);
  return Math.max(1, Math.min(cap, Math.ceil(length / perLine)));
}

function listCount(value, spec, hasContent) {
  if (Array.isArray(value)) return Math.min(value.length, MAX_DRAWN_ITEMS);
  const max = spec?.maxItems ?? Infinity;
  const fallback = spec?.minItems ?? (hasContent ? 0 : DEFAULT_ITEMS);
  return Math.min(fallback, max, MAX_DRAWN_ITEMS);
}

class Canvas {
  constructor() { this.y = PAD; this.parts = []; }
  rect(attrs, shape, field, extra = '') {
    const a = Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ');
    this.parts.push(`<rect ${a} data-shape="${shape}" data-field="${escapeHtml(field)}"${extra}/>`);
  }
  lines(kind, count, field, x = PAD, width = W - 2 * PAD) {
    const { h, gap } = text[kind];
    for (let i = 0; i < count; i++) {
      const w = i === count - 1 && count > 1 ? Math.round(width * 0.6) : width;
      this.rect({ x, y: this.y, width: w, height: h, rx: 2, class: kind === 'title' ? 't' : 'b' }, kind === 'title' ? 'title-line' : 'text-line', field);
      this.y += h + gap;
    }
    this.y += 4;
  }
}

function drawMedia(canvas, field, kinds) {
  const kind = kinds.find(k => mediaShapes[k]) ?? 'wide';
  const [w, h] = mediaShapes[kind];
  const x = Math.round((W - w) / 2);
  canvas.rect({ x, y: canvas.y, width: w, height: h, rx: kind === 'screen' ? 12 : 4, class: 'm' }, 'media', field, ` data-kind="${kind}"`);
  if (kind === 'video') canvas.parts.push(`<path d="M${W / 2 - 10} ${canvas.y + h / 2 - 12}l24 12-24 12z" class="p"/>`);
  canvas.y += h + 10;
}

function drawList(canvas, field, spec, value, hasContent) {
  const n = listCount(value, spec, hasContent);
  const objects = spec?.items?.type === 'object';
  const gap = 8;
  if (objects) {
    const cols = n > 3 ? 2 : 1;
    const cw = (W - 2 * PAD - gap * (cols - 1)) / cols;
    const ch = 42;
    for (let i = 0; i < n; i++) {
      const x = PAD + (i % cols) * (cw + gap);
      const y = canvas.y + Math.floor(i / cols) * (ch + gap);
      canvas.rect({ x, y, width: cw, height: ch, rx: 6, class: 'c' }, 'card', field, ` data-item-of="${escapeHtml(field)}"`);
      canvas.parts.push(`<rect x="${x + 8}" y="${y + 9}" width="${cw * 0.6}" height="6" rx="2" class="t"/><rect x="${x + 8}" y="${y + 22}" width="${cw - 16}" height="4" rx="2" class="b"/>`);
    }
    canvas.y += Math.ceil(n / cols) * (ch + gap) + 4;
  } else {
    for (let i = 0; i < n; i++) {
      const lineCount = typeof value?.[i] === 'string' ? textLines('body', value[i], spec?.items) : 1;
      canvas.rect({ x: PAD, y: canvas.y, width: 8, height: 8, rx: 4, class: 'a' }, 'item', field, ` data-item-of="${escapeHtml(field)}"`);
      canvas.lines('body', lineCount, field, PAD + 16, W - 2 * PAD - 16);
      canvas.y -= 4;
    }
    canvas.y += 6;
  }
}

function drawButtons(canvas, field, spec, value, hasContent) {
  const n = spec?.type === 'array' ? listCount(value, spec, hasContent) : (value !== undefined || !hasContent ? 1 : 0);
  if (!n) return;
  const bw = 96;
  let x = Math.round((W - (n * bw + (n - 1) * 8)) / 2);
  for (let i = 0; i < n; i++, x += bw + 8) canvas.rect({ x, y: canvas.y, width: bw, height: 24, rx: 12, class: i ? 'o' : 'a' }, 'button', field, ` data-item-of="${escapeHtml(field)}"`);
  canvas.y += 34;
}

function drawFields(canvas, fields, properties, content, kinds, prefix = '') {
  const hasContent = content !== undefined;
  const sorted = fields.map((name, i) => ({ name, i, spec: properties?.[name], r: role(name, properties?.[name]) }))
    .map(f => ({ ...f, rank: f.name === 'eyebrow' ? order.eyebrow : order[f.r] }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i);
  for (const { name: key, spec, r } of sorted) {
    const value = content?.[key];
    const name = prefix + key;
    const present = value !== undefined;
    if (r === 'media') { if (present || !hasContent) drawMedia(canvas, name, kinds); continue; }
    if (r === 'button') { drawButtons(canvas, name, spec, value, hasContent); continue; }
    if (r === 'list') { drawList(canvas, name, spec, value, hasContent); continue; }
    if (hasContent && !present) continue;
    if (r === 'group') {
      const top = canvas.y;
      canvas.y += 10;
      const inner = Object.keys(spec?.properties ?? {});
      drawFields(canvas, inner, spec?.properties, hasContent ? value : undefined, kinds, name + '.');
      canvas.parts.push(`<rect x="${PAD - 6}" y="${top}" width="${W - 2 * PAD + 12}" height="${canvas.y - top}" rx="8" class="g" data-shape="group" data-field="${escapeHtml(name)}"/>`);
      canvas.y += 8;
      continue;
    }
    if (key === 'eyebrow') { canvas.rect({ x: PAD, y: canvas.y, width: 72, height: 5, rx: 2, class: 'a' }, 'text-line', name); canvas.y += 13; continue; }
    const kind = r === 'title' && !prefix ? 'title' : 'body';
    canvas.lines(kind, textLines(kind, value, spec), name);
  }
}

export function thumbnail({ schema, manifest, content }) {
  const canvas = new Canvas();
  drawFields(canvas, manifest.shown_fields ?? Object.keys(schema?.properties ?? {}), schema?.properties, content, manifest.media_kinds ?? []);
  const h = Math.max(canvas.y + PAD - 4, 40);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${h}" width="${W}" height="${h}" class="thumb" aria-hidden="true" focusable="false">${canvas.parts.join('')}</svg>`;
}

export function placeholder(type, variant) {
  const label = `неизвестный блок: ${type}/${variant}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} 80" width="${W}" height="80" class="thumb" role="img" aria-label="${escapeHtml(label)}"><rect x="8" y="8" width="${W - 16}" height="64" rx="8" class="u" data-shape="placeholder"/><text x="${W / 2}" y="45" text-anchor="middle" class="ut">${escapeHtml(label)}</text></svg>`;
}
