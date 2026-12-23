import test from 'node:test';
import assert from 'node:assert/strict';
import { PostHogTracking, trackingAttributes, assertNoSecrets } from '../../src/adapters/posthog/tracking.mjs';
import { fixture } from '../catalogue/fixture.mjs';

test('[AC-12] public capture configuration is selected per client without leaking extra configuration', () => {
  const adapter = new PostHogTracking({ clients: {
    reverse: { projectKey: 'phc_reverse', readKey: 'synthetic-secret' },
    other: { host: 'https://eu.i.posthog.com', projectKey: 'phc_other' },
  } });
  assert.deepEqual(adapter.trackingConfig({ clientId: 'reverse', projectKey: 'phc_attacker' }), { host: 'https://eu.i.posthog.com', projectKey: 'phc_reverse' });
  assert.equal(adapter.trackingConfig({ clientId: 'other' }).projectKey, 'phc_other');
  for (const clientId of ['missing', '__proto__', 'constructor'])
    assert.throws(() => adapter.trackingConfig({ clientId }), e => e.code === 'effect_disabled');
  for (const config of [{}, { projectKey: 'phx_private' }, { projectKey: 'phc_ok', host: 'https://us.i.posthog.com' }, { projectKey: 'phc_ok', host: 'https://eu.i.posthog.com/redirect' }])
    assert.throws(() => new PostHogTracking({ clients: { bad: config } }).trackingConfig({ clientId: 'bad' }), e => e.code === 'effect_disabled' && !e.message.includes('phx_private'));
});

test('[AC-12] metadata is required, contains no freeform properties and derives variant and section labels', () => {
  const { tracking, page } = fixture();
  for (const field of ['client_id', 'hypothesis_key', 'build_id', 'intent_id', 'ab', 'theme']) {
    const config = { ...tracking }; delete config[field];
    assert.throws(() => trackingAttributes(config, page), e => e.code === 'invalid_input');
    assert.throws(() => trackingAttributes({ ...tracking, [field]: 'person@example.com' }, page), e => e.code === 'invalid_input' && !e.message.includes('@'));
  }
  const attrs = trackingAttributes({ ...tracking, environment: undefined, email: 'person@example.com', variant: 'wrong', section_variants: ['wrong'] }, page);
  assert.equal(attrs['data-environment'], 'staging');
  assert.equal(attrs['data-variant'], 'a');
  assert.equal(attrs['data-section-variants'], '["hero/center","faq/accordion","lead/form"]');
  assert.ok(!JSON.stringify(attrs).includes('@'));
});

test('[AC-19] explicit configured secret values are rejected in binary files and encoded text', () => {
  const secret = 'synthetic<&"sensitive';
  for (const bytes of [Buffer.from(secret), Buffer.from(JSON.stringify(secret)), Buffer.from('synthetic&lt;&amp;&quot;sensitive'), Buffer.from(encodeURIComponent(secret))])
    assert.throws(() => assertNoSecrets({ 'asset.bin': bytes }, [secret]), e => e.code === 'invalid_input' && !e.message.includes(secret));
  assertNoSecrets({ 'index.html': Buffer.from('phc_public') }, []);
});

test('consent_prompt false marks the page so the consent question is not shown; anything but a boolean is refused', () => {
  const { tracking, page } = fixture();
  assert.equal(trackingAttributes(tracking, page)['data-consent-prompt'], undefined);
  assert.equal(trackingAttributes({ ...tracking, consent_prompt: false }, page)['data-consent-prompt'], 'off');
  assert.equal(trackingAttributes({ ...tracking, consent_prompt: true }, page)['data-consent-prompt'], undefined);
  assert.throws(() => trackingAttributes({ ...tracking, consent_prompt: 'no' }, page), e => e.code === 'invalid_input');
});

test('page script messages follow the page language: Russian for ru, English otherwise', async () => {
  const { readFile } = await import('node:fs/promises');
  const script = await readFile(new URL('../../public/landing.js', import.meta.url), 'utf8');
  const english = script.slice(script.indexOf(': {', script.indexOf('const text =')), script.indexOf('};', script.indexOf('const text =')));
  assert.match(english, /You are on the list/);
  assert.doesNotMatch(english.split(': {').at(-1), /[А-Яа-яЁё]/);
  assert.match(script, /body\.dataset\.consentPrompt !== "off"/);
});
