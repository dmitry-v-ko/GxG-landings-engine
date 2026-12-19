// Bundle store on the platform Postgres (table public.landing_creative_bundles) through Supabase REST.
const TABLE = "landing_creative_bundles";

export function supabaseBundleStore({ url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY, fetch: http = fetch } = {}) {
  if (!url || !key) throw Error("bundle: задайте SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY в окружении");
  const base = new URL(`/rest/v1/${TABLE}`, url);
  if (base.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(base.hostname))
    throw Error("bundle: SUPABASE_URL должен быть https");
  const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  async function call(query, options = {}) {
    const response = await http(`${base}?${new URLSearchParams(query)}`, { ...options, headers: { ...headers, ...options.headers }, signal: AbortSignal.timeout(20000) });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const error = Error(`bundle: база ответила ${response.status}${body?.message ? ": " + body.message : ""}`);
      error.code = body?.code;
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
    async list(where) {
      return call({ ...scope(where), order: "recorded_at.asc,id.asc" });
    },
    async insert(row) {
      try {
        const [stored] = await call({}, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
        return stored;
      } catch (error) {
        // A concurrent writer stored the same pair or the same idempotent run first: return that row.
        if (error.code !== "23505") throw error;
        const query = row.idempotency_key
          ? { ...scope(row), idempotency_key: `eq.${row.idempotency_key}` }
          : { ...scope(row), kind: "eq.pair", pair_id: `eq.${row.pair_id}` };
        const [existing] = await call({ ...query, limit: "1" });
        if (!existing) throw error;
        return { ...existing, existing: true };
      }
    },
  };
}
