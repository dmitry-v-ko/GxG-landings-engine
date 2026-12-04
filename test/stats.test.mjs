import test from "node:test";
import assert from "node:assert/strict";
import { stats, parseStatsArgs } from "../src/stats.mjs";
const key = "phx_fake_read_key";
const reply = (columns, results, calls = []) => async (url, options) => {
  calls.push({ url, options, body: JSON.parse(options.body) });
  return Response.json({ columns, results });
};
test("versions query goes to the EU project and marks small samples", async () => {
  const calls = [];
  const out = await stats({
    ...parseStatsArgs(["versions", "--days", "7", "--env", "staging"]),
    key,
    request: reply(
      ["version", "visitors", "clickers", "leads"],
      [["budget", 400, 100, 20], ["goals", 199, 50, 20], ["admin", 0, 0, 0]],
      calls,
    ),
  });
  assert.equal(calls[0].url, "https://eu.posthog.com/api/projects/371221/query/");
  assert.equal(calls[0].options.headers.Authorization, "Bearer " + key);
  assert.deepEqual(calls[0].body.query.values, { environment: "staging", days: 7 });
  assert.deepEqual(out.results.map((r) => r.insufficient_data), [false, true, true]);
  assert.equal(out.results[0].lead_rate, 0.05);
  assert.equal(out.results[2].lead_rate, null);
});
test("arguments are strict and the marker cannot carry a query", () => {
  assert.equal(parseStatsArgs(["proof", "--marker", "proof-12345"]).marker, "proof-12345");
  for (const args of [
    [], ["toString"], ["versions", "--days", "0"], ["versions", "--days"],
    ["versions", "--env", "x"], ["versions", "--marker", "proof-12345"],
    ["proof"], ["proof", "--marker", "proof-1234567"], ["proof", "--marker", "x' OR 1=1 --"],
  ])
    assert.throws(() => parseStatsArgs(args), /stats/);
});
test("health lists enabled versions with no events", async () => {
  const out = await stats({
    ...parseStatsArgs(["health"]),
    key,
    rows: [
      { code: "budget", enabled: "true" },
      { code: "goals", enabled: "true" },
      { code: "off", enabled: "false" },
    ],
    request: reply(["version"], [["budget"]]),
  });
  assert.deepEqual(out.enabled_versions_without_events, ["goals"]);
});
test("errors explain the status and never print the key", async () => {
  const base = parseStatsArgs(["versions"]);
  for (const status of [401, 403, 429, 500])
    await assert.rejects(
      stats({ ...base, key, request: async () => new Response(key, { status }) }),
      (e) => e.message.includes(status) && !e.message.includes(key),
    );
  await assert.rejects(
    stats({ ...base, key, request: async () => { throw Error(key); } }),
    (e) => !e.message.includes(key),
  );
  await assert.rejects(stats({ ...base, key: "" }), /POSTHOG_READ_KEY/);
});
