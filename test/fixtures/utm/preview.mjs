// Local preservation rehearsal: node test/fixtures/utm/preview.mjs <output-directory> [updated]
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { AstroCatalogue } from '../../../src/adapters/catalogue/astro-catalogue.mjs';
import { fixture } from '../../catalogue/fixture.mjs';

const output = resolve(process.argv[2]), updated = process.argv[3] === 'updated';
const input = fixture();
input.page.seo.title = updated ? 'Updated UTM preview' : 'Initial UTM preview';
input.page.sections[0].content.title = updated ? 'Updated synthetic preview with a longer title for regenerated thumbnails' : 'Initial synthetic preview';
input.page.sections[0].options = { align: updated ? 'center' : 'start' };
const catalogue = new AstroCatalogue();
const invalid = structuredClone(input);
invalid.page.sections[0].options.align = 'unknown';
assert.throws(() => catalogue.validatePage(invalid), { code: 'invalid_input' });
const files = await catalogue.build(input);
const html = files['index.html'].toString();
assert.ok(html.includes(input.page.sections[0].content.title));
assert.ok(html.includes(`data-align="${input.page.sections[0].options.align}"`));
for (const [path, bytes] of Object.entries(files)) {
  await mkdir(dirname(join(output, path)), { recursive: true });
  await writeFile(join(output, path), bytes);
}
await writeFile(join(output, 'page.json'), JSON.stringify(input.page, null, 2));
execFileSync(process.execPath, [fileURLToPath(new URL('../../../catalogue/map/build.mjs', import.meta.url)), join(output, 'page.json'), '--out', join(output, 'map.html')]);
const map = await readFile(join(output, 'map.html'), 'utf8');
assert.ok(map.includes(input.page.sections[0].content.title));
assert.equal((map.match(/class="block"/g) ?? []).length, 3);
console.log(JSON.stringify({ output, updated, title: input.page.sections[0].content.title, blocks: input.page.sections.map(s => `${s.type}/${s.variant}`), invalidOptionsRejected: true, fileCount: Object.keys(files).length }));
