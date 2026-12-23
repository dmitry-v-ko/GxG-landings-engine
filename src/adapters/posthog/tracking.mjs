import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { CoreError, invalidInput } from '../../core/errors.mjs';
import { CLIENT_ANALYTICS } from '../../client-analytics.mjs';

export const EU_HOST = 'https://eu.i.posthog.com';
export const trackingScript = readFileSync(new URL('../../../public/landing.js', import.meta.url));
export const trackingPath = `/_tracking/${createHash('sha256').update(trackingScript).digest('hex')}.js`;

export function captureConfig(config) {
  if (!config || !/^phc_[A-Za-z0-9]+$/.test(config.projectKey ?? '') || (config.host ?? EU_HOST) !== EU_HOST)
    throw new CoreError('effect_disabled', 'PostHog EU capture is not configured');
  return { host: config.host ?? EU_HOST, projectKey: config.projectKey };
}

// Construct with the verified tenant's client configuration, never tool arguments.
export class PostHogTracking {
  constructor({ clients = {} } = {}) { this.clients = structuredClone(clients); }
  trackingConfig({ clientId }) {
    return captureConfig(Object.hasOwn(this.clients, clientId) ? this.clients[clientId] : undefined);
  }
}

export function trackingAttributes(config, page) {
  const { host, projectKey } = captureConfig(config);
  for (const name of ['client_id', 'hypothesis_key', 'theme'])
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(config[name] ?? '') || config[name].length > 40)
      invalidInput(`tracking/${name}`, 'a slug is required');
  for (const name of ['build_id', 'intent_id'])
    if (typeof config[name] !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(config[name]))
      invalidInput(`tracking/${name}`, 'an identifier is required');
  if (typeof config.ab !== 'boolean') invalidInput('tracking/ab', 'a boolean is required');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(page.key ?? '')) invalidInput('page/key', 'a variant key is required for tracking');
  const environment = config.environment ?? 'staging';
  if (!['local', 'staging', 'production'].includes(environment)) invalidInput('tracking/environment', 'unknown environment');
  if (config.landing_id !== undefined || config.utm_campaign !== undefined) {
    if (!/^l-[a-p]{32}$/.test(config.landing_id ?? '') || config.utm_campaign !== config.landing_id)
      invalidInput('tracking/landing_id', 'durable landing and campaign must match');
    if (!/^v-[a-z]{1,98}$/.test(config.variant_content?.[page.key] ?? ''))
      invalidInput('tracking/variant_content', 'a durable variant content token is required');
  }
  if (config.demo !== undefined && typeof config.demo !== 'boolean') invalidInput('tracking/demo', 'a boolean is required');
  if (config.consent_prompt !== undefined && typeof config.consent_prompt !== 'boolean') invalidInput('tracking/consent_prompt', 'a boolean is required');
  const vendors = {};
  for (const rule of Object.values(CLIENT_ANALYTICS)) {
    const id = config[rule.bundle];
    if (id === undefined) continue;
    if (typeof id !== 'string' || !rule.pattern.test(id)) invalidInput(`tracking/${rule.bundle}`, rule.label);
    vendors[rule.attribute] = id;
  }
  const list = config.utm_known ?? [];
  if (!Array.isArray(list) || list.some(v => typeof v !== 'string' || !/^[a-z0-9_.-]{1,64}$/.test(v)))
    invalidInput('tracking/utm_known', 'UTM identifiers are required');
  // The limit applies to the trusted settings list itself, after removing duplicates.
  const known = [...new Set(list)];
  if (known.length > 50) invalidInput('tracking/utm_known', 'up to 50 UTM identifiers are allowed');
  // utm_source and utm_medium: only the trusted settings list. utm_campaign: also this landing's own identifiers.
  const campaigns = [...new Set([config.utm_campaign ?? config.hypothesis_key, config.hypothesis_key])].join(' ');
  return {
    'data-catalogue-tracking': 'true', 'data-client-id': config.client_id,
    'data-hypothesis-key': config.hypothesis_key, 'data-variant': page.key,
    'data-landing-id': config.landing_id ?? `${config.client_id}/${config.hypothesis_key}`,
    ...(config.landing_id ? { 'data-utm-content': config.variant_content[page.key] } : {}),
    'data-build': config.build_id, 'data-intent-id': config.intent_id,
    'data-ab': String(config.ab), 'data-theme': config.theme,
    'data-section-variants': JSON.stringify(page.sections.map(s => `${s.type}/${s.variant}`)),
    'data-environment': environment, 'data-posthog-host': host, 'data-posthog-key': projectKey,
    'data-version': `${config.hypothesis_key}-${page.key}`, 'data-campaign': config.utm_campaign ?? config.hypothesis_key,
    'data-preview': 'false', 'data-demo': String(config.demo === true), 'data-utm-known': known.join(' '), 'data-utm-campaigns': campaigns,
    ...(config.consent_prompt === false ? { 'data-consent-prompt': 'off' } : {}),
    ...vendors,
  };
}

export function isTrackingScript(node) {
  const attrs = Object.fromEntries((node.attrs ?? []).map(a => [a.name, a.value]));
  return node.tagName === 'script' && node.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
    attrs.src === trackingPath && attrs.defer === '' && attrs['data-catalogue-tracker'] === '' &&
    Object.keys(attrs).length === 3 && (node.childNodes ?? []).every(n => n.nodeName === '#text' && !n.value.trim());
}

export function configuredSecretValues(env, extra = []) {
  const names = /(?:^POSTHOG_READ_KEY$|^LEAD_WEBHOOK_URL$|_TOKEN$|_SECRET$|_PASSWORD$|_PRIVATE_KEY$)/;
  return [...new Set([...Object.entries(env).filter(([name]) => names.test(name)).map(([, value]) => value), ...extra])]
    .filter(value => typeof value === 'string' && value.length > 0);
}

export function assertNoSecrets(files, secretValues) {
  const values = secretValues.flatMap(value => [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value),
    value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])]);
  for (const [path, bytes] of Object.entries(files)) for (const value of values) {
    // Scan binary assets as well as text; never include the offending path or value in the error.
    if (path.includes(value) || Buffer.from(bytes).includes(value))
      invalidInput('build', 'configured secret detected in output');
  }
}
