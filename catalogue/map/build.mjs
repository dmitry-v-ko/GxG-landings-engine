#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeHtml as e, loadCatalogue, placeholder, thumbnail } from './thumbnail.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));

function limitOf(spec) {
  if (!spec) return '';
  if (spec.type === 'string' && spec.maxLength !== undefined) return `≤ ${spec.maxLength} символов`;
  if (spec.type === 'array' && spec.maxItems !== undefined) return spec.minItems !== undefined ? `от ${spec.minItems} до ${spec.maxItems} элементов` : `≤ ${spec.maxItems} элементов`;
  if (spec.type === 'array' && spec.minItems !== undefined) return `не меньше ${spec.minItems} элементов`;
  return '';
}

function describe(value) {
  if (value === null || typeof value !== 'object') return `<p class="val">${e(value)}</p>`;
  if (Array.isArray(value)) {
    return `<p class="count">элементов: ${value.length}</p><ol>${value.map(item => `<li>${describe(item)}</li>`).join('')}</ol>`;
  }
  const entries = Object.entries(value);
  if (!entries.length) return '<p class="val">нет</p>';
  return `<dl class="obj">${entries.map(([k, v]) => `<dt>${e(k)}</dt><dd>${describe(v)}</dd>`).join('')}</dl>`;
}

function details(section, index, block) {
  const content = section.content && typeof section.content === 'object' ? section.content : {};
  const properties = block?.schema.properties ?? {};
  const fields = Object.entries(content).map(([name, value]) => {
    const limit = block ? limitOf(properties[name]) : '';
    return `<div class="field"><dt>${e(name)}</dt><dd>${describe(value)}${limit ? `<p class="limit">лимит: ${e(limit)}</p>` : ''}</dd></div>`;
  }).join('');
  const options = section.options && typeof section.options === 'object' && Object.keys(section.options).length ? describe(section.options) : '<p class="val">нет</p>';
  const status = block ? '' : '<p class="warn">Этого блока нет в каталоге: миниатюра — заглушка, лимиты неизвестны.</p>';
  return `<template id="detail-${index}"><h2 class="sheet-title">Блок ${index}: ${e(section.type)} / ${e(section.variant)}</h2>${status}<dl class="meta"><div class="field"><dt>тип</dt><dd>${e(section.type)}</dd></div><div class="field"><dt>вариант</dt><dd>${e(section.variant)}</dd></div></dl><h3>Содержимое</h3><dl class="fields">${fields || '<div class="field"><dd>пусто</dd></div>'}</dl><h3>Настройки</h3>${options}</template>`;
}

const css = `:root{color-scheme:light;--bg:#f4f4f2;--card:#fff;--ink:#1b1b1b;--muted:#666;--line:#d9d9d4;--t:#2b2b2b;--b:#b9b9b2;--a:#3355cc;--m:#e3e6ee}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:520px;margin:0 auto;padding:16px}h1{font-size:20px;margin:4px 0 2px}.sub{color:var(--muted);margin:0 0 16px;font-size:13px}
ol.blocks{list-style:none;margin:0;padding:0;display:grid;gap:12px}
.block{display:block;width:100%;text-align:left;font:inherit;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:10px;cursor:pointer;-webkit-tap-highlight-color:transparent}
.block:focus-visible{outline:3px solid var(--a);outline-offset:2px}
.head{display:flex;gap:8px;align-items:baseline;margin-bottom:8px;flex-wrap:wrap}.num{font-weight:700;min-width:1.6em}.type{font-weight:600}.variant{color:var(--muted)}
.thumb{display:block;width:100%;max-width:320px;height:auto;margin:0 auto}
.thumb .t{fill:var(--t)}.thumb .b{fill:var(--b)}.thumb .a{fill:var(--a)}.thumb .o{fill:none;stroke:var(--a);stroke-width:1.5}.thumb .m{fill:var(--m);stroke:var(--b)}.thumb .p{fill:var(--b)}
.thumb .c{fill:#fafaf8;stroke:var(--line)}.thumb .g{fill:none;stroke:var(--b);stroke-dasharray:4 3}.thumb .u{fill:#fff6e5;stroke:#c98a00;stroke-dasharray:6 4}.thumb .ut{font:13px system-ui,sans-serif;fill:#7a5300}
dialog{border:0;padding:0;margin:auto 0 0;width:100%;max-width:100%;max-height:85vh;border-radius:16px 16px 0 0;background:var(--card);color:var(--ink);overflow:auto}
dialog::backdrop{background:rgba(0,0,0,.45)}
.sheet-body{padding:16px 16px 24px;overflow-wrap:anywhere}.bar{display:flex;justify-content:flex-end;position:sticky;top:0;background:var(--card);padding-top:4px}
[data-close]{font:inherit;border:1px solid var(--line);background:var(--card);border-radius:20px;padding:6px 14px;cursor:pointer}
.sheet-title{font-size:18px;margin:0 0 8px}h3{font-size:14px;margin:16px 0 6px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
dl{margin:0}.field{padding:6px 0;border-top:1px solid var(--line)}dt{font-weight:600;font-family:ui-monospace,Menlo,monospace;font-size:13px}dd{margin:2px 0 0}
.val{margin:0;white-space:pre-wrap}.count{margin:0;font-weight:600}.limit{margin:2px 0 0;color:var(--muted);font-size:13px}.warn{color:#7a5300}
dd ol{margin:4px 0 0;padding-left:20px}.obj dt{font-weight:500;color:var(--muted)}
@media (min-width:700px){dialog{margin:auto;max-width:560px;border-radius:16px}}`;

const script = `const d=document.querySelector('dialog'),body=d.querySelector('.content');
document.querySelectorAll('.block').forEach(b=>b.addEventListener('click',()=>{body.replaceChildren(document.getElementById('detail-'+b.dataset.index).content.cloneNode(true));d.showModal();}));
d.querySelector('[data-close]').addEventListener('click',()=>d.close());
d.addEventListener('click',ev=>{if(ev.target===d)d.close();});`;

export function renderMap(page, { name, catalogue }) {
  const title = typeof page.seo?.title === 'string' && page.seo.title.trim() ? page.seo.title : name;
  const blocks = page.sections.map((raw, i) => {
    const section = raw && typeof raw === 'object' ? raw : {};
    const index = i + 1;
    const type = String(section.type ?? '?');
    const variant = String(section.variant ?? '?');
    const def = catalogue[type];
    const manifest = def?.variants[variant];
    const block = manifest ? { schema: def.schema, manifest } : null;
    const svg = block ? thumbnail({ schema: def.schema, manifest, content: section.content }) : placeholder(type, variant);
    const item = `<li><button class="block" data-index="${index}" type="button" data-type="${e(type)}" data-variant="${e(variant)}" aria-haspopup="dialog" aria-label="Блок ${index}: ${e(type)} / ${e(variant)}, подробнее"><span class="head"><span class="num">${index}</span><span class="type">${e(type)}</span><span class="variant">${e(variant)}</span></span>${svg}</button></li>`;
    return { item, detail: details({ ...section, type, variant }, index, block) };
  });
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Карта лендинга · ${e(name)}</title><style>${css}</style></head><body><main><h1>${e(title)}</h1><p class="sub">Карта лендинга · блоков: ${blocks.length} · нажмите на блок, чтобы увидеть подробности</p><ol class="blocks">${blocks.map(b => b.item).join('')}</ol></main>${blocks.map(b => b.detail).join('')}<dialog aria-label="Подробности блока"><div class="sheet-body"><div class="bar"><button type="button" data-close>Закрыть</button></div><div class="content"></div></div></dialog><script>${script}</script></body></html>\n`;
}

export async function buildMapFile(input, { out, sectionsDir } = {}) {
  const name = basename(input, extname(input));
  let page;
  try { page = JSON.parse(await readFile(input, 'utf8')); } catch (error) {
    throw new Error(`${input}: ${error.code === 'ENOENT' ? 'file not found' : `not valid JSON (${error.message})`}`);
  }
  if (!page || typeof page !== 'object' || !Array.isArray(page.sections)) throw new Error(`${input}: page JSON has no "sections" array`);
  const html = renderMap(page, { name, catalogue: await loadCatalogue(sectionsDir) });
  const target = resolve(out ?? join(repo, 'builds/landing-map', `${name}.html`));
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, html);
  return target;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const outAt = args.indexOf('--out');
  const out = outAt >= 0 ? args.splice(outAt, 2)[1] : undefined;
  if (args.length !== 1 || (outAt >= 0 && !out)) {
    console.error('Usage: node catalogue/map/build.mjs <page.json> [--out <file.html>]');
    process.exit(2);
  }
  try {
    console.log(await buildMapFile(args[0], { out }));
  } catch (error) {
    console.error(`landing-map: ${error.message}`);
    process.exit(1);
  }
}
