import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryBundleStore, addRun, createPair, showBundles } from "../src/bundles.mjs";
import { bundleCommand } from "../src/bundle-cli.mjs";
import { supabaseBundleStore } from "../src/adapters/bundles/supabase.mjs";
import { QUERIES, parseStatsArgs } from "../src/stats.mjs";

const where = { client: "reverse", company: "reverse" };
const landing = { url: "https://reverse-landing-versions-dimaaffect-3157s-projects.vercel.app/v/budget/", version: "budget@a452091" };
const creative = (sha = "a".repeat(64)) => ({ id: "budget-glow-v1", files: [{ name: "1080x1350.png", sha256: sha }] });
const pair = (store, extra = {}) =>
  createPair(store, { ...where, hypothesis: "reverse_budget", landing, creative: creative(), recorded_by: "test", ...extra });

test("a pair links one landing version to one creative version with a tagged link", async () => {
  const p = await pair(new MemoryBundleStore());
  assert.match(p.pair_id, /^p[a-p]{16}$/);
  const url = new URL(p.link);
  assert.equal(url.origin + url.pathname, landing.url);
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    utm_source: "meta", utm_medium: "paid", utm_campaign: "reverse_budget", utm_content: p.pair_id,
  });
  assert.doesNotMatch(p.pair_id, /\d/, "the page drops phone-like UTM values");
});

test("the same pair is stored once; a new creative version is a new pair", async () => {
  const store = new MemoryBundleStore();
  const a = await pair(store);
  const again = await pair(store);
  const b = await pair(store, { creative: creative("b".repeat(64)) });
  assert.equal(again.pair_id, a.pair_id);
  assert.equal(again.existing, true);
  assert.notEqual(b.pair_id, a.pair_id);
  assert.equal(store.rows.length, 2);
});

test("a run is created before any report; corrections keep history; results are free-form", async () => {
  const store = new MemoryBundleStore();
  const { pair_id } = await pair(store);
  const first = await addRun(store, { ...where, pair_id, recorded_by: "test" });
  assert.equal(first.run_id, `${pair_id}-r1`);
  assert.equal(first.platform, "meta");
  assert.equal(first.results, undefined);
  await addRun(store, { ...where, pair_id, run: first.run_id, ad_ref: "120200000001", from: "2026-12-20", to: "2026-12-22",
    results: { any: { shape: [1, 2] } }, report_ref: "https://drive.example/report.xlsx", recorded_by: "test" });
  const second = await addRun(store, { ...where, pair_id, recorded_by: "test" });
  assert.equal(second.run_id, `${pair_id}-r2`);
  assert.equal(store.rows.filter((r) => r.kind === "run").length, 3);
  const [summary] = await showBundles(store, where);
  assert.deepEqual(summary.runs.map((r) => [r.run_id, r.results]), [[first.run_id, { any: { shape: [1, 2] } }], [second.run_id, undefined]]);
});

test("bad runs and scopes are refused", async () => {
  const store = new MemoryBundleStore();
  const { pair_id } = await pair(store);
  const base = { ...where, pair_id, recorded_by: "test" };
  await assert.rejects(addRun(store, { ...base, pair_id: "paaaaaaaaaaaaaaaa" }), /пара не найдена/);
  await assert.rejects(addRun(store, { ...base, client: "other" }), /пара не найдена/);
  await assert.rejects(addRun(store, { ...base, from: "20.12.2026" }), /даты/);
  await assert.rejects(addRun(store, { ...base, from: "2026-12-20", to: "2026-12-01" }), /даты/);
  await assert.rejects(addRun(store, { ...base, results: [1] }), /объектом JSON/);
  await assert.rejects(addRun(store, { ...base, report_ref: "file:///x" }), /https/);
  await assert.rejects(addRun(store, { ...base, run: "other-r1" }), /начинаться с номера пары/);
  await assert.rejects(pair(store, { company: "../x" }), /неверная компания/);
  await assert.rejects(pair(store, { landing: { url: "http://x.test/", version: "1" } }), /https/);
});

test("CLI hashes creative files and records a run with JSON results", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bundles-"));
  const png = join(dir, "1080x1350.png");
  await writeFile(png, "fake-png");
  const store = new MemoryBundleStore();
  const p = await bundleCommand(store, ["pair", "--client", "reverse", "--company", "reverse", "--hypothesis", "reverse_budget",
    "--landing-url", landing.url, "--landing-version", landing.version, "--creative-id", "budget-glow-v1", "--creative-file", png]);
  assert.match(p.creative.files[0].sha256, /^[a-f0-9]{64}$/);
  const run = await bundleCommand(store, ["run", "--client", "reverse", "--company", "reverse", "--pair", p.pair_id, "--results", '{"spend": 12.5}']);
  assert.deepEqual(run.results, { spend: 12.5 });
  await assert.rejects(bundleCommand(store, ["run", "--client", "reverse", "--company", "reverse", "--pair", p.pair_id, "--results", "{"]), /JSON/);
  assert.equal((await bundleCommand(store, ["show", "--client", "reverse", "--company", "reverse"]))[0].runs.length, 1);
});

test("Supabase store sends scoped REST calls and returns the existing row on a duplicate", async () => {
  const calls = [];
  const replies = [
    { status: 409, body: { code: "23505", message: "duplicate key" } },
    { status: 200, body: [{ id: 7, pair_id: "paaaaaaaaaaaaaaaa" }] },
  ];
  const fakeFetch = async (url, init) => {
    calls.push({ url: new URL(url), init });
    const { status, body } = replies.shift();
    return new Response(JSON.stringify(body), { status });
  };
  const store = supabaseBundleStore({ url: "https://db.example.test", key: "test-key", fetch: fakeFetch });
  const stored = await store.insert({ ...where, kind: "pair", pair_id: "paaaaaaaaaaaaaaaa" });
  assert.deepEqual(stored, { id: 7, pair_id: "paaaaaaaaaaaaaaaa", existing: true });
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].url.pathname, "/rest/v1/landing_creative_bundles");
  assert.equal(calls[0].init.headers.Authorization, "Bearer test-key");
  assert.deepEqual(Object.fromEntries(calls[1].url.searchParams), {
    client: "eq.reverse", company: "eq.reverse", kind: "eq.pair", pair_id: "eq.paaaaaaaaaaaaaaaa", limit: "1",
  });
  assert.throws(() => supabaseBundleStore({ url: "", key: "" }), /SUPABASE_URL/);
  assert.throws(() => supabaseBundleStore({ url: "http://db.example.test", key: "k" }), /https/);
});

test("PostHog stats can group visits and leads by pair", () => {
  assert.match(QUERIES.pairs, /properties\.utm_content AS pair/);
  assert.equal(parseStatsArgs(["pairs"]).question, "pairs");
});
