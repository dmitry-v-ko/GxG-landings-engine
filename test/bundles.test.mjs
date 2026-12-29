import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryBundleStore, addRun, createPair, importLedgerPairs, showBundles, summarize } from "../src/bundles.mjs";
import { bundleCommand } from "../src/bundle-cli.mjs";
import { supabaseBundleStore } from "../src/adapters/bundles/supabase.mjs";
import { QUERIES, parseStatsArgs } from "../src/stats.mjs";

const where = { client: "reverse", company: "reverse" };
const landing = { url: "https://reverse-landing-versions-dimaaffect-3157s-projects.vercel.app/v/budget/", version: "budget@a452091" };
const creative = (sha = "a".repeat(64)) => ({ id: "budget-glow-v1", files: [{ name: "1080x1350.png", sha256: sha }] });
// A store whose journal already records the hypotheses these tests pair against.
const journal = () => {
  const store = new MemoryBundleStore();
  for (const hypothesis of ["reverse_budget", "first", "second"])
    store.rows.push({ id: store.rows.length + 1, recorded_at: "2026-12-19T00:00:00.000Z", ...where, kind: "hypothesis", hypothesis,
      statement: "s", target_metric: "m", expected_change: "e", status: "draft", hypothesis_seq: 1, recorded_by: "test" });
  return store;
};
const pair = (store, extra = {}) =>
  createPair(store, { ...where, hypothesis: "reverse_budget", landing, creative: creative(), recorded_by: "test", ...extra });

test("a pair links one landing version to one creative version with a tagged link", async () => {
  const p = await pair(journal());
  assert.match(p.pair_id, /^p[a-p]{16}$/);
  const url = new URL(p.link);
  assert.equal(url.origin + url.pathname, landing.url);
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    utm_source: "meta", utm_medium: "paid", utm_campaign: "reverse_budget", utm_content: p.pair_id,
  });
  assert.doesNotMatch(p.pair_id, /\d/, "the page drops phone-like UTM values");
});

test("a new pair needs a hypothesis recorded for the same client and company; ledger import does not", async () => {
  const store = new MemoryBundleStore();
  await assert.rejects(pair(store), (e) => e.code === "not_found");
  store.rows.push({ id: 1, client: "reverse", company: "other", kind: "hypothesis", hypothesis: "reverse_budget", status: "draft", hypothesis_seq: 1 });
  await assert.rejects(pair(store), (e) => e.code === "not_found");
  assert.equal(store.rows.filter((r) => r.kind === "pair").length, 0);
});

test("the same pair is stored once; a new creative version is a new pair", async () => {
  const store = journal();
  const a = await pair(store);
  const again = await pair(store);
  const b = await pair(store, { creative: creative("b".repeat(64)) });
  assert.equal(again.pair_id, a.pair_id);
  assert.equal(again.existing, true);
  assert.notEqual(b.pair_id, a.pair_id);
  assert.equal(store.rows.filter((r) => r.kind === "pair").length, 2);
});

test("a run is created before any report; corrections keep history; results are free-form", async () => {
  const store = journal();
  const { pair_id } = await pair(store);
  const first = await addRun(store, { ...where, pair_id, recorded_by: "test" });
  assert.match(first.run_id, new RegExp(`^${pair_id}-r[a-f0-9]{12}$`));
  assert.equal(first.platform, "meta");
  assert.equal(first.results, undefined);
  await addRun(store, { ...where, pair_id, run: first.run_id, ad_ref: "120200000001", from: "2026-12-20", to: "2026-12-22",
    results: { any: { shape: [1, 2] } }, report_ref: "https://drive.example/report.xlsx", recorded_by: "test" });
  const second = await addRun(store, { ...where, pair_id, results: [1, 2], recorded_by: "test" });
  assert.notEqual(second.run_id, first.run_id);
  assert.equal(store.rows.filter((r) => r.kind === "run").length, 3);
  const [summary] = await showBundles(store, where);
  assert.deepEqual(summary.runs.map((r) => [r.run_id, r.results]), [[first.run_id, { any: { shape: [1, 2] } }], [second.run_id, [1, 2]]]);
});

test("bad runs and scopes are refused", async () => {
  const store = journal();
  const { pair_id } = await pair(store);
  const base = { ...where, pair_id, recorded_by: "test" };
  await assert.rejects(addRun(store, { ...base, pair_id: "paaaaaaaaaaaaaaaa" }), /пара не найдена/);
  await assert.rejects(addRun(store, { ...base, client: "other" }), /пара не найдена/);
  await assert.rejects(addRun(store, { ...base, from: "20.12.2026" }), /даты/);
  await assert.rejects(addRun(store, { ...base, from: "2026-12-20", to: "2026-12-01" }), /даты/);
  await assert.rejects(addRun(store, { ...base, results: null }), /значением JSON/);
  await assert.rejects(addRun(store, { ...base, report_ref: "file:///x" }), /https/);
  await assert.rejects(addRun(store, { ...base, run: "other-r1" }), /начинаться с номера пары/);
  await assert.rejects(addRun(store, { ...base, run: `${pair_id}-typo` }), /не найден/);
  await assert.rejects(pair(store, { company: "../x" }), /неверная компания/);
  await assert.rejects(pair(store, { landing: { url: "http://x.test/", version: "1" } }), /https/);
});

test("CLI hashes creative files and records a run with JSON results", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bundles-"));
  const png = join(dir, "1080x1350.png");
  await writeFile(png, "fake-png");
  const store = new MemoryBundleStore();
  const pairArgs = ["pair", "--client", "reverse", "--company", "reverse", "--hypothesis", "reverse_budget",
    "--landing-url", landing.url, "--landing-version", landing.version, "--creative-id", "budget-glow-v1", "--creative-file", png];
  await assert.rejects(bundleCommand(store, pairArgs), (e) => e.code === "not_found" && /нет записи этой гипотезы/.test(e.message));
  assert.equal(store.rows.length, 0, "a pair with an unrecorded hypothesis writes nothing");
  await assert.rejects(bundleCommand(store, ["hypothesis", "--client", "other", "--company", "other", "--hypothesis", "reverse_budget",
    "--statement", "s", "--target-metric", "m", "--expected-change", "e"]).then(() => bundleCommand(store, pairArgs)), (e) => e.code === "not_found");
  const h = await bundleCommand(store, ["hypothesis", "--client", "reverse", "--company", "reverse", "--hypothesis", "reverse_budget",
    "--statement", "Budget framing lifts signups", "--target-metric", "signup conversion", "--expected-change", "+20%"]);
  assert.deepEqual([h.status, h.recorded_by], ["draft", "landing-engine-cli"]);
  const p = await bundleCommand(store, ["pair", "--client", "reverse", "--company", "reverse", "--hypothesis", "reverse_budget",
    "--landing-url", landing.url, "--landing-version", landing.version, "--creative-id", "budget-glow-v1", "--creative-file", png]);
  assert.match(p.creative.files[0].sha256, /^[a-f0-9]{64}$/);
  const run = await bundleCommand(store, ["run", "--client", "reverse", "--company", "reverse", "--pair", p.pair_id, "--results", '{"spend": 12.5}']);
  assert.deepEqual(run.results, { spend: 12.5 });
  await assert.rejects(bundleCommand(store, ["run", "--client", "reverse", "--company", "reverse", "--pair", p.pair_id, "--results", "{"]), /JSON/);
  for (const bad of ['{"external_id": 9007199254740993}', '{"x": 0.12345678901234567}', '[1e400]', '[1e-400]', '[-1e-320]'])
    await assert.rejects(bundleCommand(store, ["run", "--client", "reverse", "--company", "reverse", "--pair", p.pair_id, "--results", bad]), /точность|JSON/, bad);
  const exact = await bundleCommand(store, ["run", "--client", "reverse", "--company", "reverse", "--pair", p.pair_id, "--results", '{"id": "9007199254740993", "spend": 12.50, "n": 9007199254740991, "z": 0, "zz": 0.0, "e": 0e5, "tiny": 1e-300}']);
  assert.deepEqual(exact.results, { id: "9007199254740993", spend: 12.5, n: 9007199254740991, z: 0, zz: 0, e: 0, tiny: 1e-300 });
  assert.equal((await bundleCommand(store, ["show", "--client", "reverse", "--company", "reverse"]))[0].runs.length, 2);
});

test("Supabase store sends scoped REST calls and returns the existing row on a duplicate", async () => {
  const calls = [];
  const replies = [
    { status: 409, body: { code: "23505", message: "duplicate key" } },
    { status: 200, body: [{ id: 7, kind: "pair", pair_id: "paaaaaaaaaaaaaaaa" }] },
  ];
  const fakeFetch = async (url, init) => {
    calls.push({ url: new URL(url), init });
    const { status, body } = replies.shift();
    return new Response(JSON.stringify(body), { status });
  };
  const store = supabaseBundleStore({ url: "https://db.example.test", key: "test-key", fetch: fakeFetch });
  const stored = await store.insert({ ...where, kind: "pair", pair_id: "paaaaaaaaaaaaaaaa" });
  assert.deepEqual(stored, { id: 7, kind: "pair", pair_id: "paaaaaaaaaaaaaaaa", existing: true });
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].url.pathname, "/rest/v1/landing_creative_bundles");
  assert.equal(calls[0].init.headers.Authorization, "Bearer test-key");
  assert.deepEqual(Object.fromEntries(calls[1].url.searchParams), {
    client: "eq.reverse", company: "eq.reverse", kind: "eq.pair", pair_id: "eq.paaaaaaaaaaaaaaaa", limit: "1",
  });
  assert.throws(() => supabaseBundleStore({ url: "", key: "" }), /SUPABASE_URL/);
  assert.throws(() => supabaseBundleStore({ url: "http://db.example.test", key: "k" }), /https/);
});

test("parallel new runs of one pair get distinct ids; a retried idempotent run keeps its id", async () => {
  const store = journal();
  const { pair_id } = await pair(store);
  const [a, b] = await Promise.all([
    addRun(store, { ...where, pair_id, ad_ref: "1", recorded_by: "test" }),
    addRun(store, { ...where, pair_id, ad_ref: "2", recorded_by: "test" }),
  ]);
  assert.notEqual(a.run_id, b.run_id);
  const key = "agent-7:launch-1";
  const c = await addRun(store, { ...where, pair_id, idempotency_key: key, recorded_by: "test" });
  const d = await addRun(store, { ...where, pair_id, idempotency_key: key, recorded_by: "test" });
  assert.equal(c.run_id, d.run_id);
  assert.equal((await showBundles(store, where))[0].runs.length, 3);
});

test("the latest correction wins by recording time, then by id", () => {
  const p = { kind: "pair", pair_id: "pa" };
  const run = (id, recorded_at, results) => ({ id, kind: "run", pair_id: "pa", run_id: "pa-r1", recorded_at, results });
  const rows = [p, run(518, "2026-12-19T13:02:24.559393+00:00", 1), run(517, "2026-12-19T13:02:24.613469+00:00", 2), run(519, "2026-12-19T13:02:24.613469+00:00", 3)];
  assert.equal(summarize(rows)[0].runs[0].results, 3);
  assert.equal(summarize(rows.slice(0, 3))[0].runs[0].results, 2);
});

test("the earlier git ledger pair moves into the table with the same id and time", async () => {
  const store = new MemoryBundleStore();
  const p = await pair(journal());
  const line = JSON.stringify({ type: "pair", pair_id: p.pair_id, client: "reverse", hypothesis: p.hypothesis,
    landing: p.landing, creative: p.creative, link: p.link, created_at: "2026-12-19T12:31:53.368Z" });
  const [moved] = await importLedgerPairs(store, [line, ""], { company: "reverse" });
  assert.equal(moved.pair_id, p.pair_id);
  assert.equal(moved.recorded_at, "2026-12-19T12:31:53.368Z");
  assert.equal((await importLedgerPairs(store, [line], { company: "reverse" }))[0].existing, true);
  await assert.rejects(importLedgerPairs(store, [JSON.stringify({ ...JSON.parse(line), pair_id: "paaaaaaaaaaaaaaaa" })], { company: "reverse" }), /не совпадает/);
});

test("Supabase store reads every page, keeps errors free of the key, and refuses a reused idempotency key", async () => {
  const pageRows = (n, from) => Array.from({ length: n }, (_, i) => ({ id: from + i, kind: "pair", pair_id: "p" }));
  let calls = [];
  // The server caps pages at 500: reading continues until an empty page.
  const replies = [{ status: 200, body: pageRows(500, 1) }, { status: 200, body: pageRows(500, 501) }, { status: 200, body: pageRows(1, 1001) }, { status: 200, body: [] }];
  const fakeFetch = async (url, init) => {
    calls.push({ url: new URL(url), init });
    const { status, body } = replies.shift();
    return new Response(JSON.stringify(body), { status });
  };
  const store = supabaseBundleStore({ url: "https://db.example.test", key: "secret-key-123", fetch: fakeFetch });
  assert.equal((await store.list(where)).length, 1001);
  assert.deepEqual(calls.map((c) => c.url.searchParams.get("id")), [null, "gt.500", "gt.1000", "gt.1001"]);
  replies.push({ status: 403, body: { code: "42501", message: "bad key secret-key-123" } });
  await assert.rejects(store.list(where), (e) => !e.message.includes("secret-key-123") && /403 \(42501\)/.test(e.message));
  const failing = supabaseBundleStore({ url: "https://db.example.test", key: "secret-key-123", fetch: async () => { throw Error("connect secret-key-123"); } });
  await assert.rejects(failing.list(where), (e) => !e.message.includes("secret-key-123"));
  replies.push({ status: 409, body: { code: "23505" } }, { status: 200, body: [{ kind: "run", pair_id: "pother", run_id: "pother-r1" }] });
  await assert.rejects(store.insert({ ...where, kind: "run", pair_id: "pmine", run_id: "pmine-r1", idempotency_key: "k" }), /другими данными/);
  replies.push({ status: 409, body: { code: "23505" } }, { status: 200, body: [{ kind: "run", pair_id: "pmine", run_id: "pmine-r1", platform: "meta", results: [1] }] });
  await assert.rejects(store.insert({ ...where, kind: "run", pair_id: "pmine", run_id: "pmine-r1", platform: "meta", results: [2], idempotency_key: "k" }), /другими данными/,
    "a changed report under the same key is not a retry");
  replies.push({ status: 409, body: { code: "23505" } }, { status: 200, body: [{ id: 3, kind: "run", pair_id: "pmine", run_id: "pmine-r1", platform: "meta", results: { b: 1, a: 2 } }] });
  const retried = await store.insert({ ...where, kind: "run", pair_id: "pmine", run_id: "pmine-r1", platform: "meta", results: { a: 2, b: 1 }, idempotency_key: "k" });
  assert.equal(retried.existing, true, "an exact retry returns the stored row even if jsonb reordered keys");
});

test("PostHog stats can group visits and leads by pair", () => {
  assert.match(QUERIES.pairs, /properties\.pair_id AS pair/);
  assert.equal(parseStatsArgs(["pairs"]).question, "pairs");
});

test("an existing pair id with a different hypothesis is a conflict, never a second link", async () => {
  const store = journal();
  await pair(store, { hypothesis: "first" });
  await assert.rejects(pair(store, { hypothesis: "second" }), (e) => e.code === "conflict");
  assert.equal(store.rows.filter((r) => r.kind === "pair").length, 1);
  assert.equal((await pair(store, { hypothesis: "first" })).existing, true);
});

test("a page's accepted campaigns come from its body; data-campaign is preferred", async () => {
  const { pageCampaigns, issueLink } = await import("../src/bundles.mjs");
  const page = pageCampaigns('<html><body class="x" data-campaign="l-a" data-utm-known="meta" data-utm-campaigns="l-a hyp">');
  assert.deepEqual([...page.accepted].sort(), ["hyp", "l-a", "meta"]);
  assert.equal(page.preferred, "l-a");
  assert.equal(pageCampaigns('<body data-utm-campaigns="v1 v2">').preferred, "v1");
  assert.equal(pageCampaigns("<body>"), null);
  assert.equal(pageCampaigns("no body"), null);
  const link = "https://old.vercel.app/h/a/b/?utm_source=meta&utm_medium=paid&utm_campaign=other-hyp&utm_content=paaaaaaaaaaaaaaaa";
  assert.equal(issueLink(link, { baseUrl: "https://lp.example", campaigns: () => page }),
    "https://lp.example/h/a/b/?utm_source=meta&utm_medium=paid&utm_campaign=l-a&utm_content=paaaaaaaaaaaaaaaa");
  assert.equal(issueLink(link, { baseUrl: "https://lp.example" }), link.replace("https://old.vercel.app", "https://lp.example"));
});
