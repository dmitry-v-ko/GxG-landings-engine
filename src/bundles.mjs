// Bundle ledger: a pair is one landing version plus one creative version; runs are ad-platform
// launches of a pair with their results. The ledger is append-only JSON Lines, so history is kept in git.
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const SLUG = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const METRICS = ["spend", "impressions", "reach", "clicks", "link_clicks", "leads"];

export const ledgerPath = (root, client) => {
  if (!SLUG.test(client ?? "")) throw Error("bundle: неверный клиент");
  return join(root, "clients", client, "bundles", "ledger.jsonl");
};

// Letters only: the landing page drops UTM values that look like a phone number.
const letters = (hex, n) =>
  [...hex.slice(0, n)].map((c) => "abcdefghijklmnop"[parseInt(c, 16)]).join("");

export function pairId(landing, creative) {
  const key = JSON.stringify([landing.url, landing.version, creative.id, creative.files.map((f) => f.sha256)]);
  return "p" + letters(createHash("sha256").update(key).digest("hex"), 16);
}

export function pairLink(landing, { pair_id, hypothesis, source = "meta", medium = "paid" }) {
  const url = new URL(landing.url);
  if (url.protocol !== "https:") throw Error("bundle: адрес лендинга должен быть https");
  for (const [k, v] of Object.entries({ utm_source: source, utm_medium: medium, utm_campaign: hypothesis, utm_content: pair_id }))
    url.searchParams.set(k, v);
  return url.toString();
}

export async function readLedger(root, client) {
  let text = "";
  try {
    text = await readFile(ledgerPath(root, client), "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  return text.split("\n").filter(Boolean).map((line, i) => {
    try {
      return JSON.parse(line);
    } catch {
      throw Error(`bundle: повреждена строка ${i + 1} журнала`);
    }
  });
}

async function append(root, client, record) {
  const path = ledgerPath(root, client);
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, JSON.stringify(record) + "\n");
  return record;
}

export async function createPair(root, { client, hypothesis, landing, creative, now = new Date() }) {
  if (!SLUG.test(hypothesis ?? "")) throw Error("bundle: неверная гипотеза");
  if (!landing?.url || !landing?.version) throw Error("bundle: нужны адрес и версия лендинга");
  if (!SLUG.test(creative?.id ?? "") || !creative.files?.length) throw Error("bundle: нужен креатив с файлами");
  for (const f of creative.files)
    if (!/^[a-f0-9]{64}$/.test(f.sha256 ?? "")) throw Error("bundle: у файла креатива нет sha256");
  const pair_id = pairId(landing, creative);
  const existing = (await readLedger(root, client)).find((r) => r.type === "pair" && r.pair_id === pair_id);
  if (existing) return { ...existing, existing: true };
  return append(root, client, {
    type: "pair",
    pair_id,
    client,
    hypothesis,
    landing,
    creative,
    link: pairLink(landing, { pair_id, hypothesis }),
    created_at: now.toISOString(),
  });
}

export async function addRun(root, { client, pair_id, platform = "meta", ad_id, from, to, results = {}, source, now = new Date() }) {
  const ledger = await readLedger(root, client);
  if (!ledger.some((r) => r.type === "pair" && r.pair_id === pair_id)) throw Error("bundle: пара не найдена");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(ad_id ?? "")) throw Error("bundle: неверный номер объявления");
  if (!DATE.test(from ?? "") || (to !== undefined && !DATE.test(to)) || (to && to < from))
    throw Error("bundle: даты в формате ГГГГ-ММ-ДД, конец не раньше начала");
  const clean = {};
  for (const [k, v] of Object.entries(results)) {
    if (!METRICS.includes(k)) throw Error("bundle: неизвестная метрика " + k);
    if (!Number.isFinite(v) || v < 0) throw Error("bundle: метрика должна быть неотрицательным числом: " + k);
    clean[k] = v;
  }
  const n = ledger.filter((r) => r.type === "run" && r.pair_id === pair_id).length + 1;
  return append(root, client, {
    type: "run",
    run_id: `${pair_id}-r${n}`,
    pair_id,
    platform,
    ad_id,
    from,
    ...(to ? { to } : {}),
    results: clean,
    source: source ?? "manual",
    recorded_at: now.toISOString(),
  });
}

// A later run record for the same ad and dates supersedes an earlier one; nothing is deleted.
export function summarize(ledger) {
  return ledger
    .filter((r) => r.type === "pair")
    .map((pair) => {
      const latest = new Map();
      for (const run of ledger.filter((r) => r.type === "run" && r.pair_id === pair.pair_id))
        latest.set(`${run.ad_id}|${run.from}|${run.to ?? ""}`, run);
      return { ...pair, runs: [...latest.values()] };
    });
}

// Ads Manager export (English column names). Summary rows without an ad ID are skipped.
const CSV_METRICS = [
  ["spend", (h) => h.startsWith("Amount spent")],
  ["impressions", (h) => h === "Impressions"],
  ["reach", (h) => h === "Reach"],
  ["clicks", (h) => h === "Clicks (all)"],
  ["link_clicks", (h) => h === "Link clicks"],
  ["leads", (h) => h === "Leads"],
];
export function runFromAdsManager(rows, ad_id) {
  const row = rows.find((r) => r["Ad ID"] === ad_id);
  if (!row) throw Error("bundle: в выгрузке нет объявления " + ad_id);
  const results = {};
  for (const [metric, match] of CSV_METRICS) {
    const header = Object.keys(row).find(match);
    if (header && row[header] !== "") results[metric] = Number(row[header].replace(/\s/g, "").replace(",", "."));
  }
  return { ad_id, from: row["Reporting starts"], to: row["Reporting ends"] || undefined, results, source: "ads_manager_csv" };
}
