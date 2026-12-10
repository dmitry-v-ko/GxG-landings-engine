import { mkdtemp, mkdir, writeFile, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export const request = { tenant: 't-pilot', clientId: 'reverse', version: 1 };
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function profile() {
  const font = { family: 'Test', files: [{ path: 'fonts/test/body.woff2', weight: 400 }], licence: { id: 'OFL-1.1', path: 'fonts/test/OFL.txt' } };
  return {
    schema_version: 1, client_id: 'reverse', version: 1, display_name: 're:verse', locales: ['ru'],
    tone_of_voice: { summary: 'Clear and calm.' }, audience: { summary: 'People planning their finances.' },
    tokens: {
      color: { background: '#070c10', surface: '#11181e', text: '#e8eef2', muted: '#e8eef299', accent: '#9cc3d9', on_accent: '#070c10', border: '#e8eef21a' },
      font: { heading: structuredClone(font), body: font }, radius: { sm: '12px', md: '20px', lg: '24px', button: '100px' },
    },
    logo: { primary: 'logo/mark.svg', alt: 're:verse' },
    images: [{ id: 'hero', path: 'images/hero.svg', kind: 'wide', alt: 'A calm landscape' }],
    analytics: { posthog_region: 'eu' },
  };
}

export async function put(directory, path, bytes) {
  await mkdir(join(directory, path, '..'), { recursive: true });
  await writeFile(join(directory, path), bytes);
}

export async function manifest(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const paths = entries.filter(e => e.isFile() && e.name !== 'CHECKSUMS.sha256')
    .map(e => join(e.parentPath, e.name).slice(directory.length + 1)).sort();
  const lines = await Promise.all(paths.map(async path => `${digest(await readFile(join(directory, path)))}  ${path}\n`));
  await writeFile(join(directory, 'CHECKSUMS.sha256'), lines.join(''));
}

export async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'profile-source-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'clients/reverse/v1');
  const data = profile();
  await put(root, 'clients/reverse/latest.json', '{"version":1}\n');
  await put(directory, 'profile.json', JSON.stringify(data));
  await put(directory, 'fonts/test/body.woff2', 'fixture font bytes');
  await put(directory, 'fonts/test/OFL.txt', 'fixture licence');
  await put(directory, 'logo/mark.svg', '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h10v10z"/></svg>');
  await put(directory, 'images/hero.svg', '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>');
  await manifest(directory);
  return { root, directory, data, async save() { await put(directory, 'profile.json', JSON.stringify(data)); await manifest(directory); } };
}
