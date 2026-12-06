import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { escapeHTML } from '../engine.mjs';
import { STYLES } from './schema.mjs';
import { FORMATS, safeInsets } from './formats.mjs';

export function validateTemplate({ layout, html }) {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(layout.id)) throw Error('template: invalid id');
  if (!Array.isArray(layout.formats) || !layout.formats.length || layout.formats.some(f => !FORMATS[f])) throw Error('formats: invalid template formats');
  const declared = [...layout.styles.required, ...layout.styles.optional];
  if (new Set(declared).size !== declared.length || declared.some(s => !Object.hasOwn(STYLES,s))) throw Error('styles: invalid template declaration');
  for (const [format,zone] of Object.entries(layout.safeZones ?? {})) safeInsets(format,zone);
  if (layout.minFontPx !== undefined && (!Number.isFinite(layout.minFontPx) || layout.minFontPx < 24)) throw Error('minFontPx: must be at least 24');
  const blocks = [...html.matchAll(/<!-- block:([a-z_]+) -->([\s\S]*?)<!-- \/block:\1 -->/g)];
  for (const style of declared) if (blocks.filter(b => b[1]===style).length !== 1) throw Error(`${style}: missing or duplicate template block`);
  for (const [,style,body] of blocks) {
    if (!declared.includes(style)) throw Error(`${style}: undeclared template block`);
    if (!body.includes(`data-style="${style}"`) || !body.includes(`{{${style}}}`)) throw Error(`${style}: missing data-style or variable`);
  }
  for (const [,variable] of html.matchAll(/{{\s*([^{}]+?)\s*}}/g)) if (!declared.includes(variable)) throw Error(`${variable}: unknown creative variable`);
  for (const [,style] of html.matchAll(/<[^>]+\sdata-style="([^"]+)"/g)) if (!declared.includes(style)) throw Error(`${style}: undeclared data-style`);
  if (/<script|<iframe|<object|<embed|<form|<base|http-equiv|\bon\w+\s*=/i.test(html)) throw Error('template: active content is forbidden');
}

export async function localAsset(root, relative) {
  if (!/^public\/(?:assets|fonts)\/[a-zA-Z0-9_.-]+$/.test(relative)) throw Error('brand asset: invalid local path');
  const filename=await realpath(path.join(root,relative));
  const publicDir=await realpath(path.join(root,'public'));
  if (!filename.startsWith(publicDir+path.sep)) throw Error('brand asset: path escapes public directory');
  return readFile(filename);
}
export async function validateGlyphs(root,brand,row) {
  const {create}=await import('fontkit');
  const coverage=new Map();
  for (const face of brand.fonts) {
    const font=create(await localAsset(root,face.path));
    const ranges=face.unicodeRange.split(',').map(range => range.trim().replace(/^U\+/i,'').split('-').map(n => parseInt(n,16)));
    const points=coverage.get(face.family) || new Set();
    for (const code of font.characterSet) if (ranges.some(([start,end=start]) => code>=start && code<=end) && font.hasGlyphForCodePoint(code)) points.add(code);
    coverage.set(face.family,points);
  }
  for (const style of Object.keys(STYLES)) for (const char of row[style] || '') {
    if (char==='\n' || char==='\r' || char==='\t') continue;
    for (const [family,points] of coverage) if (!points.has(char.codePointAt(0))) throw Error(`font glyph missing: ${style}, U+${char.codePointAt(0).toString(16).toUpperCase()} in ${family}; no fallback allowed`);
  }
}
export async function renderAd(template, row, brand, format, background, root) {
  validateTemplate(template);
  await validateGlyphs(root,brand,row);
  const { width,height }=FORMATS[format];
  const insets=safeInsets(format,template.layout.safeZones?.[format]);
  for (const color of Object.values(brand.colors)) if (!/^#[a-f0-9]{6}$/i.test(color)) throw Error('brand colors: expected hex');
  const fontCSS=[];
  for (const font of brand.fonts) {
    if (!/^[a-zA-Z ]+$/.test(font.family) || !/^[Uu+0-9A-Fa-f,? -]+$/.test(font.unicodeRange)) throw Error('brand fonts: invalid declaration');
    const bytes=await localAsset(root,font.path);
    fontCSS.push(`@font-face{font-family:"${font.family}";src:url(data:font/woff2;base64,${bytes.toString('base64')}) format('woff2');font-weight:100 900;unicode-range:${font.unicodeRange}}`);
  }
  const logo=(await localAsset(root,brand.logo)).toString('base64');
  const html=template.html.replace(/<!-- block:([a-z_]+) -->([\s\S]*?)<!-- \/block:\1 -->/g, (_,style,body) => row[style] ? body : '').replace(/{{\s*([^{}]+?)\s*}}/g, (_,style) => escapeHTML(row[style]));
  if (background.dataUrl && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(background.dataUrl)) throw Error('background: invalid inline image');
  return `<!doctype html><html lang="ru" data-format="${format}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>
${fontCSS.join('\n')}
:root{${Object.entries(brand.colors).map(([k,v]) => `--brand-${k}:${v}`).join(';')};--safe-top:${insets.top}px;--safe-bottom:${insets.bottom}px;--safe-left:${insets.left}px;--safe-right:${insets.right}px}
*{box-sizing:border-box}html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden}body{background:var(--brand-bg);color:var(--brand-ink);font-family:Geist}#background{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}#brand-logo{position:absolute;z-index:3;top:calc(var(--safe-top) + 24px);left:calc(var(--safe-left) + 24px);width:226px;height:40px;object-fit:contain}[data-style]{white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
</style></head><body>${background.dataUrl ? `<img id="background" alt="" src="${background.dataUrl}">` : ''}<img id="brand-logo" alt="" src="data:image/png;base64,${logo}">${html}</body></html>`;
}
