import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('[AC-24] product intake import graph stays in the pure core without transports or configuration', async () => {
  const pending = ['src/core/product-intake.mjs', 'src/app/product-intake.mjs'], seen = new Set();
  function walk(node, visit) {
    if (!node || typeof node !== 'object') return;
    if (node.type) visit(node);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(child => walk(child, visit));
      else if (value && typeof value === 'object') walk(value, visit);
    }
  }
  while (pending.length) {
    const file = pending.pop(); if (seen.has(file)) continue; seen.add(file);
    const ast = parse(await readFile(resolve(root, file), 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' });
    walk(ast, node => {
      if (node.type === 'Identifier') assert.ok(!['fetch', 'process', 'require', 'eval', 'Function'].includes(node.name), `${file}: forbidden runtime ${node.name}`);
      if (node.type === 'Literal' && typeof node.value === 'string')
        assert.doesNotMatch(node.value, /@modelcontextprotocol|jose|node:(fs|http|net)|src\/(adapters|mcp)|test\//);
      if (!['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.type) || !node.source) return;
      const dependency = node.source.value;
      assert.equal(typeof dependency, 'string', `${file}: non-static import`);
      if (dependency === 'node:crypto') return;
      const target = relative(root, resolve(root, dirname(file), dependency));
      assert.ok(dependency.startsWith('.') && target.startsWith('src/core/') && target.endsWith('.mjs'), `${file}: forbidden dependency ${dependency}`);
      pending.push(target);
    });
  }
  assert.ok(seen.has('src/core/canonical.mjs'));
});
