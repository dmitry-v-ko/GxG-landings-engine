import postcss from 'postcss';
import { posix } from 'node:path';
import { checkCss } from './variant.mjs';
import { invalid } from './schema.mjs';
import { tokenRoles } from './theme.mjs';

const trustedPath = 'src/styles/scenes.css';
const properties = new Set('color background background-color background-image font-family font-size font-weight line-height letter-spacing text-transform text-wrap text-align text-decoration hyphens word-break overflow-wrap border border-top border-bottom border-color border-width border-style border-radius outline outline-offset padding padding-block padding-inline margin margin-left margin-top margin-bottom margin-block margin-inline gap row-gap column-gap width max-width min-width height max-height min-height display flex flex-direction flex-wrap align-items justify-content grid-template-columns order overflow box-sizing cursor object-fit object-position position inset top left right bottom z-index isolation pointer-events opacity transform transition animation animation-timeline animation-range mask-image content counter-reset counter-increment list-style aspect-ratio scroll-margin-top'.split(' '));
const functions = new Set(['var', 'calc', 'min', 'max', 'clamp', 'linear-gradient', 'radial-gradient', 'color-mix', 'translateY', 'scale', 'repeat', 'minmax', 'counter', 'view', 'cubic-bezier']);

// Only catalogue-owned core CSS gets this extension. Variant/primitive CSS keeps checkCss.
export function checkStylesheet(source, path) {
  if (path !== trustedPath || posix.normalize(path) !== path) return checkCss(source, path);
  let css;
  try { css = postcss.parse(source); } catch { invalid(path, 'invalid scene CSS'); }
  if (/[\\]|expression\s*\(|url\s*\(/i.test(source)) invalid(path, 'scene CSS cannot fetch assets or contain escaped/executable values');
  css.walkAtRules(rule => {
    if (rule.name === 'media' && /^\((?:(?:min|max)-width: \d+px|prefers-reduced-motion: (?:reduce|no-preference))\)$/.test(rule.params)) return;
    if (rule.name === 'keyframes' && rule.params === 'scene-reveal') return;
    invalid(path, `CSS @${rule.name} is not allowed in scenes`);
  });
  css.walkDecls(decl => {
    if (!properties.has(decl.prop) || decl.important) invalid(path, `scene property ${decl.prop} is not allowed`);
    for (const match of decl.value.matchAll(/([a-zA-Z-]+)\(/g)) if (!functions.has(match[1])) invalid(path, `scene function ${match[1]} is not allowed`);
    for (const match of decl.value.matchAll(/var\(([^)]+)\)/g)) if (!tokenRoles.has(match[1])) invalid(path, `unknown scene token ${match[1]}`);
    for (let parent = decl.parent; parent; parent = parent.parent) {
      if (parent.type === 'atrule' && parent.name === 'keyframes' && !['opacity', 'transform'].includes(decl.prop)) invalid(path, 'scene keyframes may animate only opacity or transform');
    }
    if (decl.prop === 'transition' && decl.value !== 'none' && !decl.value.split(',').every(v => /^(opacity|transform) \d*\.?\d+m?s(?: ease)?$/.test(v.trim()))) invalid(path, 'scene transitions may animate only opacity or transform');
    if (decl.prop === 'animation' && !/^(none|scene-reveal \.8s ease both)$/.test(decl.value)) invalid(path, 'only the scene-reveal animation is allowed');
    if (decl.prop === 'animation-timeline' && decl.value !== 'view()') invalid(path, 'only a view timeline is allowed');
    if (decl.prop === 'animation-range' && decl.value !== 'entry 0% entry 100%') invalid(path, 'only the scene entry range is allowed');
  });
}
