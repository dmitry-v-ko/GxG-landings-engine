import { parse as parseAstro } from '@astrojs/compiler';
import { parse as parseJs } from 'acorn';
import postcss from 'postcss';
import { basename } from 'node:path';
import { invalid } from './schema.mjs';
import { tokenRoles } from './theme.mjs';

const primitives = new Set(['Section', 'Title', 'Cta', 'Media', 'Device', 'Card', 'Form']);
const html = new Set(['div', 'p', 'span', 'ul', 'li', 'details', 'summary', 'strong', 'em', 'style']);
const primitiveHtml = new Set([...html, 'section', 'h1', 'h2', 'a', 'img', 'video', 'form', 'label', 'input', 'button', 'slot']);
const properties = new Set('color background background-color font-family font-size font-weight line-height border border-color border-width border-style border-radius outline outline-offset padding padding-block padding-inline margin margin-top margin-bottom margin-block margin-inline gap row-gap column-gap width max-width min-width height max-height min-height display flex-direction flex-wrap align-items justify-content text-align text-decoration overflow overflow-wrap box-sizing cursor object-fit'.split(' '));
const keywords = new Set('0 auto none normal inherit currentColor transparent solid border-box block inline-block flex grid column row wrap center start stretch space-between hidden visible pointer underline anywhere contain cover'.split(' '));
const designRoles = {
  color: 'color', background: 'color', 'background-color': 'color', 'border-color': 'color',
  'font-family': 'font', 'font-size': 'text', 'font-weight': 'weight', 'line-height': 'line', 'border-radius': 'radius',
};

export function checkCss(source, id) {
  let css;
  try { css = postcss.parse(source); } catch { invalid(id, 'invalid CSS'); }
  css.walkAtRules(rule => invalid(id, `CSS @${rule.name} is not allowed`));
  css.walkDecls(declaration => {
    if (!properties.has(declaration.prop) || declaration.important) invalid(id, `CSS property ${declaration.prop} is outside the token contract`);
    const group = designRoles[declaration.prop];
    if (group && !new RegExp(`^var\\(--${group}-[a-z-]+\\)$`).test(declaration.value)) invalid(id, `${declaration.prop} must use a ${group} token role`);
    const remaining = declaration.value.replace(/var\((--[a-z-]+)\)/g, (_, role) => {
      if (!tokenRoles.has(role)) invalid(id, `unknown token role ${role}`);
      return '';
    }).trim();
    if (remaining && !remaining.split(/\s+/).every(value => keywords.has(value))) invalid(id, `${declaration.prop}: values must use token roles`);
  });
}

function parseExpression(code, id) {
  try {
    const program = parseJs(`(${code})`, { ecmaVersion: 'latest' });
    if (program.body.length !== 1 || program.body[0].type !== 'ExpressionStatement') invalid(id, 'only one template expression is allowed');
    return program.body[0].expression;
  } catch { invalid(id, 'unsupported template expression'); }
}

function checkPropAccess(node, names, id) {
  if (node.type === 'Identifier' && names.has(node.name)) return;
  if (node.type === 'MemberExpression' && !node.computed && !node.optional &&
      !['constructor', 'prototype', '__proto__'].includes(node.property.name)) {
    return checkPropAccess(node.object, names, id);
  }
  invalid(id, 'attribute expressions must be plain access to declared props');
}

function checkExpression(node, names, id, templates = new Map()) {
  if (node.type === 'Literal') return;
  if (node.type === 'Identifier') {
    if (templates.has(node.name)) return templates.get(node.name)(names);
    if (!names.has(node.name)) invalid(id, `unknown expression name ${node.name}`);
    return;
  }
  if (node.type === 'MemberExpression') {
    if (node.computed || ['constructor', 'prototype', '__proto__'].includes(node.property.name)) invalid(id, 'computed or prototype access is forbidden');
    return checkExpression(node.object, names, id, templates);
  }
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed && node.callee.property.name === 'map' && node.arguments.length === 1) {
    checkExpression(node.callee.object, names, id, templates);
    const callback = node.arguments[0];
    if (callback.type !== 'ArrowFunctionExpression' || callback.async || callback.params.some(p => p.type !== 'Identifier')) invalid(id, 'only declarative map callbacks are allowed');
    const callbackNames = new Set([...names, ...callback.params.map(param => param.name)]);
    return checkExpression(callback.body, callbackNames, id, templates);
  }
  if (node.type === 'ConditionalExpression') {
    for (const child of [node.test, node.consequent, node.alternate]) checkExpression(child, names, id, templates);
    return;
  }
  if (['LogicalExpression', 'BinaryExpression'].includes(node.type) && ['&&', '||', '??', '===', '!=='].includes(node.operator)) {
    checkExpression(node.left, names, id, templates); checkExpression(node.right, names, id, templates); return;
  }
  invalid(id, `executable expression ${node.type} is forbidden`);
}

export async function checkVariant({ source, id, primitive = false }) {
  let ast;
  try { ast = (await parseAstro(source)).ast; } catch { invalid(id, 'invalid Astro component'); }
  const names = new Set();
  const components = new Set();
  const frontmatter = ast.children.find(n => n.type === 'frontmatter')?.value ?? '';
  let program;
  try { program = parseJs(frontmatter, { ecmaVersion: 'latest', sourceType: 'module' }); } catch { invalid(id, 'invalid or executable frontmatter'); }
  for (const statement of program.body) {
    if (statement.type === 'ImportDeclaration') {
      const path = statement.source.value;
      const name = basename(path, '.astro');
      const expected = primitive ? `./${name}.astro` : `../../../../primitives/${name}.astro`;
      if (path !== expected || !primitives.has(name) || statement.specifiers.length !== 1 || statement.specifiers[0].type !== 'ImportDefaultSpecifier' || statement.specifiers[0].local.name !== name) invalid(id, `foreign import ${path}`);
      components.add(name);
    } else if (statement.type === 'VariableDeclaration' && statement.kind === 'const') {
      for (const declaration of statement.declarations) {
        if (declaration.init?.type !== 'MemberExpression' || declaration.init.computed || declaration.init.object.name !== 'Astro' || declaration.init.property.name !== 'props' || declaration.id.type !== 'ObjectPattern') invalid(id, 'frontmatter may only destructure Astro.props');
        for (const property of declaration.id.properties) {
          if (property.type !== 'Property' || property.computed || property.value.type !== 'Identifier') invalid(id, 'props must use plain named bindings');
          names.add(property.value.name);
        }
      }
    } else invalid(id, 'executable frontmatter is forbidden');
  }
  function walk(node, scope = names) {
    // Check attributes on every AST node, including Astro's special Fragment node.
    for (const attribute of node.attributes ?? []) {
      if (!['quoted', 'empty', 'expression'].includes(attribute.kind) || attribute.name === 'style' || attribute.name.includes(':') || /^on/i.test(attribute.name)) invalid(id, `attribute ${attribute.name} is forbidden`);
      if (!primitive && ['src', 'href', 'action', 'srcset'].includes(attribute.name)) invalid(id, 'URLs belong to primitives');
      if (attribute.kind === 'expression') checkPropAccess(parseExpression(attribute.value, id), scope, id);
    }
    if (node.type === 'frontmatter' || node.type === 'comment') return;
    if (node.type === 'expression') {
      const templates = new Map();
      const code = node.children.map((child, index) => {
        if (child.type === 'text') return child.value;
        const placeholder = `__catalogue_child_${index}`;
        templates.set(placeholder, childScope => walk(child, childScope));
        return placeholder;
      }).join('');
      return checkExpression(parseExpression(code, id), scope, id, templates);
    }
    if (node.type === 'element' || node.type === 'component') {
      if (node.type === 'component' ? !components.has(node.name) : !(primitive ? primitiveHtml : html).has(node.name)) invalid(id, `element ${node.name} is not allowed`);
      if (node.name === 'style') {
        if (node.attributes.length) invalid(id, 'style directives are forbidden');
        checkCss(node.children.map(child => child.value ?? '').join(''), id);
        return;
      }
    } else if (!['root', 'fragment', 'text'].includes(node.type)) invalid(id, `unsupported Astro node ${node.type}`);
    for (const child of node.children ?? []) if (child.type !== 'text') walk(child, scope);
  }
  walk(ast);
}
