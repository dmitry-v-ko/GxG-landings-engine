import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'parse5';
import { buildGallery } from '../../catalogue/gallery/build.mjs';

const repo = new URL('../../', import.meta.url);
const nodes = node => [node, ...(node.childNodes ?? []).flatMap(nodes)];

export async function addQuarantinedCandidate(root) {
  const card = JSON.parse(await readFile(new URL('intake/core-hero-center/source.json', repo)));
  card.id = 'quarantine-probe';
  card.target = { type: 'hero', variant: 'quarantine-probe' };
  card.source.licence_status = 'unclear';
  card.source.licence = 'Test fixture only; permission unknown';
  card.review = { status: 'pending', notes: 'Synthetic quarantine regression fixture, never production.' };
  const manifest = JSON.parse(await readFile(new URL('catalogue/src/sections/hero/variants/center/manifest.json', repo)));
  Object.assign(manifest, { id: card.target.variant, source: card.source, shown_fields: ['title', 'description', 'buttons'], media_kinds: [], options: { type: 'object', additionalProperties: false, properties: {} } });
  const directory = join(root, 'intake', card.id);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'source.json'), JSON.stringify(card));
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(directory, 'index.astro'), `---
import Section from '../../../../primitives/Section.astro';
import Title from '../../../../primitives/Title.astro';
import Cta from '../../../../primitives/Cta.astro';
const { content } = Astro.props;
---
<Section><div class="quarantine-probe"><Title text={content.title} level="1" />{content.description && <p>{content.description}</p>}{content.buttons && content.buttons.map(button => <Cta label={button.label} />)}</div></Section>
<style>.quarantine-probe { color: var(--color-text); }</style>`);
  return directory;
}

// Keep every real candidate and add one even when production has no quarantine.
export async function buildQuarantineGallery({ output }) {
  const root = await mkdtemp(join(tmpdir(), 'quarantine-gallery-'));
  try {
    for (const directory of ['catalogue', 'intake']) await cp(new URL(`${directory}/`, repo), join(root, directory), { recursive: true });
    await addQuarantinedCandidate(root);
    return await buildGallery({ output, root });
  } finally { await rm(root, { recursive: true, force: true }); }
}

export async function quarantineMarkers({ cases, output }) {
  const scopes = async sample => nodes(parse(await readFile(join(output, sample.path), 'utf8')))
    .flatMap(node => node.attrs?.filter(attr => attr.name.startsWith('data-astro-cid-')).map(attr => attr.name) ?? []);
  const productionScopes = new Set((await Promise.all(cases.filter(sample => sample.production && !sample.composed).map(scopes))).flat());
  const markers = [];
  for (const sample of cases.filter(sample => !sample.production && sample.theme === 'reverse' && sample.copy === 'normal' && sample.optional)) {
    const candidateScopes = [...new Set(await scopes(sample))].filter(scope => !productionScopes.has(scope));
    assert.ok(candidateScopes.length, `${sample.key} must have candidate-specific scope markers`);
    markers.push(...candidateScopes, `sections/${sample.key.split('/')[0]}/variants/${sample.key.split('/')[1]}`);
  }
  assert.ok(markers.length, 'quarantine isolation must exercise a real candidate');
  return markers;
}
