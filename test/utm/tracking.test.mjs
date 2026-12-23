import test from 'node:test';
import assert from 'node:assert/strict';
import { stand } from '../fixtures/e2e/stand.mjs';
import { openPage } from '../analytics/browser.mjs';

test('[A6.3][AC-3][A6.4] signed MCP builds usable A/B UTM links and authoritative tracking through the real sanitizer', { timeout: 120000 }, async t => {
  const s = await stand(t), input = { ...s.input, operation: 'new', channel_context: { source: 'example.surname', medium: 'email' } };
  delete input.utm_campaign;
  const { status, body } = await s.call(input);
  assert.equal(status, 200);
  assert.equal(body.result.isError, undefined, JSON.stringify(body));
  const result = body.result.structuredContent;
  assert.equal(result.live_utm_urls, undefined);
  const deadline = Date.now() + 90000;
  let effect;
  do {
    effect = await (await s.request(`https://approval.example.test/effects/status?intent_id=${result.intent_id}`)).json();
    if (['succeeded', 'failed', 'outcome_unknown'].includes(effect.status)) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  assert.deepEqual(s.failures, []);
  assert.equal(effect.status, 'succeeded');
  const events = [];
  for (const [key, url] of Object.entries(result.planned_utm_urls)) {
    const response = await s.request(url);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(html.includes(`data-landing-id="${result.landing_id}"`));
    assert.ok(html.includes(`data-campaign="${result.landing_id}"`));
    const content = key === 'a' ? 'v-a' : 'v-b';
    assert.ok(html.includes(`data-utm-content="${content}"`));
    const files = Object.fromEntries(s.deployedFiles);
    // The reverse profile shows the consent bar; this check drives the page's own prompt, so it drops that attribute.
    files['index.html'] = Buffer.from(html.replace(' data-consent-banner="cookieconsent"', ''));
    const page = openPage(files, { query: new URL(url).search + '&client_id=attacker&landing_id=attacker&variant=attacker' });
    assert.deepEqual(page.events(), []);
    page.choose('yes');
    const event = page.events()[0];
    assert.equal(event.properties.landing_id, result.landing_id);
    assert.equal(event.properties.client_id, input.client_ref);
    assert.equal(event.properties.hypothesis_key, input.hypothesis.key);
    assert.equal(event.properties.variant, key);
    assert.equal(event.properties.utm_campaign, result.landing_id);
    assert.equal(event.properties.utm_content, undefined);
    // The link keeps the requested channel for Loops; analytics trusts only the settings list.
    assert.equal(new URL(url).searchParams.get('utm_source'), 'example.surname');
    assert.ok(!html.includes('example.surname'));
    assert.equal(event.properties.utm_source, 'other');
    assert.equal(event.properties.utm_medium, 'email');
    assert.ok(!JSON.stringify(page.events()).includes('surname'));
    // A channel source equal to the hypothesis key is still not a trusted channel.
    const asHypothesis = new URL(url);
    asHypothesis.searchParams.set('utm_source', input.hypothesis.key);
    const hypothesisPage = openPage(files, { query: asHypothesis.search });
    hypothesisPage.choose('yes');
    assert.equal(hypothesisPage.events()[0].properties.utm_source, 'other');
    events.push(event);
    const unsafe = openPage(files, { query: '?utm_source=person@example.test&utm_medium=79161234567' });
    unsafe.choose('yes');
    assert.equal(unsafe.events()[0].properties.utm_source, 'other');
    assert.equal(unsafe.events()[0].properties.utm_medium, 'other');
  }
  assert.notEqual(events[0].properties.variant, events[1].properties.variant);
  const retried = (await s.call(input)).body.result.structuredContent;
  assert.equal(retried.intent_id, result.intent_id);
  assert.deepEqual(retried.live_utm_urls, result.planned_utm_urls);
  assert.equal(s.calls.filter(call => call === 'POST /vercel/v13/deployments').length, 1);
});
