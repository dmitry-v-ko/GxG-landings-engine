// Stand-in for PostHog's array.js in the vm browser harnesses. landing.js runs PostHog's official snippet, which
// inserts array.js and queues calls on a stub; this fake plays the SDK's part when the script "arrives": it runs the
// queued init (init_from_snippet), then the queued calls, other calls before capture calls as the real SDK does.
// It keeps the SDK's storage keys and its consent rule (with opt_out_capturing_by_default nothing is sent until
// opt_in_capturing, and the shared consent key is read on every capture), and passes every sent event through the
// configured before_send with the URL properties the real SDK adds.
// load "auto": array.js arrives right after the snippet's init; "manual": only when the test calls load().
export function installPosthog(context, { load = 'auto' } = {}) {
  const calls = [], sent = [], requests = [];
  let value, pending = false;
  const storage = () => context.localStorage;
  const attempt = fn => { try { return fn(); } catch { return undefined; } };
  function sdk() {
    let config, consentKey, persistKey;
    return {
      __SV: 1, __loaded: false,
      init(token, options) {
        calls.push(['init', token, options]);
        config = options; consentKey = `__ph_opt_in_out_${token}`; persistKey = `ph_${token}_posthog`;
        this.__loaded = true;
        return this;
      },
      opt_in_capturing(options) {
        calls.push(['opt_in_capturing', options]);
        attempt(() => storage().setItem(consentKey, '1'));
        if (!attempt(() => storage().getItem(persistKey))) attempt(() => storage().setItem(persistKey, JSON.stringify({ distinct_id: crypto.randomUUID() })));
      },
      opt_out_capturing() {
        calls.push(['opt_out_capturing']);
        attempt(() => storage().setItem(consentKey, '0'));
        attempt(() => storage().setItem(`${consentKey}_out_at`, String(Date.now())));
        attempt(() => storage().removeItem(persistKey));
      },
      reset() {
        calls.push(['reset']);
        attempt(() => storage().removeItem(persistKey));
        attempt(() => storage().removeItem(consentKey));
      },
      capture(event, properties) {
        calls.push(['capture', event, properties]);
        if (attempt(() => storage().getItem(consentKey)) !== '1') return;
        const distinct_id = JSON.parse(attempt(() => storage().getItem(persistKey)) ?? '{}').distinct_id;
        const href = context.location.origin + context.location.pathname + context.location.search + '#section';
        const result = config.before_send({
          event, distinct_id,
          properties: { ...structuredClone(properties), $current_url: href, $referrer: context.document.referrer, $pathname: context.location.pathname },
          $set_once: { $initial_current_url: href, $initial_referrer: context.document.referrer },
        });
        if (!result) return;
        sent.push(result);
        requests.push({ url: `${config.api_host}/i/v0/e/`, body: result });
      },
    };
  }
  function arrive() {
    pending = false;
    const stub = value, instance = sdk();
    value = instance;
    for (const [token, options] of stub?._i ?? []) instance.init(token, options);
    if (!instance.__loaded) return;
    const queued = [...stub];
    const isCapture = ([name]) => name.includes('capture');
    for (const [name, ...args] of [...queued.filter(c => !isCapture(c)), ...queued.filter(isCapture)]) instance[name](...args);
  }
  Object.defineProperty(context, 'posthog', {
    configurable: true,
    get() { if (pending && load === 'auto' && value?._i?.length) arrive(); return value; },
    set(v) { value = v; },
  });
  return {
    calls, sent, requests,
    // The snippet inserts its script before the page's first script.
    scripts: () => [{ parentNode: { insertBefore(script) { requests.push({ url: script.src }); if (/\/static\/array\.js$/.test(script.src)) pending = true; } } }],
    load: arrive,
    initOptions: () => calls.find(c => c[0] === 'init')?.[2],
    named: name => calls.filter(c => c[0] === name),
  };
}
