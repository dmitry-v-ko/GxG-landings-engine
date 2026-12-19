import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { parseCSV } from "./engine.mjs";
import { addRun, createPair, readLedger, runFromAdsManager, summarize } from "./bundles.mjs";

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

export async function bundleCommand(root, [sub, ...args]) {
  if (sub === "pair") {
    const o = options(args, ["client", "hypothesis", "landing-url", "landing-version", "creative-id", "creative-file"]);
    const files = [];
    for (const path of o["creative-file"] ?? [])
      files.push({ name: basename(path), sha256: createHash("sha256").update(await readFile(path)).digest("hex") });
    return createPair(root, {
      client: one(o, "client"),
      hypothesis: one(o, "hypothesis"),
      landing: { url: one(o, "landing-url"), version: one(o, "landing-version") },
      creative: { id: one(o, "creative-id"), files },
    });
  }
  if (sub === "run") {
    const o = options(args, ["client", "pair", "ad-id", "from", "to", "csv", ...["spend", "impressions", "reach", "clicks", "link_clicks", "leads"]]);
    const base = { client: one(o, "client"), pair_id: one(o, "pair") };
    if (o.csv) return addRun(root, { ...base, ...runFromAdsManager(parseCSV(await readFile(one(o, "csv"), "utf8"), null), one(o, "ad-id")) });
    const results = {};
    for (const k of ["spend", "impressions", "reach", "clicks", "link_clicks", "leads"]) if (o[k]) results[k] = Number(one(o, k));
    return addRun(root, { ...base, ad_id: one(o, "ad-id"), from: one(o, "from"), to: one(o, "to"), results });
  }
  if (sub === "show") return summarize(await readLedger(root, one(options(args, ["client"]), "client")));
  throw Error("bundle: pair | run | show");
}
