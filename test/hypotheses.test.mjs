import test from "node:test";
import assert from "node:assert/strict";
import { MemoryBundleStore } from "../src/bundles.mjs";
import { createHypothesis, latestHypothesis, requireHypothesis, summarizeHypotheses, updateHypothesisStatus } from "../src/hypotheses.mjs";
import { supabaseBundleStore } from "../src/adapters/bundles/supabase.mjs";

const where = { client: "reverse", company: "reverse" };
const fields = { statement: "Budget framing lifts signups", target_metric: "signup conversion", expected_change: "+20%" };

test("a hypothesis starts as a draft, only moves forward and keeps its fields in every row", async () => {
  const store = new MemoryBundleStore();
  const first = await createHypothesis(store, { ...where, hypothesis: "budget", ...fields, recorded_by: "a" });
  assert.equal(first.status, "draft");
  await assert.rejects(createHypothesis(store, { ...where, hypothesis: "budget", ...fields, recorded_by: "a" }), (e) => e.code === "conflict");
  await assert.rejects(updateHypothesisStatus(store, { ...where, hypothesis: "budget", status: "confirmed", recorded_by: "b" }), (e) => e.code === "conflict");
  await updateHypothesisStatus(store, { ...where, hypothesis: "budget", status: "running", recorded_by: "b" });
  const done = await updateHypothesisStatus(store, { ...where, hypothesis: "budget", status: "rejected", recorded_by: "c" });
  assert.deepEqual([done.statement, done.target_metric, done.expected_change], Object.values(fields));
  for (const status of ["draft", "running", "confirmed"])
    await assert.rejects(updateHypothesisStatus(store, { ...where, hypothesis: "budget", status, recorded_by: "c" }), (e) => e.code === "conflict");
  await assert.rejects(updateHypothesisStatus(store, { ...where, hypothesis: "other", status: "running", recorded_by: "c" }), (e) => e.code === "not_found");
  await assert.rejects(requireHypothesis(store, { client: "other", company: "other" }, "budget"), (e) => e.code === "not_found");
  assert.deepEqual(store.rows.map((r) => `${r.status}:${r.hypothesis_seq}`), ["draft:1", "running:2", "rejected:3"]);
});

test("bad input is refused before the store", async () => {
  const store = new MemoryBundleStore();
  for (const bad of [{ hypothesis: "Bad Key" }, { statement: "  " }, { target_metric: "" }, { expected_change: "x".repeat(201) }, { client: "../x" }])
    await assert.rejects(createHypothesis(store, { ...where, hypothesis: "budget", ...fields, recorded_by: "a", ...bad }), (e) => e.code === "invalid_input");
  assert.equal(store.rows.length, 0);
});

test("the journal picks the current row by version, not by time or id, and shows its creation and pairs", () => {
  const h = (id, hypothesis, status, hypothesis_seq, recorded_at, recorded_by) => ({ id, kind: "hypothesis", hypothesis, status, hypothesis_seq, recorded_at, recorded_by, ...fields });
  // Review r5: rejected waited for the lock, so its time and id were taken before running's.
  const rows = [
    h(1, "budget", "draft", 1, "2026-12-19T10:00:00.000001+00:00", "a"),
    h(2, "goals", "draft", 1, "2026-12-19T11:00:00+00:00", "a"),
    h(3, "budget", "rejected", 3, "2026-12-19T12:00:00+00:00", "c"),
    h(4, "budget", "running", 2, "2026-12-19T12:00:01+00:00", "b"),
    { id: 5, kind: "pair", pair_id: "paaaaaaaaaaaaaaaa", hypothesis: "budget" },
  ];
  const [goals, budget] = summarizeHypotheses(rows);
  assert.equal(goals.hypothesis, "goals");
  assert.deepEqual([budget.status, budget.recorded_by, budget.created_by, budget.created_at, budget.pair_ids],
    ["rejected", "c", "a", "2026-12-19T10:00:00.000001+00:00", ["paaaaaaaaaaaaaaaa"]]);
  assert.equal(latestHypothesis(rows, "budget").status, "rejected");
});

test("Supabase: the current hypothesis is the latest row, and another unique violation is a conflict", async () => {
  const calls = [];
  const replies = [
    { status: 200, body: [{ id: 9, kind: "hypothesis", hypothesis: "budget", status: "running" }] },
    { status: 409, body: { code: "23505", message: "duplicate key" } },
    { status: 200, body: [] },
  ];
  const fetch = async (url, init) => {
    calls.push({ url: new URL(url), init });
    const { status, body } = replies.shift();
    return new Response(JSON.stringify(body), { status });
  };
  const store = supabaseBundleStore({ url: "https://db.example.test", key: "test-key", fetch });
  assert.equal((await store.findHypothesis(where, "budget")).status, "running");
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), {
    client: "eq.reverse", company: "eq.reverse", kind: "eq.hypothesis", hypothesis: "eq.budget", order: "hypothesis_seq.desc", limit: "1",
  });
  await assert.rejects(store.insert({ ...where, kind: "hypothesis", hypothesis: "budget", status: "confirmed", idempotency_key: "k-00000001" }),
    (e) => e.code === "conflict" && !e.message.includes("test-key"));
});
