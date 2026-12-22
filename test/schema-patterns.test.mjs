import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

// The Hub gateway (ContextForge) refuses a tool whose schema pattern Python's re cannot compile.
const unportable = /\\[pP]\{|\\u\{|\(\?<[A-Za-z]/;

function patterns(node, out = []) {
  if (Array.isArray(node)) node.forEach(x => patterns(x, out));
  else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) {
    if (k === 'pattern' && typeof v === 'string') out.push(v);
    if (k === 'patternProperties' && v && typeof v === 'object') out.push(...Object.keys(v));
    patterns(v, out);
  }
  return out;
}

test('schema patterns compile in Python re as well as JavaScript', async () => {
  const dir = new URL('../schemas/', import.meta.url);
  const files = (await readdir(dir)).filter(f => f.endsWith('.json'));
  assert.ok(files.length > 0);
  for (const f of files) for (const p of patterns(JSON.parse(await readFile(new URL(f, dir), 'utf8'))))
    assert.doesNotMatch(p, unportable, `${f}: ${p}`);
});
