import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { installPosthog } from "./support/posthog-sdk.mjs";
const script = await readFile("public/landing.js", "utf8");
const tick = () => new Promise((r) => setImmediate(r));

// Minimal browser: only what landing.js touches.
function open({
  data = {},
  query = "",
  hostname = "landing.example",
  stored = {},
  storage = true,
  writable = true,
  store = new Map(Object.entries(stored)),
  gaNotice = true,
  referrer = "https://news.example/private?email=a@b.c",
  promise = null,
  subscribe = async () => Response.json({ ok: true }),
  sdkLoad = "auto",
} = {}) {
  const requests = [];
  const element = (dataset = {}) => {
    const listeners = {};
    return {
      dataset,
      hidden: true,
      textContent: "",
      focus() {},
      addEventListener: (type, fn) => (listeners[type] = fn),
      fire: (type) => listeners[type]({ preventDefault() {} }),
      querySelector: () => element(),
    };
  };
  const consent = element(),
    settings = element(),
    yes = element({ analyticsChoice: "yes" }),
    no = element({ analyticsChoice: "no" }),
    cta = element({ cta: "hero" }),
    form = Object.assign(element({ source: "hero" }), {
      reportValidity: () => true,
      elements: {
        email: { value: "person@example.com" },
        consent: { checked: true },
        website: { value: "" },
      },
    });
  if (!gaNotice) consent.querySelector = (s) => (s === "[data-consent-ga]" ? null : element());
  const windowListeners = {};
  const blocked = () => {
    throw Error("blocked");
  };
  const context = vm.createContext({
    document: {
      referrer,
      createElement: () => ({}),
      getElementsByTagName: () => ph.scripts(),
      head: { append() {} },
      body: {
        dataset: {
          version: "budget",
          campaign: "reverse_budget",
          preview: "false",
          demo: "false",
          environment: "staging",
          build: "build-1",
          design: "a",
          analytics: "",
          posthogKey: "phc_test",
          posthogHost: "https://eu.i.posthog.com",
          utmKnown: "tg meta paid",
          utmCampaigns: "h1 reverse_budget",
          ...data,
        },
      },
      querySelector: (s) =>
        ({ ".analytics-consent": consent, "[data-analytics-settings]": settings, ".promise": promise })[s] ?? null,
      querySelectorAll: (s) =>
        ({ "[data-analytics-choice]": [yes, no], "[data-cta]": [cta], ".signup": [form] })[s] ?? [],
    },
    location: { hostname, search: query, origin: "https://" + hostname, pathname: "/v/budget/" },
    localStorage: {
      get length() {
        if (!storage) blocked();
        return store.size;
      },
      key: (i) => [...store.keys()][i] ?? null,
      getItem: storage ? (k) => store.get(k) ?? null : blocked,
      setItem: storage && writable ? (k, v) => store.set(k, v) : blocked,
      removeItem: storage ? (k) => store.delete(k) : blocked,
    },
    fetch: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      return url === "/api/subscribe" ? subscribe() : Response.json({});
    },
    crypto,
    URL,
    URLSearchParams,
    AbortSignal,
    innerWidth: 390,
    matchMedia: () => ({ matches: true }),
    CustomEvent: class {},
    dispatchEvent() {},
    addEventListener: (type, fn) => (windowListeners[type] = fn),
  });
  context.window = context;
  const ph = installPosthog(context, { load: sdkLoad });
  vm.runInContext(script, context);
  return {
    consent, settings, yes, no, cta, form, store, window: context, ph,
    // Every request of the page: its own fetches, the SDK script and the events the SDK sends.
    get requests() {
      return [...requests, ...ph.requests];
    },
    fireWindow: (type, event = {}) => windowListeners[type]?.(event),
    events: () => ph.sent,
  };
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const phKeys = (store) => [...store.keys()].filter((k) => /^(?:__)?ph_|^reverse-ph-id$/.test(k));

test("accepted visitor loads the official PostHog SDK from the EU assets host and sends the documented fields", () => {
  const p = open({ query: "?utm_source=tg&utm_content=person@example.com&utm_term=a%2Bb&email=person@example.com" });
  assert.equal(p.consent.hidden, false);
  assert.equal(p.requests.length, 0);
  assert.equal(p.window.posthog, undefined);
  p.yes.fire("click");
  p.cta.fire("click");
  assert.equal(p.requests[0].url, "https://eu-assets.i.posthog.com/static/array.js");
  assert.deepEqual(p.ph.named("init").map((c) => c[1]), ["phc_test"]);
  const { before_send, ...options } = p.ph.initOptions();
  assert.equal(typeof before_send, "function");
  assert.deepEqual(plain(options), {
    api_host: "https://eu.i.posthog.com",
    ui_host: "https://eu.posthog.com",
    defaults: "2026-08-30",
    persistence: "localStorage",
    person_profiles: "identified_only",
    opt_out_capturing_by_default: true,
    opt_out_persistence_by_default: true,
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_exceptions: false,
    capture_performance: false,
    rageclick: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_conversations: true,
    disable_web_experiments: true,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,
    save_campaign_params: false,
    save_referrer: false,
  });
  assert.deepEqual(plain(p.ph.named("opt_in_capturing")), [["opt_in_capturing", { captureEventName: false }]]);
  assert.equal(p.ph.named("identify").length, 0);
  const [view, click] = p.events();
  assert.deepEqual([view.event, click.event], ["landing_view", "cta_click"]);
  assert.deepEqual(p.ph.named("capture").map((c) => c[1]), ["landing_view", "cta_click"]);
  assert.ok(view.distinct_id);
  assert.equal(view.distinct_id, click.distinct_id);
  assert.deepEqual(plain(click.properties), {
    utm_source: "tg",
    version: "budget",
    campaign: "reverse_budget",
    source: "hero",
    variant_id: "budget.a",
    design_variant: "a",
    environment: "staging",
    build_id: "build-1",
    referrer_host: "news.example",
    device_type: "mobile",
    $geoip_disable: true,
    $current_url: "https://landing.example/v/budget/",
    $referrer: "https://news.example",
    $pathname: "/v/budget/",
  });
  assert.deepEqual(plain(click.$set_once), { $initial_current_url: "https://landing.example/v/budget/", $initial_referrer: "https://news.example" });
  assert.ok(!JSON.stringify(p.events()).includes("@"));
  assert.ok(!JSON.stringify(p.events()).includes("private"));
});
test("the US host loads the SDK from the US assets host with the US interface", () => {
  const p = open({ data: { posthogHost: "https://us.i.posthog.com" }, stored: { "reverse-analytics": "yes" } });
  assert.equal(p.requests[0].url, "https://us-assets.i.posthog.com/static/array.js");
  assert.equal(p.ph.initOptions().api_host, "https://us.i.posthog.com");
  assert.equal(p.ph.initOptions().ui_host, "https://us.posthog.com");
});
test("before_send keeps URLs without query or fragment, referrers as their origin, and drops SDK campaign copies", () => {
  const p = open({ stored: { "reverse-analytics": "yes" } });
  const event = p.ph.initOptions().before_send({
    event: "landing_view",
    properties: {
      $current_url: "https://landing.example/v/budget/?email=person@example.com#x",
      $referrer: "https://mail.example/inbox/person@example.com?q=1",
      nested: { $initial_current_url: "http://landing.example/a#person@example.com" },
      $session_entry_url: "https://landing.example/v/budget/?utm_content=person@example.com",
      $session_entry_utm_content: "person@example.com",
      $session_entry_gclid: "x",
      source: "hero",
    },
    $set_once: { $initial_referrer: "https://news.example/path?x=1", $initial_utm_term: "person", $initial_person_info: { u: "https://a.example/?e=person@example.com" } },
  });
  assert.deepEqual(plain(event), {
    event: "landing_view",
    properties: {
      $current_url: "https://landing.example/v/budget/",
      $referrer: "https://mail.example",
      nested: { $initial_current_url: "http://landing.example/a" },
      $session_entry_url: "https://landing.example/v/budget/",
      source: "hero",
    },
    $set_once: { $initial_referrer: "https://news.example" },
  });
  assert.equal(p.ph.initOptions().before_send(null), null);
});
test("nothing is sent or stored without acceptance, a key or a published page", () => {
  for (const [name, options, act] of [
    ["no answer", {}],
    ["refusal", {}, (p) => p.no.fire("click")],
    ["earlier refusal", { stored: { "reverse-analytics": "no" } }],
    ["studio preview", { data: { preview: "true" } }, (p) => p.yes.fire("click")],
    ["local build", { data: { environment: "local" } }, (p) => p.yes.fire("click")],
    ["localhost", { hostname: "127.0.0.1" }, (p) => p.yes.fire("click")],
    ["no key", { data: { posthogKey: "" } }, (p) => p.yes.fire("click")],
  ]) {
    const p = open(options);
    act?.(p);
    p.cta.fire("click");
    assert.equal(p.requests.length, 0, name);
    assert.equal(p.window.posthog, undefined, name);
    assert.deepEqual(phKeys(p.store), [], name);
  }
});
test("withdrawal opts out, resets PostHog and deletes its storage", () => {
  const p = open({ stored: { "reverse-analytics": "yes", "reverse-ph-id": "old" } });
  assert.equal(p.events().length, 1);
  assert.ok(phKeys(p.store).length > 0);
  assert.ok(!p.store.has("reverse-ph-id"));
  assert.equal(p.settings.hidden, false);
  p.settings.fire("click");
  assert.equal(p.consent.hidden, false);
  p.no.fire("click");
  p.cta.fire("click");
  assert.equal(p.events().length, 1);
  assert.deepEqual(p.ph.calls.slice(-2).map((c) => c[0]), ["opt_out_capturing", "reset"]);
  assert.equal(p.ph.named("capture").length, 1);
  assert.deepEqual(phKeys(p.store), []);
  assert.equal(p.store.get("reverse-analytics"), "no");
  const requests = p.requests.length;
  p.cta.fire("click");
  p.fireWindow("pageshow");
  assert.equal(p.requests.length, requests);
  assert.equal(p.ph.named("opt_out_capturing").length, 1);
});
test("re-consent opts in again with a new ID and never repeats landing_view", () => {
  const p = open({ stored: { "reverse-analytics": "yes" } });
  const id = p.events()[0].distinct_id;
  p.no.fire("click");
  p.yes.fire("click");
  p.yes.fire("click");
  p.cta.fire("click");
  assert.deepEqual(p.events().map((e) => e.event), ["landing_view", "cta_click"]);
  assert.notEqual(p.events()[1].distinct_id, id);
  assert.equal(p.ph.named("init").length, 1);
  assert.equal(p.requests.filter((r) => r.url.endsWith("/array.js")).length, 1);
  assert.equal(p.ph.named("opt_in_capturing").length, 2);
});
test("a refusal before the SDK arrives drops the queued init, so the SDK starts nothing", () => {
  const p = open({ sdkLoad: "manual" });
  p.yes.fire("click");
  p.no.fire("click");
  p.ph.load();
  p.cta.fire("click");
  assert.deepEqual(p.ph.calls, []);
  assert.deepEqual(p.events(), []);
  assert.deepEqual(phKeys(p.store), []);
  p.yes.fire("click");
  p.cta.fire("click");
  assert.equal(p.ph.named("init").length, 1);
  assert.deepEqual(p.events().map((e) => e.event), ["landing_view", "cta_click"]);
});
test("an early refusal never makes Google Analytics count the view twice", () => {
  const p = open({ sdkLoad: "manual", data: { analytics: "G-TEST" } });
  p.yes.fire("click");
  p.no.fire("click");
  p.ph.load();
  p.yes.fire("click");
  const views = [...p.window.dataLayer].filter((a) => a[0] === "event" && a[1] === "landing_view");
  assert.equal(views.length, 1);
  assert.deepEqual(p.events(), []);
});
test("blocked storage sends nothing, because a refusal could not reach other tabs", () => {
  for (const options of [{ storage: false }, { writable: false }]) {
    const p = open(options);
    p.yes.fire("click");
    p.cta.fire("click");
    assert.equal(p.requests.length, 0);
  }
});
test("a saved acceptance sends nothing while storage cannot be written", () => {
  for (const stored of [
    { "reverse-analytics": "yes" },
    { "reverse-analytics": "yes", "reverse-ph-id": "old" },
  ]) {
    const p = open({ writable: false, stored, data: { analytics: "G-TEST" } });
    p.cta.fire("click");
    assert.equal(p.requests.length, 0);
    assert.equal(p.window.dataLayer, undefined);
  }
});
test("the storage write check does not make open tabs wake each other forever", () => {
  const p = open({ stored: { "reverse-analytics": "yes" } });
  let writes = 0;
  p.window.localStorage.setItem = () => writes++;
  p.fireWindow("storage", { key: "reverse-storage-check" });
  assert.equal(writes, 0);
});
test("a refusal in one tab stops every open tab, even before it is notified", async () => {
  const store = new Map();
  const a = open({ store }),
    b = open({ store });
  a.yes.fire("click");
  b.yes.fire("click");
  const id = a.events()[0].distinct_id;
  b.no.fire("click");
  a.cta.fire("click");
  await a.form.fire("submit");
  b.cta.fire("click");
  assert.deepEqual(a.events().map((e) => e.event), ["landing_view"]);
  assert.deepEqual(b.events().map((e) => e.event), ["landing_view"]);
  assert.deepEqual(phKeys(store), []);
  a.yes.fire("click");
  a.cta.fire("click");
  assert.equal(a.events().at(-1).event, "cta_click");
  assert.notEqual(a.events().at(-1).distinct_id, id);
});
test("a tab that slept through a refusal and a new acceptance drops the old browser ID", () => {
  const store = new Map();
  const a = open({ store }),
    b = open({ store });
  a.yes.fire("click");
  const id = a.events()[0].distinct_id;
  b.no.fire("click");
  b.yes.fire("click");
  a.cta.fire("click");
  assert.notEqual(a.events().at(-1).distinct_id, id);
  assert.equal(a.events().at(-1).distinct_id, JSON.parse(store.get("ph_phc_test_posthog")).distinct_id);
});
test("a refusal in another tab switches Google Analytics off without a click", () => {
  for (const type of ["storage", "pageshow"]) {
    const store = new Map();
    const a = open({ store, data: { analytics: "G-TEST" } }),
      b = open({ store });
    a.yes.fire("click");
    assert.equal(a.window["ga-disable-G-TEST"], false);
    const sent = a.window.dataLayer.length;
    b.no.fire("click");
    a.fireWindow(type);
    assert.equal(a.window["ga-disable-G-TEST"], true, type);
    a.cta.fire("click");
    assert.equal(a.window.dataLayer.length, sent);
  }
});
test("a refusal that cannot be written still removes the saved acceptance", () => {
  const store = new Map([["reverse-analytics", "yes"], ["reverse-ph-id", "old"]]);
  const a = open({ store });
  a.window.localStorage.setItem = () => {
    throw Error("blocked");
  };
  a.no.fire("click");
  a.cta.fire("click");
  assert.equal(a.events().length, 1);
  assert.equal(store.size, 0);
});
test("a page without the Google Analytics notice still tracks and accepts forms", async () => {
  const p = open({ gaNotice: false });
  p.yes.fire("click");
  p.cta.fire("click");
  await p.form.fire("submit");
  assert.deepEqual(p.events().map((e) => e.event), ["landing_view", "cta_click", "lead_submitted"]);
});
test("analytics gets only known UTM identifiers or other; never utm_term or utm_content", async () => {
  const sent = (query) => open({ query, stored: { "reverse-analytics": "yes" } }).events()[0].properties;
  for (const value of ["example.surname", "Example Surname", "79161234567", "person@example.com", "ivanov", "reverse_budget2"])
    for (const k of ["utm_source", "utm_medium", "utm_campaign"])
      assert.equal(sent(`?${k}=${encodeURIComponent(value)}`)[k], "other", `${k}=${value}`);
  assert.deepEqual(
    Object.entries(sent("?utm_source=meta&utm_medium=paid&utm_campaign=reverse_budget")).filter(([k]) => k.startsWith("utm_")),
    [["utm_source", "meta"], ["utm_medium", "paid"], ["utm_campaign", "reverse_budget"]],
  );
  for (const value of ["example.surname", "meta", "pabcdefghijklmnop"]) {
    const props = sent(`?utm_term=${value}&utm_content=${value}`);
    assert.equal(props.utm_term, undefined);
    assert.equal(props.utm_content, undefined);
  }
  // Campaign identifiers count only for utm_campaign: as a source or medium they are "other".
  assert.equal(sent("?utm_source=reverse_budget").utm_source, "other");
  assert.equal(sent("?utm_medium=h1").utm_medium, "other");
  assert.equal(sent("?utm_campaign=meta").utm_campaign, "meta");
  assert.equal(sent("?utm_content=pabcdefghijklmnop").pair_id, "pabcdefghijklmnop");
  assert.equal(sent("?utm_content=example.surname").pair_id, undefined);
  assert.equal(sent("?ad_id=120212345678901234").ad_id, "120212345678901234");
  for (const value of ["381641234567", "+381641234567", "123456789012345", "12021234567890123x", "person@example.com", "{{ad.id}}"])
    assert.equal(sent(`?ad_id=${encodeURIComponent(value)}`).ad_id, undefined, value);
  assert.equal(open({ data: { utmKnown: undefined }, query: "?utm_source=meta", stored: { "reverse-analytics": "yes" } }).events()[0].properties.utm_source, "other");
});
test("free text from the URL never reaches PostHog, while the lead form keeps the full UTM", async () => {
  const p = open({
    query: "?utm_term=example.surname&utm_source=meta&utm_medium=example.surname&utm_campaign=" + "a".repeat(65),
    stored: { "reverse-analytics": "yes" },
    subscribe: async () => Response.json({ ok: true, saved: "loops" }),
  });
  await p.form.fire("submit");
  await tick();
  const events = p.events();
  assert.deepEqual(events.map((e) => e.event), ["landing_view", "lead_submitted", "lead_saved"]);
  for (const e of events) {
    assert.equal(e.properties.utm_source, "meta");
    assert.equal(e.properties.utm_medium, "other");
    assert.equal(e.properties.utm_campaign, "other");
    assert.equal(e.properties.utm_term, undefined);
  }
  assert.ok(!JSON.stringify(events).includes("surname"));
  const lead = p.requests.find((r) => r.url === "/api/subscribe").body;
  assert.equal(lead.utm.utm_term, "example.surname");
  assert.equal(lead.utm.utm_medium, "example.surname");
  assert.equal(lead.build, "build-1");
});
test("demo pages measure visits but never call the lead endpoint", async () => {
  const p = open({ data: { demo: "true" }, stored: { "reverse-analytics": "yes" } });
  await p.form.fire("submit");
  assert.ok(!p.requests.some((r) => r.url === "/api/subscribe"));
  assert.deepEqual(p.events().map((e) => e.event), ["landing_view", "lead_failed"]);
  assert.equal(p.events()[1].properties.failure_reason, "demo_mode");
  assert.ok(!JSON.stringify(p.requests).includes("person@"));
});
test("lead events carry no email and only known failure reasons", async () => {
  for (const [subscribe, event, reason] of [
    [async () => Response.json({ ok: true }), "lead_submitted", undefined],
    [async () => Response.json({ error: "delivery_failed" }, { status: 502 }), "lead_failed", "delivery_failed"],
    [async () => Response.json({ error: "person@example.com" }, { status: 400 }), "lead_failed", "other"],
    [async () => { throw new TypeError("person@example.com"); }, "lead_failed", "network"],
  ]) {
    const p = open({ stored: { "reverse-analytics": "yes" }, subscribe });
    await p.form.fire("submit");
    await tick();
    const last = p.events().at(-1);
    assert.equal(last.event, event);
    assert.equal(last.properties.failure_reason, reason);
    assert.ok(!JSON.stringify(p.events()).includes("@"));
  }
});
test("lead_saved follows only a confirmed Loops write and carries no email", async () => {
  const p = open({
    query: "?utm_source=meta&utm_campaign=h1&utm_content=pabcdefghijklmnop",
    stored: { "reverse-analytics": "yes" },
    subscribe: async () => Response.json({ ok: true, saved: "loops", waitlist_id: "contact_123" }),
  });
  await p.form.fire("submit");
  await tick();
  const events = p.events();
  assert.deepEqual(events.map((e) => e.event), ["landing_view", "lead_submitted", "lead_saved"]);
  const saved = events.at(-1).properties;
  assert.equal(saved.version, "budget");
  assert.equal(saved.campaign, "reverse_budget");
  assert.equal(saved.variant_id, "budget.a");
  assert.equal(saved.utm_source, "meta");
  assert.equal(saved.utm_content, undefined);
  assert.equal(saved.pair_id, "pabcdefghijklmnop");
  assert.equal(saved.waitlist_id, "contact_123");
  assert.equal(events[0].properties.waitlist_id, undefined);
  assert.ok(!JSON.stringify(events).includes("@"));
  assert.ok(!JSON.stringify(events).includes("person@example.com"));
  const plain = open({ stored: { "reverse-analytics": "yes" } });
  await plain.form.fire("submit");
  await tick();
  assert.ok(!plain.events().some((e) => e.event === "lead_saved"));
});
test("the second sentence of the promise becomes the accent and no text is lost", () => {
  for (const [text, accent] of [
    ["Вы видите варианты. Вы решаете.", "Вы решаете."],
    ["Новые приоритеты — с ясной картиной денег.", undefined],
  ]) {
    let parts = [text];
    open({ promise: { textContent: text, replaceChildren: (...nodes) => (parts = nodes) } });
    assert.equal(parts.map((n) => n.textContent ?? n).join(""), text);
    assert.equal(parts[1]?.textContent, accent);
  }
});
