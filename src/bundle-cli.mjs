import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { addRun, createPair, importLedgerPairs, parseResults, showBundles } from "./bundles.mjs";
import { createHypothesis } from "./hypotheses.mjs";

function options(args, allowed) {
  const o = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]?.replace(/^--/, "");
    if (!args[i]?.startsWith("--") || !allowed.includes(key) || args[i + 1] === undefined)
      throw Error("bundle: неверный аргумент " + args[i]);
    (o[key] ??= []).push(args[i + 1]);
  }
  return o;
}
const one = (o, k) => o[k]?.[0];
const who = () => process.env.BUNDLE_RECORDED_BY || "landing-engine-cli";

export async function bundleCommand(store, [sub, ...args]) {
  if (sub === "hypothesis") {
    const o = options(args, ["client", "company", "hypothesis", "statement", "target-metric", "expected-change"]);
    return createHypothesis(store, { client: one(o, "client"), company: one(o, "company"), hypothesis: one(o, "hypothesis"),
      statement: one(o, "statement"), target_metric: one(o, "target-metric"), expected_change: one(o, "expected-change"), recorded_by: who() });
  }
  if (sub === "pair") {
    const o = options(args, ["client", "company", "hypothesis", "landing-url", "landing-version", "creative-id", "creative-file", "creative-location"]);
    const files = [];
    for (const path of o["creative-file"] ?? [])
      files.push({ name: basename(path), sha256: createHash("sha256").update(await readFile(path)).digest("hex") });
    return createPair(store, {
      client: one(o, "client"),
      company: one(o, "company"),
      hypothesis: one(o, "hypothesis"),
      landing: { url: one(o, "landing-url"), version: one(o, "landing-version") },
      creative: { id: one(o, "creative-id"), files, ...(o["creative-location"] ? { location: one(o, "creative-location") } : {}) },
      recorded_by: who(),
    });
  }
  if (sub === "run") {
    const o = options(args, ["client", "company", "pair", "run", "platform", "ad", "from", "to", "results", "report", "idempotency-key"]);
    const results = o.results ? parseResults(one(o, "results")) : undefined;
    return addRun(store, {
      client: one(o, "client"),
      company: one(o, "company"),
      pair_id: one(o, "pair"),
      run: one(o, "run"),
      platform: one(o, "platform"),
      ad_ref: one(o, "ad"),
      from: one(o, "from"),
      to: one(o, "to"),
      results,
      report_ref: one(o, "report"),
      idempotency_key: one(o, "idempotency-key"),
      recorded_by: who(),
    });
  }
  if (sub === "show") {
    const o = options(args, ["client", "company"]);
    return showBundles(store, { client: one(o, "client"), company: one(o, "company") });
  }
  if (sub === "import-ledger") {
    const o = options(args, ["file", "company"]);
    return importLedgerPairs(store, (await readFile(one(o, "file"), "utf8")).split("\n"), { company: one(o, "company") });
  }
  throw Error("bundle: hypothesis | pair | run | show | import-ledger");
}
