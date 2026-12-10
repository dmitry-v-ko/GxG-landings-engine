import { parse } from "parse5";
import { trackingAttributes, isTrackingScript } from "./tracking.mjs";
import { invalidInput } from "../../core/errors.mjs";

export function assertCatalogueTracking(pages, tracking) {
  const expected = trackingAttributes(tracking, tracking.page);
  if (!pages.length) invalidInput('tracking', 'no pages');
  for (const { html, path } of pages) {
    const nodes = [];
    function walk(node) {
      nodes.push(node);
      // Template contents are inert and cannot provide tracking or consent controls.
      for (const child of node.childNodes ?? []) walk(child);
    }
    walk(parse(html));
    const attrs = node => Object.fromEntries((node?.attrs ?? []).map(a => [a.name, a.value]));
    const hasClass = (node, name) => (attrs(node).class ?? '').split(/\s+/).includes(name);
    const fail = () => invalidInput(`tracking/${path ?? 'index.html'}`, 'missing or invalid catalogue tracking');
    const body = attrs(nodes.find(n => n.tagName === 'body'));
    if (Object.entries(expected).some(([key, value]) => body[key] !== value) || body['data-analytics']) fail();
    const scripts = nodes.filter(n => n.tagName === 'script');
    if (scripts.length !== 1 || !isTrackingScript(scripts[0])) fail();
    const consent = nodes.find(n => hasClass(n, 'analytics-consent'));
    if (!consent) fail();
    for (const choice of ['yes', 'no']) {
      if (!nodes.some(n => n.tagName === 'button' && attrs(n)['data-analytics-choice'] === choice && isWithin(n, consent))) fail();
    }
    if (!nodes.some(n => n.tagName === 'button' && Object.hasOwn(attrs(n), 'data-analytics-settings'))) fail();
    const ctas = nodes.filter(n => Object.hasOwn(attrs(n), 'data-cta') || hasClass(n, 'cta') || attrs(n).href === '#lead' || (n.tagName === 'button' && attrs(n).type === 'submit'));
    if (!ctas.length || ctas.some(n => !/^[a-z0-9-]{1,40}$/.test(attrs(n)['data-cta'] ?? ''))) fail();
    const forms = nodes.filter(n => n.tagName === 'form');
    if (!forms.length || forms.some(n => !Object.hasOwn(attrs(n), 'data-lead-form') || attrs(n).action !== '/api/subscribe' || attrs(n).method !== 'post')) fail();
  }
  return [];
}

function isWithin(node, ancestor) {
  for (let parent = node.parentNode; parent; parent = parent.parentNode) if (parent === ancestor) return true;
  return false;
}
