import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { proposePublish, preparePublication, planUrls, validatePublishInput, isPageCode } from "../../src/core/publish.mjs";
import { canonicalHash } from "../../src/core/canonical.mjs";

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/core/${name}.json`, import.meta.url)));
const request = () => fixture("request");
const context = () => ({
  profile: { client_id: "reverse", version: 1, locales: ["ru", "en"], images: [{ id: "hero-phone", kind: "screen" }, { id: "video", kind: "video" }], publishing: { base_url: "https://profile-untrusted.test" } },
  binding: { clientId: "reverse", baseUrl: "https://example.test" },
  profileChecksum: "a".repeat(64), catalogue: fixture("catalogue"),
  identity: { tenant_id: "t-pilot", principal: "agent:t-pilot:test" },
  connectionId: "landing-pilot",
});

// Models EFF-08 at the persistence boundary; production delegates atomic deduplication to Hub.
class FakeIntentStore {
  records = new Map();
  calls = [];
  async create(intent) {
    this.calls.push(structuredClone(intent));
    const key = JSON.stringify([intent.requester.tenant_id, intent.requester.principal, intent.idempotency_key]);
    const old = this.records.get(key);
    if (old && old.hash !== intent.canonical_args_hash) throw Object.assign(new Error("Idempotency mismatch"), { code: "conflict", retryable: false });
    if (old) return old.result;
    const result = { intent_id: `intent-${this.records.size + 1}`, status: "pending_approval" };
    this.records.set(key, { hash: intent.canonical_args_hash, result });
    return result;
  }
}

const invalid = [
  ["unknown type", "variants[0].sections[0].type", (r) => { r.variants[0].sections[0].type = "unknown"; }],
  ["unknown variant", "variants[0].sections[0].variant", (r) => { r.variants[0].sections[0].variant = "unknown"; }],
  ["hidden field", "variants[0].sections[0].content.eyebrow", (r) => { r.variants[0].sections[0].content.eyebrow = "Hidden"; }],
  ["unknown image", "variants[0].sections[0].content.media.image", (r) => { r.variants[0].sections[0].content.media.image = "absent"; }],
  ["wrong image kind", "variants[0].sections[0].content.media.image", (r) => { r.variants[0].sections[0].content.media.image = "video"; }],
  ["external media URL", "variants[0].sections[0].content.media.image", (r) => { r.variants[0].sections[0].content.media.image = "https://evil.test/pixel"; }],
  ["long text", "variants[0].sections[0].content.title", (r) => { r.variants[0].sections[0].content.title = "x".repeat(121); }],
  ["duplicate variant", "variants[1].key", (r) => { r.variants.push(structuredClone(r.variants[0])); }],
  ["unknown argument", "approved", (r) => { r.approved = true; }],
  ["identity argument", "tenant_id", (r) => { r.tenant_id = "other"; }],
  ["unsupported locale", "variants[0].locale", (r) => { r.variants[0].locale = "de"; }],
  ["nested unknown", "variants[0].seo.html", (r) => { r.variants[0].seo.html = "<b>bad</b>"; }],
  ["button URL", "variants[0].sections[0].content.buttons[0].action", (r) => { r.variants[0].sections[0].content.buttons[0].action = "javascript:alert(1)"; }],
  ["unknown option", "variants[0].sections[0].options.script", (r) => { r.variants[0].sections[0].options = { script: "bad" }; }],
  ["wrong option", "variants[0].sections[0].options.align", (r) => { r.variants[0].sections[0].options = { align: "outside" }; }],
  ["wrong content type", "variants[0].sections[0].content.title", (r) => { r.variants[0].sections[0].content.title = { html: "bad" }; }],
  ["missing content", "variants[0].sections[1].content.button", (r) => { delete r.variants[0].sections[1].content.button; }],
];
for (const [name, field, mutate] of invalid) {
  test(`[AC-4] ${name} reports its field before creating any intent`, async () => {
    const input = request(); mutate(input);
    const intentStore = new FakeIntentStore();
    await assert.rejects(proposePublish(input, { ...context(), intentStore }), (error) => {
      assert.equal(error.code, "invalid_input");
      assert.equal(error.retryable, false);
      assert.equal(error.details.field, field);
      assert.ok(error.message.includes(field));
      return true;
    });
    assert.equal(intentStore.calls.length, 0);
  });
}

test("[AC-4] rejects invalid slugs, counts and missing required fields", () => {
  for (const slug of ["", "../x", "x/y", "x%2Fy", "-x", "x-", "x--y", "X", "é", "x\n", "x".repeat(41)]) {
    for (const field of ["client_ref", "hypothesis", "variant"]) {
      const r = request();
      if (field === "hypothesis") r.hypothesis.key = slug;
      else if (field === "variant") r.variants[0].key = slug;
      else r.client_ref = slug;
      assert.throws(() => validatePublishInput(r, context()), { code: "invalid_input" });
    }
  }
  for (const mutate of [r => { r.variants = []; }, r => { r.variants = Array.from({ length: 5 }, (_, i) => ({ ...r.variants[0], key: `v${i}` })); }, r => { delete r.hypothesis; }, r => { r.profile_version = 0; }, r => { r.profile_version = 1.5; }]) {
    const r = request(); mutate(r);
    assert.throws(() => validatePublishInput(r, context()), { code: "invalid_input" });
  }
});

test("[AC-4] validates section order and exactly one h1 from manifests", () => {
  for (const mutate of [r => r.variants[0].sections.reverse(), r => r.variants[0].sections.pop(), r => r.variants[0].sections.splice(1, 0, structuredClone(r.variants[0].sections[0]))]) {
    const r = request(); mutate(r);
    assert.throws(() => validatePublishInput(r, context()), { code: "invalid_input" });
  }
  for (const count of [0, 2]) {
    const ctx = context(); ctx.catalogue.types[0].variants[0].h1_count = count;
    assert.throws(() => validatePublishInput(request(), ctx), { code: "invalid_input" });
  }
});

test("[AC-4] checks nested catalogue arrays and accepts literal text for escaped rendering", () => {
  const r = request();
  r.variants[0].sections.splice(1, 0, { type: "faq", variant: "list", content: { items: [{ question: "Why?", answer: '<script>alert(1)</script> " onmouseover="x' }] } });
  const validated = validatePublishInput(r, context());
  assert.deepEqual(validated, r);
  r.variants[0].sections[1].content.items[0].answer = "x".repeat(2001);
  assert.throws(() => validatePublishInput(r, context()), { code: "invalid_input" });
});

test("[AC-5] A/B requires two variants and never stores an invalid request", async () => {
  const r = request(); r.analytics.ab = true;
  const intentStore = new FakeIntentStore();
  await assert.rejects(proposePublish(r, { ...context(), intentStore }), { code: "invalid_input" });
  assert.equal(intentStore.calls.length, 0);
  r.variants.push({ ...structuredClone(r.variants[0]), key: "b" });
  assert.equal((await proposePublish(r, { ...context(), intentStore })).status, "pending_approval");
});

test("[AC-7] same requester and key return one intent; changed text conflicts", async () => {
  const ctx = { ...context(), intentStore: new FakeIntentStore() };
  const r = request();
  const first = await proposePublish(r, ctx);
  const second = await proposePublish(structuredClone(r), ctx);
  assert.equal(first.intent_id, second.intent_id);
  const sent = ctx.intentStore.calls[0];
  assert.deepEqual(sent.requester, ctx.identity);
  assert.equal(sent.idempotency_key, "hyp:ex-spend:v1");
  assert.equal(sent.resource_id, "landing:landing-pilot/client/reverse");
  assert.equal(sent.canonical_args_hash, canonicalHash({ tool_key: "landing.page.propose_publish", tool_version: "1.0.0", tenant_id: "t-pilot", connection_id: "landing-pilot", resource_id: "landing:landing-pilot/client/reverse", args: sent.canonical_args }));
  r.variants[0].sections[0].content.title = "Changed";
  await assert.rejects(proposePublish(r, ctx), { code: "conflict" });
  const other = await proposePublish(r, { ...ctx, identity: { ...ctx.identity, principal: "agent:t-pilot:other" } });
  assert.notEqual(other.intent_id, first.intent_id);
});

test("[AC-7] pins versions and checksum, normalizes text, and hashes changes to every pin", () => {
  const r = request(); r.variants[0].seo.title = "Cafe\u0301";
  const original = structuredClone(r);
  const prepared = preparePublication(r, context());
  assert.deepEqual(r, original);
  assert.equal(prepared.intent.canonical_args.profile_version, 1);
  assert.equal(prepared.intent.canonical_args.profile_checksum, "a".repeat(64));
  assert.equal(prepared.intent.canonical_args.catalogue_version, "fixture-1");
  assert.equal(prepared.intent.canonical_args.variants[0].seo.title, "Café");
  assert.ok(JSON.stringify(prepared.preview).includes("Café"));
  for (const mutate of [ctx => { ctx.profile.version = 2; }, ctx => { ctx.profileChecksum = "b".repeat(64); }, ctx => { ctx.catalogue.catalogue_version = "fixture-2"; }]) {
    const ctx = context(); mutate(ctx);
    assert.notEqual(preparePublication(r, ctx).intent.canonical_args_hash, prepared.intent.canonical_args_hash);
  }
  r.profile_version = 2;
  assert.throws(() => preparePublication(r, context()), { code: "conflict" });
});

test("[AC-8] plans distinct URLs from the engine binding and ignores the profile base URL", async () => {
  const r = request(); r.variants.push({ ...structuredClone(r.variants[0]), key: "b" });
  const result = await proposePublish(r, { ...context(), intentStore: new FakeIntentStore() });
  assert.equal(result.landing_id, "reverse/ex-spend");
  assert.deepEqual(result.planned_urls, { a: "https://example.test/h/ex-spend/a/", b: "https://example.test/h/ex-spend/b/" });
});

test("[AC-8] URL planning preserves a configured base path and rejects unsafe bases", () => {
  const r = request();
  assert.deepEqual(planUrls(r, { clientId: "reverse", baseUrl: "https://example.test/site/" }), { a: "https://example.test/site/h/ex-spend/a/" });
  for (const base of ["http://example.test", "https://user:pass@example.test", "https://example.test/?x=1", "https://example.test/#x", "https://example.test/../x", "https://example.test/%2e%2e", "https://example.test\\evil", "https://example.test/\n"]) {
    assert.throws(() => planUrls(r, { clientId: "reverse", baseUrl: base }), { code: "invalid_input" });
  }
});

test("[SHORT] page codes give /<code>/ URLs; malformed, reserved or incomplete codes are refused", () => {
  const route_key = `l-${"a".repeat(32)}-r-${"b".repeat(32)}`;
  const r = { ...request(), route_key }; r.variants.push({ ...structuredClone(r.variants[0]), key: "b" });
  const binding = { clientId: "reverse", baseUrl: "https://example.test/" };
  assert.deepEqual(planUrls(r, binding), { a: `https://example.test/h/${route_key}/a/`, b: `https://example.test/h/${route_key}/b/` });
  assert.deepEqual(planUrls({ ...r, page_codes: { a: "k3x9qa", b: "0abc12" } }, binding), { a: "https://example.test/k3x9qa/", b: "https://example.test/0abc12/" });
  for (const page_codes of [{ a: "k3x9qa", b: "k3x9qa" }, { a: "k3x9qa" }, { a: "k3x9qa", c: "0abc12" }, { a: "assets", b: "0abc12" }, { a: "abcdef", b: "0abc12" },
    { a: "K3X9QA", b: "0abc12" }, { a: "k3x9q", b: "0abc12" }, { a: "k3x9qa7", b: "0abc12" }, null, ["k3x9qa", "0abc12"]]) {
    assert.throws(() => planUrls({ ...r, page_codes }, binding), { code: "invalid_input" }, JSON.stringify(page_codes));
  }
  const { route_key: _, ...hypothesisRoute } = r;
  assert.throws(() => planUrls({ ...hypothesisRoute, page_codes: { a: "k3x9qa", b: "0abc12" } }, binding), { code: "invalid_input" });
  for (const reserved of ["h", "v", "api", "assets", "_astro", "_assets", "_tracking", "favicon.ico", "robots.txt", "sitemap.xml"]) assert.equal(isPageCode(reserved), false);
  assert.equal(isPageCode("k3x9qa"), true);
  assert.equal(isPageCode("health"), false);
});

test("[AC-8] refuses missing or mismatched engine bindings without falling back to the profile", async () => {
  for (const binding of [undefined, { clientId: "other", baseUrl: "https://other.test" }, { clientId: "reverse" }]) {
    const ctx = { ...context(), binding, intentStore: new FakeIntentStore() };
    await assert.rejects(proposePublish(request(), ctx), { code: "invalid_input" });
    assert.equal(ctx.intentStore.calls.length, 0);
  }
  const ctx = context();
  delete ctx.profile.publishing;
  assert.deepEqual(preparePublication(request(), ctx).planned_urls, { a: "https://example.test/h/ex-spend/a/" });
});

test("[AC-4] incomplete or unsupported catalogue rules fail closed before storage", async () => {
  for (const mutate of [
    c => { delete c.types[0].variants[0].shown_fields; },
    c => { delete c.types[0].variants[0].h1_count; },
    c => { c.types[0].content_schema.properties.title.format = "html"; },
    c => { c.types[0].content_schema.additionalProperties = true; },
    c => { delete c.types[0].content_schema.properties.title.maxLength; },
  ]) {
    const ctx = { ...context(), intentStore: new FakeIntentStore() }; mutate(ctx.catalogue);
    await assert.rejects(proposePublish(request(), ctx), { code: "internal_error" });
    assert.equal(ctx.intentStore.calls.length, 0);
  }
});

test("[AC-4] supports bounded catalogue fields referenced through local definitions", () => {
  const ctx = context();
  ctx.catalogue.types[0].content_schema.$defs = { title: { type: "string", minLength: 1, maxLength: 120 } };
  ctx.catalogue.types[0].content_schema.properties.title = { $ref: "#/$defs/title" };
  assert.equal(validatePublishInput(request(), ctx).client_ref, "reverse");
  const r = request(); r.variants[0].sections[0].content.title = "x".repeat(121);
  assert.throws(() => validatePublishInput(r, ctx), { code: "invalid_input" });
});

test("[AC-4] accepts four distinct variants and Unicode text at its code-point limit", () => {
  const r = request();
  r.variants[0].sections[0].content.title = "😀".repeat(120);
  r.variants[0].sections[0].options = { align: "left" };
  r.variants = ["a", "b", "c", "d"].map(key => ({ ...structuredClone(r.variants[0]), key }));
  assert.equal(validatePublishInput(r, context()).variants.length, 4);
  r.variants[0].sections[0].content.title += "😀";
  assert.throws(() => validatePublishInput(r, context()), { code: "invalid_input" });
});

test("[AC-4] raw publish JSON preserves numeric spelling validation", async () => {
  const input = JSON.stringify({ ...request(), profile_version: 1 }).replace('"profile_version":1', '"profile_version":1.0');
  const ctx = { ...context(), intentStore: new FakeIntentStore() };
  await assert.rejects(proposePublish(input, ctx), { code: "invalid_input" });
  assert.equal(ctx.intentStore.calls.length, 0);
  assert.equal((await proposePublish(JSON.stringify(request()), ctx)).intent_id, "intent-1");
});

test("[AC-4] rejects every C0 and C1 control in free text and request metadata before storage", async () => {
  const fields = [
    ["hypothesis.statement", (r, text) => { r.hypothesis.statement = text; }],
    ["variants[0].seo.title", (r, text) => { r.variants[0].seo.title = text; }],
    ["variants[0].seo.description", (r, text) => { r.variants[0].seo.description = text; }],
    ["variants[0].sections[0].content.title", (r, text) => { r.variants[0].sections[0].content.title = text; }],
    ["variants[0].sections[0].content.buttons[0].label", (r, text) => { r.variants[0].sections[0].content.buttons[0].label = text; }],
    ["variants[0].sections[1].content.items[0].answer", (r, text) => {
      r.variants[0].sections.splice(1, 0, { type: "faq", variant: "list", content: { items: [{ question: "Why?", answer: text }] } });
    }],
    ["idempotency_key", (r, text) => { r.idempotency_key = text; }],
    ["business_task_id", (r, text) => { r.business_task_id = text; }],
  ];
  const controls = [...Array.from({ length: 32 }, (_, i) => i), ...Array.from({ length: 33 }, (_, i) => 0x7f + i)];
  for (const code of controls) for (const [field, setText] of fields) {
    const r = request(); setText(r, `safe-text${String.fromCodePoint(code)}`);
    const ctx = { ...context(), intentStore: new FakeIntentStore() };
    await assert.rejects(proposePublish(JSON.stringify(r), ctx), (error) => {
      assert.equal(error.code, "invalid_input");
      assert.equal(error.details.field, field);
      return true;
    });
    assert.equal(ctx.intentStore.calls.length, 0);
  }
});

test("[AC-4] invalid pins, oversized previews and profile mismatches never create intents", async () => {
  for (const mutate of [
    (r, c) => { c.profile.client_id = "other"; },
    (r, c) => { c.profile.version = 0; },
    (r, c) => { c.profileChecksum = "bad"; },
    (r, c) => { c.profileChecksum = "a".repeat(64) + "\n"; },
    (r) => {
      r.variants[0].sections.splice(1, 0, ...Array.from({ length: 2 }, () => ({ type: "faq", variant: "list", content: { items: Array.from({ length: 8 }, () => ({ question: "?", answer: "x".repeat(2000) })) } })));
    },
  ]) {
    const r = request(); const ctx = { ...context(), intentStore: new FakeIntentStore() }; mutate(r, ctx);
    await assert.rejects(proposePublish(r, ctx), { code: "invalid_input" });
    assert.equal(ctx.intentStore.calls.length, 0);
  }
});

test("a profile without locales accepts any well-formed locale and still rejects a malformed one", () => {
  const { profile, catalogue } = context();
  delete profile.locales;
  const r = request();
  r.variants.forEach((v) => { v.locale = "en"; });
  assert.doesNotThrow(() => validatePublishInput(r, { profile, catalogue }));
  r.variants[0].locale = "EN";
  assert.throws(() => validatePublishInput(r, { profile, catalogue }), (e) => e.code === "invalid_input" && e.message.startsWith("variants[0].locale"));
  const narrowed = { ...profile, locales: ["ru"] };
  r.variants[0].locale = "en";
  assert.throws(() => validatePublishInput(r, { profile: narrowed, catalogue }), (e) => e.code === "invalid_input" && e.message.startsWith("variants[0].locale"));
});
