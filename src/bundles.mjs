// Bundles: a pair is one landing version plus one creative version; a run is one ad launch of a pair.
// Storage is a port (`store`) so this logic knows nothing about the database behind it.
import { createHash } from "node:crypto";

const SLUG = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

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

function scope({ client, company }) {
  if (!SLUG.test(client ?? "")) throw Error("bundle: неверный клиент");
  if (!SLUG.test(company ?? "")) throw Error("bundle: неверная компания");
  return { client, company };
}

export async function createPair(store, { client, company, hypothesis, landing, creative, recorded_by }) {
  const where = scope({ client, company });
  if (!SLUG.test(hypothesis ?? "")) throw Error("bundle: неверная гипотеза");
  if (!landing?.url || !landing?.version) throw Error("bundle: нужны адрес и версия лендинга");
  if (!SLUG.test(creative?.id ?? "") || !creative.files?.length) throw Error("bundle: нужен креатив с файлами");
  for (const f of creative.files)
    if (!/^[a-f0-9]{64}$/.test(f.sha256 ?? "")) throw Error("bundle: у файла креатива нет sha256");
  const pair_id = pairId(landing, creative);
  const row = { ...where, kind: "pair", pair_id, hypothesis, landing, creative, link: pairLink(landing, { pair_id, hypothesis }), recorded_by };
  const existing = await store.findPair(where, pair_id);
  if (existing) return { ...existing, existing: true };
  return store.insert(row);
}

// Results and the report format are not fixed yet: results is any JSON object, report_ref points at the original.
export async function addRun(store, { client, company, pair_id, run, platform = "meta", ad_ref, from, to, results, report_ref, idempotency_key, recorded_by }) {
  const where = scope({ client, company });
  if (!(await store.findPair(where, pair_id))) throw Error("bundle: пара не найдена");
  if (!/^[a-z0-9_-]{1,40}$/.test(platform)) throw Error("bundle: неверная площадка");
  if ((from && !DATE.test(from)) || (to && !DATE.test(to)) || (from && to && to < from))
    throw Error("bundle: даты в формате ГГГГ-ММ-ДД, конец не раньше начала");
  if (results !== undefined && (results === null || typeof results !== "object" || Array.isArray(results)))
    throw Error("bundle: результаты должны быть объектом JSON");
  if (report_ref !== undefined && !/^https:\/\//.test(report_ref)) throw Error("bundle: ссылка на отчёт должна быть https");
  let run_id = run;
  if (run_id === undefined) {
    const runs = new Set((await store.list(where)).filter((r) => r.kind === "run" && r.pair_id === pair_id).map((r) => r.run_id));
    run_id = `${pair_id}-r${runs.size + 1}`;
  } else if (!run_id.startsWith(pair_id + "-")) throw Error("bundle: номер прогона должен начинаться с номера пары");
  const row = { ...where, kind: "run", pair_id, run_id, platform, recorded_by };
  for (const [k, v] of Object.entries({ ad_ref, period_from: from, period_to: to, results, report_ref, idempotency_key }))
    if (v !== undefined) row[k] = v;
  return store.insert(row);
}

// The latest row of a run supersedes earlier ones; earlier rows stay in the table as history.
export function summarize(rows) {
  return rows
    .filter((r) => r.kind === "pair")
    .map((pair) => {
      const latest = new Map();
      for (const run of rows.filter((r) => r.kind === "run" && r.pair_id === pair.pair_id)) latest.set(run.run_id, run);
      return { ...pair, runs: [...latest.values()] };
    });
}

export const showBundles = async (store, where) => summarize(await store.list(scope(where)));

export class MemoryBundleStore {
  rows = [];
  async findPair(where, pair_id) {
    return this.rows.find((r) => r.kind === "pair" && r.client === where.client && r.company === where.company && r.pair_id === pair_id) ?? null;
  }
  async list(where) {
    return this.rows.filter((r) => r.client === where.client && r.company === where.company);
  }
  async insert(row) {
    const stored = { id: this.rows.length + 1, ...structuredClone(row), recorded_at: new Date(Date.now() + this.rows.length).toISOString() };
    this.rows.push(stored);
    return stored;
  }
}
