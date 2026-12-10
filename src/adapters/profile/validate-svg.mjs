import { ProfileSourceError, reject, relativePath } from './profile-source.mjs';

const elements = new Set('svg g path rect circle ellipse line polyline polygon defs linearGradient radialGradient stop clipPath mask title desc use'.split(' '));
const attributes = new Set(('id viewBox width height x y x1 y1 x2 y2 cx cy r rx ry d points '
  + 'fill fill-rule fill-opacity stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin '
  + 'stroke-miterlimit stroke-dasharray stroke-dashoffset opacity transform color '
  + 'clip-path clip-rule clipPathUnits mask maskUnits maskContentUnits '
  + 'gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity '
  + 'preserveAspectRatio vector-effect shape-rendering role aria-label aria-hidden '
  + 'href xlink:href xmlns xmlns:xlink').split(' '));
const fragment = /^#[A-Za-z_][A-Za-z0-9_.:-]*$/;
const invalid = () => reject('invalid_input', 'SVG must use only static allowlisted elements, attributes and local fragment references');

function entities(value) {
  return value.replace(/&([^;]*);|&/g, (whole, entity) => {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (Object.hasOwn(named, entity)) return named[entity];
    let number;
    if (/^#x[0-9a-fA-F]+$/.test(entity)) number = Number.parseInt(entity.slice(2), 16);
    else if (/^#[0-9]+$/.test(entity)) number = Number(entity.slice(1));
    if (!Number.isSafeInteger(number) || number < 32 || number > 0x10ffff || (number >= 0xd800 && number <= 0xdfff)) invalid();
    return String.fromCodePoint(number);
  });
}

function checkAttribute(name, raw, root) {
  if (!attributes.has(name)) invalid();
  const value = entities(raw);
  if (name === 'xmlns') {
    if (!root || value !== 'http://www.w3.org/2000/svg') invalid();
    return;
  }
  if (name === 'xmlns:xlink') {
    if (!root || value !== 'http://www.w3.org/1999/xlink') invalid();
    return;
  }
  if (name === 'href' || name === 'xlink:href') {
    if (!fragment.test(value)) invalid();
    return;
  }
  if (/[\\@\u0000-\u001f\u007f]/.test(value) || value.includes('/*')) invalid();
  const withoutUrls = value.replace(/url\(\s*(?:"(#[^"]+)"|'(#[^']+)'|(#[^\s)]+))\s*\)/gi, (_, a, b, c) => {
    if (!fragment.test(a ?? b ?? c)) invalid();
    return '';
  });
  if (/url|expression\s*\(/i.test(withoutUrls)) invalid();
}

// Deliberately small XML subset: no DTD, processing instructions, CDATA, CSS or
// namespace aliases. Every byte must parse; a regex search is not an XML gate.
export function validateSvg(bytes, path) {
  relativePath(path);
  try { parseSvg(bytes); }
  catch (error) {
    if (error instanceof ProfileSourceError) error.message = `${path}: ${error.message}`;
    throw error;
  }
}

function parseSvg(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { invalid(); }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) invalid();
  text = text.replace(/^<\?xml version="1\.0"(?: encoding="UTF-8")?\?>/, '');
  const tokens = /<!--[\s\S]*?-->|<\/[A-Za-z][A-Za-z0-9]*\s*>|<[A-Za-z][A-Za-z0-9]*(?:\s+[A-Za-z_:][A-Za-z0-9_.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*\/?>|[^<]+/gy;
  const stack = [];
  let offset = 0, roots = 0;
  while (offset < text.length) {
    tokens.lastIndex = offset;
    const match = tokens.exec(text);
    if (!match) invalid();
    const token = match[0]; offset = tokens.lastIndex;
    if (token.startsWith('<!--')) {
      if (token.slice(4, -3).includes('--')) invalid();
      continue;
    }
    if (!token.startsWith('<')) {
      if (token.trim() && !['title', 'desc'].includes(stack.at(-1))) invalid();
      entities(token);
      continue;
    }
    if (token.startsWith('</')) {
      if (stack.pop() !== token.slice(2, -1).trim()) invalid();
      continue;
    }
    const name = /^<([A-Za-z][A-Za-z0-9]*)/.exec(token)[1];
    if (!elements.has(name)) invalid();
    const root = stack.length === 0;
    if (root && (name !== 'svg' || ++roots !== 1)) invalid();
    const names = new Set();
    for (const attribute of token.matchAll(/\s+([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      if (names.has(attribute[1])) invalid();
      names.add(attribute[1]);
      checkAttribute(attribute[1], attribute[2] ?? attribute[3], root);
    }
    if (root && !names.has('xmlns')) invalid();
    if (!token.endsWith('/>')) stack.push(name);
  }
  if (roots !== 1 || stack.length !== 0) invalid();
}
