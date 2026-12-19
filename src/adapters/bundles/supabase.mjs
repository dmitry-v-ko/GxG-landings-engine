// Bundle store on the platform Postgres (table public.landing_creative_bundles) through Supabase REST.
const TABLE = "landing_creative_bundles";
const PAGE = 1000;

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
      response = await http(`${base}?${new URLSearchParams(query)}`, { ...options, headers: { ...headers, ...options.headers }, signal: AbortSignal.timeout(20000) });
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
  const same = (a, b) => a.kind === b.kind && a.pair_id === b.pair_id && (a.run_id ?? null) === (b.run_id ?? null);
  return {
    async findPair(where, pair_id) {
      const [row] = await call({ ...scope(where), kind: "eq.pair", pair_id: `eq.${pair_id}`, limit: "1" });
      return row ?? null;
    },
    async list(where) {
      const rows = [];
      for (let offset = 0; ; offset += PAGE) {
        const page = await call({ ...scope(where), order: "id.asc", limit: String(PAGE), offset: String(offset) });
        rows.push(...page);
        if (page.length < PAGE) return rows;
      }
    },
    async insert(row) {
      try {
        const [stored] = await call({}, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
        return stored;
      } catch (error) {
        if (error.code !== "23505") throw error;
        // A concurrent writer stored the same pair, or this exact operation was already recorded under its idempotency key.
        const query = row.idempotency_key
          ? { ...scope(row), idempotency_key: `eq.${row.idempotency_key}` }
          : { ...scope(row), kind: "eq.pair", pair_id: `eq.${row.pair_id}` };
        const [existing] = await call({ ...query, limit: "1" });
        if (!existing) throw error;
        if (!same(existing, row)) throw Error("bundle: ключ идемпотентности уже занят другой записью");
        return { ...existing, existing: true };
      }
    },
  };
}
