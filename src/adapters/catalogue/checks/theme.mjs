import { readFileSync } from 'node:fs';
import { create as readFont } from 'fontkit';
import { ajv, invalid, validate, profileSchema } from './schema.mjs';

export const tokenSchema = { ...profileSchema.properties.tokens, $defs: profileSchema.$defs };
const validateTokens = ajv.compile(tokenSchema);
export const layoutTokens = JSON.parse(readFileSync(new URL('../../../../catalogue/tokens/layout.json', import.meta.url)));
export const tokenRoles = new Set([
  ...Object.entries(tokenSchema.properties).flatMap(([group, schema]) => Object.keys(schema.properties).map(role => `--${group}-${role.replaceAll('_', '-')}`)),
  ...Object.keys(layoutTokens).map(role => `--${role}`),
]);

export function assetBytes(assets, path, field) {
  if (typeof path !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9._/-]*$/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) invalid(field, 'expected a relative profile file path');
  const bytes = Object.hasOwn(assets?.files ?? {}, path) ? assets.files[path] : undefined;
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) invalid(field, `missing file ${path}`);
  return Buffer.from(bytes);
}

function rgba(hex) {
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).concat(hex.length === 9 ? parseInt(hex.slice(7), 16) / 255 : 1);
}
function over(front, back) { return front.slice(0, 3).map((v, i) => v * front[3] + back[i] * (1 - front[3])).concat(1); }
function luminance(color) {
  return color.slice(0, 3).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
}

export function checkTheme(tokens, assets) {
  validate(validateTokens, tokens, 'tokens');
  const colors = Object.fromEntries(Object.entries(tokens.color).map(([role, hex]) => [role, rgba(hex)]));
  if (colors.background[3] !== 1) invalid('tokens/color/background', 'contrast requires an opaque page background');
  for (const [foreground, background] of [['text', 'background'], ['muted', 'background'], ['text', 'surface'], ['muted', 'surface'], ['on_accent', 'accent']]) {
    const back = over(colors[background], colors.background);
    const front = over(colors[foreground], back);
    const a = luminance(front), b = luminance(back);
    if ((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 4.5) invalid(`tokens/color/${foreground}`, `contrast against ${background} must be at least 4.5:1`);
  }
  for (const [role, font] of Object.entries(tokens.font)) {
    assetBytes(assets, font.licence.path, `tokens/font/${role}/licence`);
    const glyphs = new Set();
    for (const file of font.files) {
      const bytes = assetBytes(assets, file.path, `tokens/font/${role}/${file.path}`);
      try {
        if (bytes.subarray(0, 4).toString() !== 'wOF2') throw Error('not WOFF2');
        for (const codepoint of readFont(bytes).characterSet) glyphs.add(codepoint);
      } catch { invalid(`tokens/font/${role}/${file.path}`, 'invalid WOFF2 font'); }
    }
    for (const letter of 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдеёжзийклмнопрстуфхцчшщъыьэюя') {
      if (!glyphs.has(letter.codePointAt(0))) invalid(`tokens/font/${role}`, 'font files must include Cyrillic glyphs');
    }
  }
}

function cssString(value) {
  return '"' + [...value].map(c => /[a-zA-Z0-9 _-]/.test(c) ? c : `\\${c.codePointAt(0).toString(16)} `).join('') + '"';
}

export function themeCss(tokens, assetBase) {
  const declarations = Object.entries(layoutTokens).map(([role, value]) => `--${role}:${value};`);
  const faces = [];
  for (const [group, values] of Object.entries(tokens)) for (const [role, value] of Object.entries(values)) {
    declarations.push(`--${group}-${role.replaceAll('_', '-')}:${group === 'font' ? cssString(value.family) : value};`);
    if (group === 'font') for (const file of value.files) faces.push(`@font-face{font-family:${cssString(value.family)};src:url("${assetBase}/${file.path}") format("woff2");font-weight:${file.weight};font-style:${file.style ?? 'normal'};font-display:swap;}`);
  }
  return `:root{${declarations.join('')}}\n${[...new Set(faces)].join('\n')}\n`;
}
