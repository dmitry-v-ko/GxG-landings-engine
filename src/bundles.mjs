// Bundles: a pair is one landing version plus one creative version; a run is one ad launch of a pair.
// Storage is a port (`store`) so this logic knows nothing about the database behind it.
import { createHash, randomBytes } from "node:crypto";
import { latestHypothesis, requireHypothesis } from "./hypotheses.mjs";

const SLUG = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const RESERVED_KEY = /^(hypothesis|hypothesis_status|metrics):/;

// Letters only: the landing page drops UTM values that look like a phone number.
const letters = (hex, n) =>
  [...hex.slice(0, n)].map((c) => "abcdefghijklmnop"[parseInt(c, 16)]).join("");

// JavaScript numbers lose digits beyond 15-17 significant ones; such values are refused, not rounded.
const significant = (text) => text.replace(/^-/, "").replace(/e.*$/i, "").replace(".", "").replace(/^0+/, "").replace(/0+$/, "").length;
export function parseResults(text) {
  try {
    return JSON.parse(text, (key, value, context) => {
      const source = context?.source ?? "";
      const digits = significant(source);
      if (typeof value === "number" && (!Number.isFinite(value)
        || (/^-?\d+$/.test(source) ? !Number.isSafeInteger(value) : digits > 15)
        // Underflow: a non-zero literal that became zero or a subnormal number.
        || (digits > 0 && Math.abs(value) < Number.MIN_VALUE * 2 ** 52)))
        throw Error("precision");
      return value;
    });
  } catch (e) {
    throw Error(e.message === "precision"
      ? "bundle: число в результатах слишком длинное и потеряет точность; передайте его строкой"
      : "bundle: --results должен быть JSON");
  }
}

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

// The campaign identifiers a published page records as themselves (public/landing.js): the trusted list
// (data-utm-known) and the page's own (data-utm-campaigns); data-campaign is the page's preferred one.
// Null when the page's body does not say.
export function pageCampaigns(html) {
  const body = /<body\b([^>]*)>/i.exec(html)?.[1];
  if (body === undefined) return null;
  const words = (name) => (new RegExp(`\\s${name}="([^"]*)"`).exec(body)?.[1] ?? "").split(/\s+/).filter(Boolean);
  const own = words("data-utm-campaigns");
  const preferred = words("data-campaign")[0] ?? own[0];
  return preferred ? { accepted: new Set([...words("data-utm-known"), ...own, preferred]), preferred } : null;
}

// The link a caller gets for a stored or planned pair: on the client's canonical origin, same path and query, and
// with a utm_campaign the target page accepts. `campaigns(pathname)` returns pageCampaigns of the page or null when
// unknown; an unknown page keeps its campaign. utm_content, utm_source and utm_medium never change.
export function issueLink(link, { baseUrl, campaigns = () => null }) {
  const stored = new URL(link);
  const url = new URL(stored.pathname + stored.search + stored.hash, baseUrl);
  const page = campaigns(url.pathname);
  if (page && !page.accepted.has(url.searchParams.get("utm_campaign"))) url.searchParams.set("utm_campaign", page.preferred);
  return url.toString();
}

// `code` lets an adapter tell a caller's mistake from a storage failure without parsing the message.
const fail = (message, code = "invalid_input") => { throw Object.assign(Error(message), { code }); };

function scope({ client, company }) {
  if (!SLUG.test(client ?? "")) fail("bundle: неверный клиент");
  if (!SLUG.test(company ?? "")) fail("bundle: неверная компания");
  return { client, company };
}

// Validates a pair and builds its row without touching the store.
export function planPair({ client, company, hypothesis, landing, creative, recorded_by }) {
  const where = scope({ client, company });
  if (!SLUG.test(hypothesis ?? "")) fail("bundle: неверная гипотеза");
  if (!landing?.url || !landing?.version) fail("bundle: нужны адрес и версия лендинга");
  if (!SLUG.test(creative?.id ?? "") || !creative.files?.length) fail("bundle: нужен креатив с файлами");
  for (const f of creative.files)
    if (!/^[a-f0-9]{64}$/.test(f.sha256 ?? "")) fail("bundle: у файла креатива нет sha256");
  let link;
  const pair_id = pairId(landing, creative);
  try { link = pairLink(landing, { pair_id, hypothesis }); } catch (e) { fail(e.message); }
  return { ...where, kind: "pair", pair_id, hypothesis, landing, creative, link, recorded_by };
}

// The pair id covers the landing and creative only, so an existing pair must also match the hypothesis and link;
// jsonb does not keep key order, so values are compared with sorted keys.
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
export function samePair(stored, row) {
  return ["hypothesis", "landing", "creative", "link"].every((k) => JSON.stringify(sorted(stored[k] ?? null)) === JSON.stringify(sorted(row[k] ?? null)));
}

// The shared write path for new pairs (MCP and CLI): a pair tests a hypothesis recorded for the same client and
// company. Historical pairs enter only through importLedgerPairs, which does not require a record.
export async function createPair(store, input) {
  const row = planPair(input);
  await requireHypothesis(store, row, row.hypothesis);
  const existing = await store.findPair(row, row.pair_id);
  if (existing && !samePair(existing, row)) fail("bundle: пара с этим лендингом и креативом уже сохранена с другими данными", "conflict");
  if (existing) return { ...existing, existing: true };
  return store.insert(row);
}

// Results and the report format are not fixed yet: results is any JSON object, report_ref points at the original.
// Validates a run and builds its row without touching the store; `run` names an existing run to correct.
export function planRun({ client, company, pair_id, run, platform = "meta", ad_ref, from, to, results, report_ref, idempotency_key, recorded_by }) {
  const where = scope({ client, company });
  if (!/^p[a-p]{16}$/.test(pair_id ?? "")) fail("bundle: пара не найдена", "not_found");
  if (!/^[a-z0-9_-]{1,40}$/.test(platform)) fail("bundle: неверная площадка");
  if ((from && !DATE.test(from)) || (to && !DATE.test(to)) || (from && to && to < from))
    fail("bundle: даты в формате ГГГГ-ММ-ДД, конец не раньше начала");
  if (results === null || (results !== undefined && JSON.stringify(results) === undefined))
    fail("bundle: результаты должны быть значением JSON");
  if (report_ref !== undefined && !/^https:\/\//.test(report_ref)) fail("bundle: ссылка на отчёт должна быть https");
  // Prefixes of the engine's derived operation keys; a raw key never takes one, so it can never equal a derived key.
  if (idempotency_key !== undefined && RESERVED_KEY.test(idempotency_key)) fail("bundle: ключ идемпотентности не может начинаться с hypothesis:, hypothesis_status: или metrics:");
  // A new run gets a random suffix, so parallel writers never share a run id.
  let run_id = run;
  if (run_id === undefined)
    run_id = `${pair_id}-r${idempotency_key ? createHash("sha256").update(idempotency_key).digest("hex").slice(0, 12) : randomBytes(6).toString("hex")}`;
  else if (!/^[A-Za-z0-9_-]{1,80}$/.test(run_id) || !run_id.startsWith(pair_id + "-"))
    fail("bundle: номер прогона должен начинаться с номера пары");
  const row = { ...where, kind: "run", pair_id, run_id, platform, recorded_by };
  for (const [k, v] of Object.entries({ ad_ref, period_from: from, period_to: to, results, report_ref, idempotency_key }))
    if (v !== undefined) row[k] = v;
  return row;
}

export async function addRun(store, input) {
  const where = scope(input);
  if (!(await store.findPair(where, input.pair_id))) fail("bundle: пара не найдена", "not_found");
  const row = planRun(input);
  if (input.run !== undefined && !(await store.list(where)).some((r) => r.kind === "run" && r.pair_id === row.pair_id && r.run_id === row.run_id))
    fail("bundle: прогон для исправления не найден", "not_found");
  return store.insert(row);
}

// A metrics entry holds funnel numbers the engine itself read from PostHog for one pair and period (owner decision
// 2026-12-19): the agent names the pair and the period, never the numbers. The period is whole UTC days, ends no
// later than today and spans at most METRICS_MAX_DAYS days.
export const METRICS_MAX_DAYS = 92;
const realDate = (d) => DATE.test(d ?? "") && !Number.isNaN(Date.parse(d + "T00:00:00Z")) && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;
export function checkMetricsPeriod({ from, to, today }) {
  if (!realDate(from) || !realDate(to)) fail("bundle: даты в формате ГГГГ-ММ-ДД");
  if (to < from) fail("bundle: конец периода раньше начала");
  if (to > today) fail("bundle: период не может заканчиваться в будущем");
  if ((Date.parse(to) - Date.parse(from)) / 86400000 + 1 > METRICS_MAX_DAYS) fail(`bundle: период длиннее ${METRICS_MAX_DAYS} дней`);
}

const METRIC_COUNTS = ["landing_views", "cta_clicks", "leads_saved"];
// The values of a metrics row the table constrains, checked before PostHog is read.
export function checkMetricsRow({ client, company, pair_id, run, idempotency_key, recorded_by }) {
  const where = scope({ client, company });
  if (!/^p[a-p]{16}$/.test(pair_id ?? "")) fail("bundle: пара не найдена", "not_found");
  if (run !== undefined && (!/^[A-Za-z0-9_-]{1,80}$/.test(run) || !run.startsWith(pair_id + "-"))) fail("bundle: номер прогона должен начинаться с номера пары");
  if (typeof recorded_by !== "string" || recorded_by.length < 1 || recorded_by.length > 120) fail("bundle: неверный инициатор");
  if (!/^[A-Za-z0-9:_-]{1,120}$/.test(idempotency_key ?? "")) fail("bundle: неверный ключ операции");
  return where;
}

// The pair's hypothesis key and landing version are stored with the numbers, so a metrics row names what it measured
// without a join; every PostHog event of the pair belongs to that one landing version.
export function planMetrics({ client, company, pair_id, run, from, to, reading, idempotency_key, recorded_by, hypothesis, landing_version }) {
  const where = checkMetricsRow({ client, company, pair_id, run, idempotency_key, recorded_by });
  if (!SLUG.test(hypothesis ?? "") || typeof landing_version !== "string" || !landing_version) fail("bundle: у пары нет гипотезы или версии лендинга");
  if (!METRIC_COUNTS.every((k) => Number.isSafeInteger(reading?.[k]) && reading[k] >= 0) || typeof reading.query !== "string" || !reading.query
    || !/^https:\/\/eu\.posthog\.com\/project\/\d+\//.test(reading.source ?? ""))
    fail("bundle: нет данных PostHog");
  const results = { ...Object.fromEntries(METRIC_COUNTS.map((k) => [k, reading[k]])), hypothesis, landing_version,
    by_version: reading.by_version?.map((v) => ({ ...v, landing_version })),
    by_version_truncated: reading.by_version_truncated, posthog_project: reading.posthog_project, query: reading.query,
    breakdown_query: reading.breakdown_query, read_at: reading.read_at };
  return { ...where, kind: "metrics", pair_id, ...(run === undefined ? {} : { run_id: run }), platform: "posthog",
    period_from: from, period_to: to, results, report_ref: reading.source, idempotency_key, recorded_by };
}

// The latest row of a run, by (recorded_at, id), supersedes earlier ones; earlier rows stay in the table as history.
// recorded_at is compared as the store returns it, so the database's microsecond precision is kept.
// The latest metrics entry of a pair is chosen the same way.
const later = (a, b) => a.recorded_at > b.recorded_at || (a.recorded_at === b.recorded_at && a.id > b.id);
export function summarize(rows) {
  return rows
    .filter((r) => r.kind === "pair")
    .map((pair) => {
      const latest = new Map();
      let metrics = null;
      for (const row of rows.filter((r) => r.pair_id === pair.pair_id)) {
        if (row.kind === "run" && (!latest.has(row.run_id) || later(row, latest.get(row.run_id)))) latest.set(row.run_id, row);
        if (row.kind === "metrics" && (!metrics || later(row, metrics))) metrics = row;
      }
      return { ...pair, runs: [...latest.values()], metrics };
    });
}

// One-time move of the earlier git ledger into the table: same pair ids and original timestamps.
export async function importLedgerPairs(store, lines, { company }) {
  const imported = [];
  for (const line of lines.filter(Boolean)) {
    const old = JSON.parse(line);
    if (old.type !== "pair") throw Error("bundle: в старом журнале ожидались только пары");
    const where = scope({ client: old.client, company });
    if (pairId(old.landing, old.creative) !== old.pair_id) throw Error("bundle: номер пары не совпадает с её содержимым");
    const existing = await store.findPair(where, old.pair_id);
    if (existing) {
      imported.push({ ...existing, existing: true });
      continue;
    }
    imported.push(await store.insert({ ...where, kind: "pair", pair_id: old.pair_id, hypothesis: old.hypothesis,
      landing: old.landing, creative: old.creative, link: old.link, recorded_by: "git-ledger-import", recorded_at: old.created_at }));
  }
  return imported;
}

export const showBundles = async (store, where) => summarize(await store.list(scope(where)));

export class MemoryBundleStore {
  rows = [];
  async findPair(where, pair_id) {
    return this.rows.find((r) => r.kind === "pair" && r.client === where.client && r.company === where.company && r.pair_id === pair_id) ?? null;
  }
  async findHypothesis(where, hypothesis) {
    return latestHypothesis(await this.list(where), hypothesis);
  }
  async list(where) {
    return this.rows.filter((r) => r.client === where.client && r.company === where.company);
  }
  async insert(row) {
    // As the unique index landing_creative_bundles_idempotency and supabaseBundleStore do: one key per client and
    // company; the same operation again returns the stored row, another operation under the key is a conflict.
    const same = row.idempotency_key !== undefined && this.rows.find((r) => r.client === row.client && r.company === row.company && r.idempotency_key === row.idempotency_key);
    if (same) {
      if (Object.keys(row).some((k) => JSON.stringify(sorted(row[k])) !== JSON.stringify(sorted(same[k])))) fail("bundle: ключ идемпотентности уже использован", "conflict");
      return { ...same, existing: true };
    }
    const stored = { id: this.rows.length + 1, recorded_at: new Date(Date.now() + this.rows.length).toISOString(), ...structuredClone(row) };
    // As the database trigger does: the version of a hypothesis row is the previous one plus one.
    if (row.kind === "hypothesis") stored.hypothesis_seq = ((await this.findHypothesis(row, row.hypothesis))?.hypothesis_seq ?? 0) + 1;
    this.rows.push(stored);
    return stored;
  }
}
