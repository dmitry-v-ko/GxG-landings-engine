import { readFile, readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { ajv, invalid, validate } from '../catalogue/checks/schema.mjs';
import { checkVariant } from '../catalogue/checks/variant.mjs';
import { AstroCatalogue } from '../src/adapters/catalogue/astro-catalogue.mjs';

const defaultRoot = fileURLToPath(new URL('../', import.meta.url));
const schema = JSON.parse(await readFile(new URL('./source.schema.json', import.meta.url), 'utf8'));
const cardValidator = ajv.compile(schema);
const json = async path => JSON.parse(await readFile(path, 'utf8'));

// Production uses T2's unchanged manifest gate. Quarantine is only read by the gallery.
export async function scanIntake({ root = defaultRoot } = {}) {
  const catalogue = new AstroCatalogue({ root: join(root, 'catalogue') }).list();
  const production = new Map(catalogue.blocks.flatMap(block => block.variants.map(manifest => [`${block.type}/${manifest.id}`, manifest])));
  const seen = new Set();
  const entries = [];
  for (const dir of (await readdir(join(root, 'intake'), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (dir.isSymbolicLink()) invalid(`intake/${dir.name}`, 'card symlinks are forbidden');
    if (!dir.isDirectory()) continue;
    const base = join(root, 'intake', dir.name);
    const cardPath = join(base, 'source.json');
    let card;
    try {
      if (!(await lstat(cardPath)).isFile()) invalid(cardPath, 'card must be a regular file');
      card = await json(cardPath);
    } catch { invalid(cardPath, 'missing or invalid source card'); }
    validate(cardValidator, card, cardPath);
    if (card.id !== dir.name) invalid(cardPath, 'card id differs from directory');
    const key = `${card.target.type}/${card.target.variant}`;
    if (seen.has(key)) invalid(cardPath, 'duplicate card target');
    seen.add(key);
    const published = production.has(key);
    if (published && card.source.licence_status === 'unclear') invalid(cardPath, 'unclear licence is forbidden in production');
    if (card.source.licence_status !== 'unclear') {
      if (!card.upstream.commit || !card.upstream.repository || !card.upstream.path || !card.upstream.licence_url) invalid(cardPath, 'source requires a pinned commit and licence evidence');
      if (![card.source.url, card.upstream.licence_url].every(url => url.includes(`/${card.upstream.commit}/`))) invalid(cardPath, 'source and licence URLs must pin the recorded commit');
    }
    const manifest = published ? production.get(key) : await json(join(base, 'manifest.json'));
    if (manifest.id !== card.target.variant || manifest.type !== card.target.type || !isDeepStrictEqual(manifest.source, card.source)) invalid(cardPath, 'manifest source differs from card');
    if (!published && card.source.licence_status !== 'unclear') invalid(cardPath, 'review-only candidate must be explicitly unclear');
    const component = published ? join(root, 'catalogue/src/sections', card.target.type, 'variants', card.target.variant, 'index.astro') : join(base, 'index.astro');
    if (!(await lstat(component)).isFile()) invalid(component, 'component must be a regular file');
    await checkVariant({ source: await readFile(component, 'utf8'), id: key });
    entries.push({ key, card, manifest, component, production: published });
  }
  for (const key of production.keys()) if (!seen.has(key)) invalid(key, 'missing intake card');
  return entries;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const entries = await scanIntake();
  console.log(`Intake checked: ${entries.filter(e => e.production).length} production variants, ${entries.filter(e => !e.production).length} review-only candidates.`);
}
