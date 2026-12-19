import { readFile, readdir } from 'node:fs/promises';
import { dirname, extname, relative, resolve } from 'node:path';
import { parse } from 'acorn';

const roots = ['src/app', 'src/mcp', 'src/core', 'src/adapters', 'src/build-runner'];
const javascript = path => /\.[cm]?js$/.test(path);
const hubSource = 'src/adapters/profile/hub-storage-profile-source.mjs';
const legacy = new Set(['src/profiles.mjs', 'src/server.mjs', 'src/cli.mjs', 'src/build.mjs', 'src/engine.mjs']);

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (node.type) visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(child => walk(child, visit));
    else if (value && typeof value === 'object') walk(value, visit);
  }
}

// Scan repository code, never execute it. Runtime-injected transports are deployment-owned.
export async function scanProduction(root) {
  const pending = [], modules = new Map(), violations = [];
  async function collect(directory) {
    for (const entry of await readdir(resolve(root, directory), { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) await collect(path);
      else if (javascript(path)) pending.push(path);
    }
  }
  for (const directory of roots) await collect(directory);
  while (pending.length) {
    const file = pending.pop();
    if (modules.has(file)) continue;
    const source = await readFile(resolve(root, file), 'utf8');
    const dependencies = new Set();
    modules.set(file, dependencies);
    const report = (node, reason) => violations.push(`${file}:${node.loc.start.line}: ${reason}`);
    if (legacy.has(file) || file.startsWith('test/')) violations.push(`${file}: non-production module is reachable`);
    // Catalogue authors supply templates and data; their code runs only inside the isolated build, never in the engine.
    if (file.startsWith('catalogue/')) violations.push(`${file}: catalogue module is reachable from the engine`);
    walk(parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true }), node => {
      const value = node.type === 'Literal' ? node.value : node.type === 'TemplateElement' ? node.value.cooked : undefined;
      if ((node.type === 'Identifier' && node.name === 'CLIENT_PROFILES_DIR') || (typeof value === 'string' && value.includes('CLIENT_PROFILES_DIR')))
        report(node, 'legacy profile environment variable');
      if (typeof value === 'string' && /(^|[\\/])clients(?:[\\/]|$)/.test(value)) {
        // Hub keys are remote space-relative names; its entire dependency graph must be filesystem-free below.
        if (!(file === hubSource && node.type === 'TemplateElement' && value === 'clients/'))
          report(node, 'local clients path');
      }
      let specifier;
      if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.type)) specifier = node.source?.value;
      if (node.type === 'CallExpression' && node.callee.name === 'require') specifier = node.arguments[0]?.value;
      if (node.type === 'NewExpression' && node.callee.name === 'URL' && node.arguments[1]?.type === 'MemberExpression'
        && node.arguments[1].object?.type === 'MetaProperty') specifier = node.arguments[0]?.value;
      if (typeof specifier !== 'string') return;
      if (specifier.startsWith('.')) {
        const target = relative(root, resolve(root, dirname(file), specifier));
        if (javascript(target)) { dependencies.add(target); pending.push(target); }
        else if (!extname(target) && node.type !== 'NewExpression') report(node, 'local module reference needs an explicit extension');
      } else dependencies.add(specifier);
    });
  }
  const visited = new Set();
  function checkRemote(file) {
    if (visited.has(file)) return;
    visited.add(file);
    for (const dependency of modules.get(file) ?? []) {
      if (/^(node:)?(?:fs|child_process)(?:\/|$)/.test(dependency))
        violations.push(`${file}: Hub profile dependency uses ${dependency}`);
      if (modules.has(dependency)) checkRemote(dependency);
    }
  }
  checkRemote(hubSource);
  return { modules: [...modules.keys()].sort(), violations: violations.sort() };
}
