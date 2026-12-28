import vm from 'node:vm';
import { parse } from 'parse5';
import { installPosthog } from '../support/posthog-sdk.mjs';

// Browser boundary for executing the emitted tracker against real built markup.
// Studio pages post to /api/subscribe; Hub (catalogue) pages to /api/hub-subscribe/.
const LEAD = /^\/api\/(?:subscribe|hub-subscribe\/)$/;
export function openPage(files, { query = '', store = new Map(), writable = true, storage = true, subscribe = async () => Response.json({ ok: true }), sdkLoad = 'auto' } = {}) {
  const requests = [], listeners = {};
  function element(node) {
    const attrs = Object.fromEntries((node.attrs ?? []).map(a => [a.name, a.value]));
    const handlers = {};
    const el = {
      tagName: node.tagName, attrs, hidden: Object.hasOwn(attrs, 'hidden'), textContent: node.value ?? '',
      dataset: Object.fromEntries(Object.entries(attrs).filter(([k]) => k.startsWith('data-')).map(([k, v]) => [k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()), v])),
      children: (node.childNodes ?? []).map(element),
      addEventListener: (type, fn) => { handlers[type] = fn; },
      fire: type => handlers[type]?.({ preventDefault() {} }),
      focus() {}, reportValidity: () => true,
      style: {},
      append(child) { this.children.push(child); },
      insertBefore(child, ref) { const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, child); },
      querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
      querySelectorAll(selector) { return this.children.flatMap(child => [child, ...child.querySelectorAll('*')]).filter(child => matches(child, selector)); },
    };
    if (node.tagName === 'form') el.elements = Object.fromEntries(el.querySelectorAll('input').map(input => [input.attrs.name, { value: input.attrs.name === 'email' ? 'person@example.com' : '', checked: true }]));
    return el;
  }
  function matches(el, selector) {
    if (selector === '*') return true;
    if (selector.startsWith('.')) return (el.attrs.class ?? '').split(/\s+/).includes(selector.slice(1));
    const m = selector.match(/^(\w+)?\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
    if (m) return (!m[1] || el.tagName === m[1]) && Object.hasOwn(el.attrs, m[2]) && (m[3] === undefined || el.attrs[m[2]] === m[3]);
    return el.tagName === selector;
  }
  const document = element(parse(files['index.html'].toString()));
  document.body = document.querySelector('body');
  document.head = document.querySelector('head');
  document.referrer = 'https://news.example/private?email=person@example.com';
  document.createElement = tagName => element({ tagName });
  document.getElementById = id => document.querySelector(`[id="${id}"]`);
  document.getElementsByTagName = () => ph.scripts();
  const fail = () => { throw Error('storage unavailable'); };
  const context = vm.createContext({
    document, URL, URLSearchParams, crypto, AbortSignal, innerWidth: 390,
    location: { hostname: 'landing.example', origin: 'https://landing.example', pathname: '/h/ex-spend/b/', search: query },
    localStorage: {
      get length() { return storage ? store.size : fail(); },
      key: index => [...store.keys()][index] ?? null,
      getItem: storage ? key => store.get(key) ?? null : fail,
      setItem: storage && writable ? (key, value) => store.set(key, value) : fail,
      removeItem: storage ? key => store.delete(key) : fail,
    },
    fetch: async (url, options) => {
      requests.push({ url, options, body: JSON.parse(options.body) });
      return LEAD.test(url) ? subscribe() : Response.json({});
    },
    matchMedia: () => ({ matches: true }), CustomEvent: class {}, dispatchEvent() {},
    addEventListener: (type, fn) => { listeners[type] = fn; },
  });
  context.window = context;
  const ph = installPosthog(context, { load: sdkLoad });
  const script = document.querySelector('script');
  if (script) vm.runInContext(files[script.attrs.src.slice(1)].toString(), context);
  return {
    document, store, window: context, ph,
    // Every request of the page: its own fetches, the SDK script and the events the SDK sends.
    get requests() { return [...requests, ...ph.requests]; },
    choose: choice => document.querySelector(`[data-analytics-choice="${choice}"]`)?.fire('click'),
    click: () => document.querySelector('[data-cta]')?.fire('click'),
    submit: () => document.querySelector('form')?.fire('submit'),
    fireWindow: (type, event = {}) => listeners[type]?.(event),
    events: () => ph.sent,
  };
}
