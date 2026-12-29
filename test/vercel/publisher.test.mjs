import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertEffectResult, assertReconcileResult } from "./hub-schema.mjs";

const mod = await import("../../src/adapters/vercel/index.mjs").catch(() => ({}));
const bindings = { reverse: { projectId: "prj_test", orgId: "team_test", baseUrl: "https://example.test" } };
export const html = '<body data-posthog-key="phc_public" data-posthog-host="https://eu.i.posthog.com"><script src="/landing.js"></script><div class="analytics-consent"></div></body>';
const publication = (key, intentId = `intent-${key}`) => ({ clientId: "reverse", intentId, files: { [`h/${key}/a/index.html`]: `${html}<!-- ${key} -->`, "landing.js": "// tracking" }, inputs: { hypothesis: key, profile_version: 1, catalogue_version: "1" } });
async function fixture(t) {
  assert.equal(typeof mod.FakePublisher, "function");
  const stateDirectory = await mkdtemp(join(tmpdir(), "gxg-publisher-"));
  t.after(() => rm(stateDirectory, { recursive: true, force: true }));
  return { stateDirectory, publisher: new mod.FakePublisher({ stateDirectory, bindings }) };
}

test("[AC-14] publication retains previous pages, private inputs and verifies every live URL", async t => {
  const { publisher, stateDirectory } = await fixture(t);
  await publisher.deploy(publication("budget"));
  publisher.provider.verified.length = 0;
  const result = await publisher.deploy(publication("ex-spend"));
  assert.deepEqual(result.urls, ["https://example.test/h/ex-spend/a/"]);
  const live = await publisher.liveSet({ clientId: "reverse" });
  assert.deepEqual(live.landings.map(p => p.inputs.hypothesis), ["budget", "ex-spend"]);
  assert.deepEqual(publisher.provider.verified, ["https://example.test/h/budget/a/", "https://example.test/h/ex-spend/a/"]);
  const deployed = publisher.provider.deployments.at(-1);
  assert.deepEqual(Object.keys(deployed.files).sort(), ["h/budget/a/index.html", "h/ex-spend/a/index.html", "landing.js"]);
  assert.ok(!JSON.stringify(deployed.files).includes("intent-budget"));
  assert.ok(!JSON.stringify(deployed.files).includes("profile_version"));
  assert.equal((await stat(join(stateDirectory, "reverse.json"))).mode & 0o777, 0o600);
  assert.equal((await stat(stateDirectory)).mode & 0o777, 0o700);
  assert.match(await readFile(join(stateDirectory, "reverse.json"), "utf8"), /intent-budget/);
});

test("published search returns live unpaired pages newest first and leaves pending pages out", async t => {
  const { publisher } = await fixture(t);
  const legacy = publication("budget");
  legacy.files["h/budget/a/index.html"] = "<title>Income &amp; expenses</title>" + html.replace("<body", '<body data-campaign="old-budget"');
  await publisher.deploy({ ...legacy, inputs: null });
  await publisher.deploy({ ...publication("l-original-revision"), inputs: {
    hypothesis: { key: "original-site" }, variants: [{ key: "a", seo: { title: "ReVerse Personal Finance" } }],
    utm_campaign: "l-original", private_note: "hidden",
  } });
  const production = publisher.provider.productionByClient.get("reverse");
  publisher.provider.loseCreateResponse = true;
  await assert.rejects(publisher.deploy(publication("pending")), { code: "outcome_unknown" });

  const search = args => publisher.searchPublished({ clientId: "reverse", ...args });
  await assert.rejects(search(), { code: "temporarily_unavailable" });
  publisher.provider.productionByClient.set("reverse", production);
  const latest = await search({ limit: 1 });
  const current = { url: "https://example.test/h/l-original-revision/a/", hypothesis: "original-site", variant: "a",
    title: "ReVerse Personal Finance", utm_campaign: "l-original" };
  assert.deepEqual(latest, { pages: [current], next_offset: 1 });
  assert.deepEqual(await search({ query: "ORIGINAL finance" }), { pages: [current], next_offset: null });
  const older = { pages: [{ url: "https://example.test/h/budget/a/", hypothesis: "budget", variant: "a",
    title: "Income & expenses", utm_campaign: "old-budget" }], next_offset: null };
  assert.deepEqual(await search({ offset: latest.next_offset }), older);
  assert.deepEqual(await search({ query: "income old-budget" }), older);
});

test("the waitlist function under api/ is replaced by the newest publication; pages stay immutable", async t => {
  const { publisher } = await fixture(t);
  const withApi = (key, handler) => { const p = publication(key); p.files["api/subscribe.mjs"] = handler; return p; };
  await publisher.deploy(withApi("budget", "// v1"));
  await publisher.deploy(withApi("ex-spend", "// v2"));
  const live = await publisher.liveSet({ clientId: "reverse" });
  assert.equal(live.files["api/subscribe.mjs"].toString(), "// v2");
  assert.ok(live.files["h/budget/a/index.html"]);
  const page = withApi("other", "// v3");
  page.files["h/budget/a/index.html"] = html + "changed";
  await assert.rejects(publisher.deploy(page), { code: "conflict" });
  const rebuilt = await publisher.deploy({ clientId: "reverse", intentId: "intent-new", inputs: { hypothesis: "new" },
    catalogue: { build: async inputs => ({ [`h/${inputs.hypothesis}/a/index.html`]: `${html}<!-- ${inputs.hypothesis} -->`, "landing.js": "// tracking" }) } });
  assert.deepEqual(rebuilt.urls, ["https://example.test/h/new/a/"]);
  assert.equal((await publisher.liveSet({ clientId: "reverse" })).files["api/subscribe.mjs"].toString(), "// v2");
});

test("[AC-14] production drift and unknown unmanaged production stop before any deployment", async t => {
  const { publisher } = await fixture(t);
  publisher.provider.productionByClient.set("reverse", { id: "outside", meta: {} });
  await assert.rejects(publisher.deploy(publication("budget")), e => e.code === "conflict" && e.outcome === "failed_before_effect");
  assert.equal(publisher.provider.deployments.length, 0);
  publisher.provider.productionByClient.delete("reverse");
  await publisher.deploy(publication("budget"));
  publisher.provider.productionByClient.get("reverse").meta.gxg_build_id = "outside";
  await assert.rejects(publisher.deploy(publication("ex-spend")), e => e.code === "conflict");
  assert.equal(publisher.provider.deployments.length, 1);
});

test("[AC-14] independent publisher instances serialize a client and cannot drop a concurrent page", async t => {
  const { publisher, stateDirectory } = await fixture(t);
  const second = new mod.FakePublisher({ stateDirectory, bindings, provider: publisher.provider });
  await Promise.all([publisher.deploy(publication("budget")), second.deploy(publication("ex-spend"))]);
  assert.equal((await publisher.liveSet({ clientId: "reverse" })).landings.length, 2);
  assert.equal(Object.keys(publisher.provider.deployments.at(-1).files).length, 3);
});

test("[AC-15] intent metadata, successful effect envelope and duplicate intent fence", async t => {
  const { publisher } = await fixture(t);
  const input = publication("budget");
  const result = await mod.executePublication(publisher, input);
  assertEffectResult(result);
  assert.deepEqual(result, { operation_id: "intent-budget", status: "succeeded", reconciliation_required: false, effect_ref: publisher.provider.deployments[0].meta.gxg_build_id, provider_receipt_ref: "dpl_1" });
  assert.equal(publisher.provider.deployments[0].meta.gxg_intent_id, "intent-budget");
  await publisher.deploy(input);
  assert.equal(publisher.provider.deployments.length, 1);
  await assert.rejects(publisher.deploy({ ...input, files: { "h/budget/a/index.html": html + "changed" } }), { code: "conflict" });
  const reconciled = await mod.reconcilePublication(publisher, { intent_id: "intent-budget", execution_id: "exec-1" });
  assertReconcileResult(reconciled);
  assert.deepEqual(reconciled, { intent_id: "intent-budget", execution_id: "exec-1", finding: "executed", provider_operation_id: "dpl_1" });
  const absent = await mod.reconcilePublication(publisher, { intent_id: "missing", execution_id: "exec-2" });
  assertReconcileResult(absent);
  assert.equal(absent.finding, "not_executed");
});

test("[AC-16] lost deploy response is nonretryable and a restarted publisher only reconciles", async t => {
  const { publisher, stateDirectory } = await fixture(t);
  publisher.provider.loseCreateResponse = true;
  await assert.rejects(publisher.deploy(publication("budget")), e => e.code === "outcome_unknown" && e.retryable === false);
  const restarted = new mod.FakePublisher({ stateDirectory, bindings, provider: publisher.provider });
  const outcome = await mod.executePublication(restarted, publication("budget"));
  assertEffectResult(outcome);
  assert.equal(outcome.status, "outcome_unknown");
  assert.equal(outcome.reconciliation_required, true);
  await assert.rejects(restarted.deploy(publication("ex-spend")), { code: "outcome_unknown" });
  assert.equal(publisher.provider.deployments.length, 1);
  assert.equal((await mod.reconcilePublication(restarted, { intent_id: "intent-budget", execution_id: "exec-1" })).finding, "executed");
  assert.equal((await restarted.liveSet({ clientId: "reverse" })).landings.length, 1);
  await restarted.deploy(publication("budget"));
  assert.equal(publisher.provider.deployments.length, 1);
});

test("[AC-15] building, unpromoted, failed and unreachable providers reconcile as unknown", async t => {
  const { publisher } = await fixture(t);
  await publisher.deploy(publication("budget"));
  for (const state of ["BUILDING", "ERROR", "CANCELED"]) {
    publisher.provider.deployments[0].readyState = state;
    assert.equal((await mod.reconcilePublication(publisher, { intent_id: "intent-budget", execution_id: "e" })).finding, "unknown");
  }
  publisher.provider.deployments[0].readyState = "READY";
  publisher.provider.deployments[0].promoted = false;
  assert.equal((await mod.reconcilePublication(publisher, { intent_id: "intent-budget", execution_id: "e" })).finding, "unknown");
  publisher.provider.unavailable = true;
  const unknown = await mod.reconcilePublication(publisher, { intent_id: "missing", execution_id: "e" });
  assertReconcileResult(unknown);
  assert.equal(unknown.finding, "unknown");
});

test("[AC-14] a broken old URL prevents success and blocks later publishes until repair", async t => {
  const { publisher } = await fixture(t);
  await publisher.deploy(publication("budget"));
  publisher.provider.brokenUrls.add("https://example.test/h/budget/a/");
  publisher.provider.verified.length = 0;
  assert.equal((await mod.executePublication(publisher, publication("ex-spend"))).status, "outcome_unknown");
  assert.deepEqual(publisher.provider.verified, ["https://example.test/h/budget/a/", "https://example.test/h/ex-spend/a/"]);
  assert.equal((await publisher.liveSet({ clientId: "reverse" })).landings.length, 1);
  assert.equal((await mod.reconcilePublication(publisher, { intent_id: "intent-ex-spend", execution_id: "e" })).finding, "unknown");
  publisher.provider.brokenUrls.clear();
  assert.equal((await mod.reconcilePublication(publisher, { intent_id: "intent-ex-spend", execution_id: "e" })).finding, "executed");
  assert.equal((await publisher.liveSet({ clientId: "reverse" })).landings.length, 2);
});

test("[AC-16] one intent cannot race into deployments for two clients", async t => {
  const { stateDirectory } = await fixture(t);
  const publisher = new mod.FakePublisher({ stateDirectory, bindings: { ...bindings, other: { projectId: "prj_other", orgId: "team_test", baseUrl: "https://other.test" } } });
  const results = await Promise.allSettled([publisher.deploy(publication("budget", "same-intent")), publisher.deploy({ ...publication("budget", "same-intent"), clientId: "other" })]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.find(r => r.status === "rejected").reason.code, "conflict");
  assert.equal(publisher.provider.deployments.length, 1);
});

test("[AC-14] overwrite, private state files, unsafe paths and untracked HTML never deploy", async t => {
  const { publisher } = await fixture(t);
  await publisher.deploy(publication("budget"));
  for (const files of [
    { "h/budget/a/index.html": html + "different" },
    { "live-set.json": "{}", "h/new/a/index.html": html },
    { "manifest.json": "{}", "h/new/a/index.html": html },
    { "../private.json": "{}", "h/new/a/index.html": html },
    { "h/new/a/index.html": "<h1>no tracking</h1>" },
  ]) await assert.rejects(publisher.deploy({ clientId: "reverse", intentId: "intent-invalid", files }));
  assert.equal(publisher.provider.deployments.length, 1);
});

test("[AC-14] Catalogue publication rebuilds all retained pinned inputs under the client lock", async t => {
  const { publisher } = await fixture(t);
  const built = [];
  const catalogue = { build: async input => { built.push(input.hypothesis); return publication(input.hypothesis).files; } };
  await publisher.deploy({ clientId: "reverse", intentId: "intent-budget", inputs: { hypothesis: "budget", profile_version: 1 }, catalogue });
  built.length = 0;
  await publisher.deploy({ clientId: "reverse", intentId: "intent-ex-spend", inputs: { hypothesis: "ex-spend", profile_version: 1 }, catalogue });
  assert.deepEqual(built, ["budget", "ex-spend"]);
  assert.equal((await publisher.liveSet({ clientId: "reverse" })).landings.length, 2);
  await assert.rejects(publisher.deploy({ clientId: "reverse", intentId: "intent-broken", inputs: { hypothesis: "new" }, catalogue: { build: async () => ({ "h/new/a/index.html": html }) } }), { code: "conflict" });
  assert.equal(publisher.provider.deployments.length, 2);
});

test("[SHORT] short <code>/index.html pages publish and verify next to legacy h/ routes", async t => {
  const { publisher } = await fixture(t);
  await publisher.deploy(publication("budget"));
  publisher.provider.verified.length = 0;
  const result = await publisher.deploy({ clientId: "reverse", intentId: "intent-short", files: { "k3x9qa/index.html": html }, plannedUrls: { a: "https://example.test/k3x9qa/" } });
  assert.deepEqual(result.urls, ["https://example.test/k3x9qa/"]);
  assert.deepEqual(publisher.provider.verified, ["https://example.test/h/budget/a/", "https://example.test/k3x9qa/"]);
  await assert.rejects(publisher.verify(["https://example.test/k3x9qa/extra/"]), { code: "invalid_input" });
  await assert.rejects(publisher.verify(["https://example.test/api/"]), { code: "invalid_input" });
  const { pageUrls, encodeFiles } = await import("../../src/adapters/vercel/validation.mjs");
  assert.throws(() => pageUrls(encodeFiles({ "k3x9qa7/index.html": html }), "https://example.test"), { code: "invalid_input" });
});
