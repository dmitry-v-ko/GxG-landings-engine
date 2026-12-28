import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { FixtureProfileSource } from './fixture-profile-source.mjs';

test('[AC-29] committed ReVerse v1 remains immutable under its approved bundle pin', async () => {
  const source = new FixtureProfileSource({ root: fileURLToPath(new URL('../fixtures/profiles/', import.meta.url)), tenant: 't-pilot' });
  await source.get({ tenant: 't-pilot', clientId: 'reverse', version: 1, pinnedChecksum: 'c8826079d2a1261ebada006079812bd043f9bf5621c3d449d4ec25217aa01ea8' });
});

test('[AC-11] upload-ready ReVerse v5 validates and all token assets are available', async () => {
  const root = fileURLToPath(new URL('../fixtures/profiles/', import.meta.url));
  const source = new FixtureProfileSource({ root, tenant: 't-pilot' });
  const args = { tenant: 't-pilot', clientId: 'reverse' };
  const version = await source.latest(args);
  const { profile, files } = await source.get({ ...args, version });
  assert.equal(version, 5);
  assert.equal(profile.analytics.meta_pixel_id, '2358199994938969');
  assert.equal(profile.display_name, 're:verse');
  assert.equal(profile.locales, undefined);
  assert.equal(profile.tokens.color.background, '#070c10');
  assert.equal(profile.tokens.color.accent, '#9cc3d9');
  assert.equal(profile.tokens.radius.button, '100px');
  assert.equal(profile.tokens.font.body.family, 'Geist');
  assert.equal(profile.tokens.font.mono.family, 'Geist Mono');
  assert.equal((await files(profile.logo.primary)).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(profile.images.length, 10);
  assert.deepEqual(profile.favicon, { icon: 'favicon/favicon-32.png', apple_touch_icon: 'favicon/apple-touch-icon.png' });
  for (const path of Object.values(profile.favicon)) assert.equal((await files(path)).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(profile.footer.title, 'Regulatory disclosure');
  assert.deepEqual(profile.footer.columns[0].links.map(link => link.href), ['https://revrs.ai/legal', 'https://revrs.ai/terms', 'https://revrs.ai/cookies']);
  for (const font of Object.values(profile.tokens.font)) {
    for (const { path } of font.files) assert.equal((await files(path)).subarray(0, 4).toString(), 'wOF2');
    assert.match((await files(font.licence.path)).toString(), /SIL OPEN FONT LICENSE/);
  }
  for (const image of profile.images) assert.ok((await files(image.path)).length > 0);
  for (const key of ['publishing', 'base_url', 'deployTarget', 'analyticsProject', 'VERCEL_TOKEN', 'POSTHOG_PROJECT_KEY'])
    assert.equal(Object.hasOwn(profile, key), false);
});
