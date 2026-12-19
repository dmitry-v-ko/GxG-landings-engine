// Bundle store on the platform Postgres (table public.landing_creative_bundles) through Supabase REST.
const TABLE = "landing_creative_bundles";
const PAGE = 1000;
const OPERATION = ["kind", "pair_id", "run_id", "platform", "ad_ref", "period_from", "period_to", "results", "report_ref", "hypothesis", "landing", "creative", "link", "statement", "target_metric", "expected_change", "status"];
// Key order inside jsonb is not preserved, so compare values with sorted keys.
const canonical = (v) =>
  Array.isArray(v) ? v.map(canonical) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v;
const sameOperation = (a, b) => OPERATION.every((k) => JSON.stringify(canonical(a[k] ?? null)) === JSON.stringify(canonical(b[k] ?? null)));

export function supabaseBundleStore({ url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY, fetch: http = fetch } = {}) {
  if (!url || !key) throw Error("bundle: задайте SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY в окружении");
  const base = new URL(`/rest/v1/${TABLE}`, url);
  if (base.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(base.hostname))
    throw Error("bundle: SUPABASE_URL должен быть https");
  const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  // Errors carry only the status and the database error code; response text and transport errors could echo the key.
  async function call(query, options = {}) {
    let response;
    try {
      response = await http(`${base}?${new URLSearchParams(query)}`, { ...options, redirect: "error", headers: { ...headers, ...options.headers }, signal: AbortSignal.timeout(20000) });
    } catch {
      throw Error("bundle: база недоступна");
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const code = /^[0-9A-Z]{5}$|^PGRST\d{3}$/.test(body?.code ?? "") ? body.code : undefined;
      const error = Error(`bundle: база ответила ${response.status}${code ? " (" + code + ")" : ""}`);
      error.code = code;
      throw error;
    }
    return body;
  }
  const scope = (where) => ({ client: `eq.${where.client}`, company: `eq.${where.company}` });
  return {
    async findPair(where, pair_id) {
      const [row] = await call({ ...scope(where), kind: "eq.pair", pair_id: `eq.${pair_id}`, limit: "1" });
      return row ?? null;
    },
    // The current record of a hypothesis is its highest version, assigned by the database under a per-hypothesis lock.
    async findHypothesis(where, hypothesis) {
      const [row] = await call({ ...scope(where), kind: "eq.hypothesis", hypothesis: `eq.${hypothesis}`, order: "hypothesis_seq.desc", limit: "1" });
      return row ?? null;
    },
    async list(where) {
      // Keyset paging by id: a concurrent insert cannot shift a page boundary and repeat a row. The server may
      // cap a page below PAGE, so only an empty page ends the read. A row committed later with a lower id
      // than one already read appears on the next read.
      const rows = [];
      for (;;) {
        const after = rows.length ? { id: `gt.${rows.at(-1).id}` } : {};
        const page = await call({ ...scope(where), ...after, order: "id.asc", limit: String(PAGE) });
        if (!page.length) return rows;
        rows.push(...page);
      }
    },
    async insert(row) {
      try {
        const [stored] = await call({}, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
        return stored;
      } catch (error) {
        if (error.code !== "23505") throw error;
        // A concurrent writer stored the same pair or hypothesis status, or this exact operation was already recorded
        // under its idempotency key; any other unique violation is a conflict.
        const query = row.idempotency_key
          ? { ...scope(row), idempotency_key: `eq.${row.idempotency_key}` }
          : { ...scope(row), kind: "eq.pair", pair_id: `eq.${row.pair_id}` };
        const [existing] = await call({ ...query, limit: "1" });
        if (!existing) throw Object.assign(Error("bundle: такая запись уже есть"), { code: "conflict" });
        if (!sameOperation(existing, row)) throw Object.assign(Error("bundle: ключ идемпотентности уже использован с другими данными"), { code: "conflict" });
        return { ...existing, existing: true };
      }
    },
  };
}
