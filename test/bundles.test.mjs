import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { addRun, createPair, ledgerPath, readLedger, summarize } from "../src/bundles.mjs";
import { bundleCommand } from "../src/bundle-cli.mjs";
import { QUERIES, parseStatsArgs } from "../src/stats.mjs";

const landing = { url: "https://reverse-landing-versions-dimaaffect-3157s-projects.vercel.app/v/budget/", version: "budget@a452091" };
const creative = (sha = "a".repeat(64)) => ({ id: "budget-glow-v1", files: [{ name: "1080x1350.png", sha256: sha }] });
const root = () => mkdtemp(join(tmpdir(), "bundles-"));

test("a pair links one landing version to one creative version with a tagged link", async () => {
  const dir = await root();
  const pair = await createPair(dir, { client: "reverse", hypothesis: "reverse_budget", landing, creative: creative() });
  assert.match(pair.pair_id, /^p[a-p]{16}$/);
  const url = new URL(pair.link);
  assert.equal(url.origin + url.pathname, landing.url);
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    utm_source: "meta", utm_medium: "paid", utm_campaign: "reverse_budget", utm_content: pair.pair_id,
  });
  // The page drops UTM values with phone-like digit runs; the pair id has no digits.
  assert.doesNotMatch(pair.pair_id, /\d/);
});

test("the same pair is not duplicated; a new creative version is a new pair", async () => {
  const dir = await root();
  const a = await createPair(dir, { client: "reverse", hypothesis: "reverse_budget", landing, creative: creative() });
  const again = await createPair(dir, { client: "reverse", hypothesis: "reverse_budget", landing, creative: creative() });
  const b = await createPair(dir, { client: "reverse", hypothesis: "reverse_budget", landing, creative: creative("b".repeat(64)) });
  assert.equal(again.pair_id, a.pair_id);
  assert.equal(again.existing, true);
  assert.notEqual(b.pair_id, a.pair_id);
  assert.equal((await readLedger(dir, "reverse")).length, 2);
});

test("repeated runs of a pair are kept; a corrected run supersedes without deleting history", async () => {
  const dir = await root();
  const { pair_id } = await createPair(dir, { client: "reverse", hypothesis: "reverse_budget", landing, creative: creative() });
  await addRun(dir, { client: "reverse", pair_id, ad_id: "120200000001", from: "2026-12-20", to: "2026-12-22", results: { spend: 10, clicks: 3 } });
  await addRun(dir, { client: "reverse", pair_id, ad_id: "120200000001", from: "2026-12-20", to: "2026-12-22", results: { spend: 12, clicks: 4 } });
  await addRun(dir, { client: "reverse", pair_id, ad_id: "120200000002", from: "2027-01-05", results: { spend: 5 } });
  const ledger = await readLedger(dir, "reverse");
  assert.equal(ledger.filter((r) => r.type === "run").length, 3);
  const [summary] = summarize(ledger);
  assert.deepEqual(summary.runs.map((r) => [r.run_id, r.results.spend]), [[`${pair_id}-r2`, 12], [`${pair_id}-r3`, 5]]);
});

test("runs are refused for unknown pairs, bad dates and unknown metrics", async () => {
  const dir = await root();
  const { pair_id } = await createPair(dir, { client: "reverse", hypothesis: "reverse_budget", landing, creative: creative() });
  const base = { client: "reverse", pair_id, ad_id: "1", from: "2026-12-20" };
  await assert.rejects(addRun(dir, { ...base, pair_id: "pnope" }), /пара не найдена/);
  await assert.rejects(addRun(dir, { ...base, from: "20.12.2026" }), /даты/);
  await assert.rejects(addRun(dir, { ...base, to: "2026-12-01" }), /даты/);
  await assert.rejects(addRun(dir, { ...base, results: { ctr: 1 } }), /неизвестная метрика/);
  await assert.rejects(addRun(dir, { ...base, results: { spend: -1 } }), /неотрицательным/);
  assert.throws(() => ledgerPath(dir, "../x"), /неверный клиент/);
  await assert.rejects(createPair(dir, { client: "reverse", hypothesis: "h", landing: { url: "http://x.test/", version: "1" }, creative: creative() }), /https/);
});

test("CLI hashes creative files and imports a run from an Ads Manager export", async () => {
  const dir = await root();
  const png = join(dir, "1080x1350.png");
  await writeFile(png, "fake-png");
  const pair = await bundleCommand(dir, ["pair", "--client", "reverse", "--hypothesis", "reverse_budget",
    "--landing-url", landing.url, "--landing-version", landing.version, "--creative-id", "budget-glow-v1", "--creative-file", png]);
  assert.match(pair.creative.files[0].sha256, /^[a-f0-9]{64}$/);
  const csv = join(dir, "export.csv");
  await writeFile(csv, [
    "Reporting starts,Reporting ends,Ad name,Ad ID,Amount spent (EUR),Impressions,Reach,Link clicks,Leads",
    "2026-12-20,2026-12-22,budget glow,120200000001,12.5,3400,2900,41,2",
    "2026-12-20,2026-12-22,,,12.5,3400,2900,41,2",
  ].join("\n"));
  const run = await bundleCommand(dir, ["run", "--client", "reverse", "--pair", pair.pair_id, "--csv", csv, "--ad-id", "120200000001"]);
  assert.deepEqual(run.results, { spend: 12.5, impressions: 3400, reach: 2900, link_clicks: 41, leads: 2 });
  assert.equal(run.source, "ads_manager_csv");
  assert.equal(run.to, "2026-12-22");
  assert.equal((await bundleCommand(dir, ["show", "--client", "reverse"]))[0].runs.length, 1);
  assert.ok((await readFile(ledgerPath(dir, "reverse"), "utf8")).endsWith("\n"));
});

test("PostHog stats can group visits and leads by pair", () => {
  assert.match(QUERIES.pairs, /properties\.utm_content AS pair/);
  assert.equal(parseStatsArgs(["pairs"]).question, "pairs");
});

test("bundle command runs from the real CLI", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ["src/cli.mjs", "bundle", "show", "--client", "reverse"]);
  assert.ok(Array.isArray(JSON.parse(stdout)));
});
