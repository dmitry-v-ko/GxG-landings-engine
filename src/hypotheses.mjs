// Hypotheses journal: one record per hypothesis key of a client, stored in the bundle table as kind 'hypothesis'.
// Rows are append-only: a status change is a new full row. The database numbers the rows of one hypothesis
// (hypothesis_seq) under a lock, and the highest number is the current record. recorded_at and id are assigned
// before that lock and can disagree with the order of transitions, so they are never used to pick a record.
// Statuses only move forward, so each status appears at most once per hypothesis.
const SLUG = /^[a-z0-9][a-z0-9_-]{0,62}$/;
export const NEXT_STATUS = { draft: ["running", "rejected"], running: ["confirmed", "rejected"], confirmed: [], rejected: [] };

const fail = (message, code = "invalid_input") => { throw Object.assign(Error(message), { code }); };
const text = (value, max) => typeof value === "string" && value.trim().length > 0 && value.length <= max;

function scope({ client, company }) {
  if (!SLUG.test(client ?? "")) fail("hypothesis: неверный клиент");
  if (!SLUG.test(company ?? "")) fail("hypothesis: неверная компания");
  return { client, company };
}

// Validates a new hypothesis and builds its first row without touching the store; a new hypothesis is always a draft.
export function planHypothesis({ client, company, hypothesis, statement, target_metric, expected_change, recorded_by, idempotency_key }) {
  const where = scope({ client, company });
  if (!SLUG.test(hypothesis ?? "")) fail("hypothesis: неверный ключ гипотезы");
  if (!text(statement, 2000)) fail("hypothesis: нужна формулировка до 2000 символов");
  if (!text(target_metric, 200)) fail("hypothesis: нужна целевая метрика до 200 символов");
  if (!text(expected_change, 200)) fail("hypothesis: нужно ожидаемое изменение до 200 символов");
  const row = { ...where, kind: "hypothesis", hypothesis, statement, target_metric, expected_change, status: "draft", recorded_by };
  if (idempotency_key !== undefined) row.idempotency_key = idempotency_key;
  return row;
}

// The next row of an existing hypothesis: every descriptive field is carried over, only the status changes.
export function planStatus(current, { status, recorded_by, idempotency_key }) {
  if (!current) fail("hypothesis: гипотеза не найдена", "not_found");
  if (!(NEXT_STATUS[current.status] ?? []).includes(status))
    fail(`hypothesis: из статуса ${current.status} нельзя перейти в ${status}`, "conflict");
  const row = { client: current.client, company: current.company, kind: "hypothesis", hypothesis: current.hypothesis,
    statement: current.statement, target_metric: current.target_metric, expected_change: current.expected_change, status, recorded_by };
  if (idempotency_key !== undefined) row.idempotency_key = idempotency_key;
  return row;
}

export async function requireHypothesis(store, where, hypothesis) {
  const current = await store.findHypothesis(scope(where), hypothesis);
  if (!current) fail("hypothesis: у клиента нет записи этой гипотезы", "not_found");
  return current;
}

export async function createHypothesis(store, input) {
  const row = planHypothesis(input);
  if (await store.findHypothesis(row, row.hypothesis)) fail("hypothesis: гипотеза с этим ключом уже есть", "conflict");
  return store.insert(row);
}

export async function updateHypothesisStatus(store, { client, company, hypothesis, ...change }) {
  return store.insert(planStatus(await store.findHypothesis(scope({ client, company }), hypothesis), change));
}

const later = (a, b) => a.hypothesis_seq > b.hypothesis_seq;
// Only for ordering different hypotheses in the list, never for picking a record of one hypothesis.
const createdLater = (a, b) => a.recorded_at > b.recorded_at || (a.recorded_at === b.recorded_at && a.id > b.id);
export const latestHypothesis = (rows, hypothesis) => rows
  .filter((r) => r.kind === "hypothesis" && r.hypothesis === hypothesis)
  .reduce((best, r) => (!best || later(r, best) ? r : best), null);

// Current record per hypothesis, newest first by creation, with when it was created and the pairs that test it.
export function summarizeHypotheses(rows) {
  const byKey = new Map();
  for (const r of rows.filter((r) => r.kind === "hypothesis")) {
    const entry = byKey.get(r.hypothesis) ?? { first: r, latest: r };
    if (later(entry.first, r)) entry.first = r;
    if (later(r, entry.latest)) entry.latest = r;
    byKey.set(r.hypothesis, entry);
  }
  return [...byKey.values()]
    .sort((a, b) => (createdLater(a.first, b.first) ? -1 : 1))
    .map(({ first, latest }) => ({ ...latest, created_at: first.recorded_at, created_by: first.recorded_by,
      pair_ids: rows.filter((r) => r.kind === "pair" && r.hypothesis === latest.hypothesis).map((r) => r.pair_id) }));
}
