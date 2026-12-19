import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  deliverToLoops,
  validateLeadDelivery,
  assertSeparateLoopsKeys,
} from "../src/loops.mjs";
import { checkProfiles } from "../src/profiles.mjs";
import { build } from "../src/build.mjs";
import { startServer } from "../src/server.mjs";
import { fixtureRoot } from "./support/fixture.mjs";

const KEY = "test-reverse-key-not-real";
const delivery = {
  kind: "loops",
  client: "reverse",
  apiKeyEnv: "LOOPS_API_KEY_REVERSE",
  mailingListId: "list_reverse_waitlist",
  userGroup: "reverse-waitlist",
  consentTextVersion: "ru-2026-12-19",
};
const lead = {
  email: "person@example.com",
  version: "budget",
  campaign: "reverse_budget",
  source: "hero",
  consent: true,
  utm: { utm_source: "meta", utm_medium: "paid", utm_campaign: "h1", utm_content: "pabcdefghijklmnop", utm_term: "t" },
};
const env = { LOOPS_API_KEY_REVERSE: KEY };
const reply = (status, body) => async () => new Response(JSON.stringify(body), { status });

test("success upserts one contact into the client's list with consent, source, UTM and pair id", async () => {
  const calls = [];
  const now = new Date("2026-12-19T10:00:00.000Z");
  const result = await deliverToLoops(lead, delivery, {
    env,
    host: "reverse.example",
    now,
    fetcher: async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify({ success: true, id: "c1" }), { status: 200 });
    },
  });
  assert.deepEqual(result, { id: "c1" });
  assert.equal(calls.length, 1);
  const { url, options } = calls[0];
  assert.equal(url, "https://app.loops.so/api/v1/contacts/update");
  assert.equal(options.method, "PUT");
  assert.equal(options.redirect, "error");
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(options.headers.Authorization, "Bearer " + KEY);
  const body = JSON.parse(options.body);
  assert.deepEqual(body, {
    email: "person@example.com",
    source: "landing:budget@reverse.example",
    userGroup: "reverse-waitlist",
    mailingLists: { list_reverse_waitlist: true },
    landingVersion: "budget",
    landingCampaign: "reverse_budget",
    landingForm: "hero",
    waitlistConsent: true,
    waitlistConsentAt: "2026-12-19T10:00:00.000Z",
    waitlistConsentVersion: "ru-2026-12-19",
    utmSource: "meta",
    utmMedium: "paid",
    utmCampaign: "h1",
    utmContent: "pabcdefghijklmnop",
    utmTerm: "t",
    pairId: "pabcdefghijklmnop",
  });
  assert.equal("subscribed" in body, false, "subscribed must never be sent");
});

test("pair id is omitted when utm_content is not a pair id; unsafe host is replaced", async () => {
  let body;
  await deliverToLoops({ ...lead, utm: { utm_content: "banner" } }, delivery, {
    env,
    host: "evil host/<x>",
    fetcher: async (_, o) => {
      body = JSON.parse(o.body);
      return new Response(JSON.stringify({ success: true, id: "c" }), { status: 200 });
    },
  });
  assert.equal("pairId" in body, false);
  assert.equal(body.source, "landing:budget@unknown");
});

test("a duplicate contact is updated, not an error", async () => {
  const fetcher = reply(200, { success: true, id: "same" });
  const a = await deliverToLoops(lead, delivery, { env, fetcher });
  const b = await deliverToLoops(lead, delivery, { env, fetcher });
  assert.equal(a.id, b.id);
});

test("4xx, 429, 5xx, network errors and bad bodies fail once, without retry and without the key", async () => {
  for (const [fetcher, code] of [
    [reply(400, { success: false, message: "Invalid email address." }), "loops_rejected"],
    [reply(401, { success: false, message: "Invalid API key " + KEY }), "loops_rejected"],
    [reply(200, { success: false }), "loops_rejected"],
    [reply(429, {}), "loops_unavailable"],
    [reply(500, {}), "loops_unavailable"],
    [async () => { throw Error("connect failed with " + KEY); }, "loops_unreachable"],
    [async () => new Response("<html>", { status: 502 }), "loops_unavailable"],
  ]) {
    let calls = 0;
    await assert.rejects(
      deliverToLoops(lead, delivery, { env, fetcher: async (...a) => (calls++, fetcher(...a)) }),
      (e) => e.code === code && !e.message.includes(KEY) && !String(e.stack).includes(KEY),
    );
    assert.equal(calls, 1);
  }
});

test("missing key, list or consent version refuses before any request", async () => {
  const never = async () => assert.fail("fetch must not be called");
  for (const [d, e] of [
    [delivery, {}],
    [{ ...delivery, mailingListId: "" }, env],
    [{ ...delivery, consentTextVersion: "" }, env],
    [undefined, env],
    [{ ...delivery, apiKeyEnv: "LOOPS_API_KEY" }, { LOOPS_API_KEY: KEY }],
  ])
    await assert.rejects(deliverToLoops(lead, d, { env: e, fetcher: never }), { code: "loops_not_configured" });
});

test("cross-client: never falls back to another client's key or a shared LOOPS_API_KEY", async () => {
  const never = async () => assert.fail("fetch must not be called");
  await assert.rejects(
    deliverToLoops(lead, delivery, {
      env: { LOOPS_API_KEY: "shared", LOOPS_API_KEY_GXG: "gxg-key" },
      fetcher: never,
    }),
    { code: "loops_not_configured" },
  );
  let auth;
  await deliverToLoops(lead, delivery, {
    env: { LOOPS_API_KEY: "shared", LOOPS_API_KEY_GXG: "gxg-key", LOOPS_API_KEY_REVERSE: KEY },
    fetcher: async (_, o) => {
      auth = o.headers.Authorization;
      return new Response(JSON.stringify({ success: true, id: "c" }), { status: 200 });
    },
  });
  assert.equal(auth, "Bearer " + KEY);
});

test("profile config: client-specific key name, own client id, no shared key between clients", () => {
  validateLeadDelivery(delivery, "reverse");
  validateLeadDelivery(undefined, "reverse");
  validateLeadDelivery({ kind: "webhook" }, "reverse");
  for (const bad of [
    { ...delivery, apiKeyEnv: "LOOPS_API_KEY" },
    { ...delivery, apiKeyEnv: "OTHER_KEY" },
    { ...delivery, client: "gxg" },
    { ...delivery, userGroup: "" },
    { ...delivery, kind: "smtp" },
  ])
    assert.throws(() => validateLeadDelivery(bad, "reverse"), /leadDelivery/);
  assert.throws(
    () =>
      assertSeparateLoopsKeys([
        { id: "reverse", leadDelivery: delivery },
        { id: "gxg", leadDelivery: { ...delivery, client: "gxg" } },
      ]),
    /LOOPS_API_KEY_REVERSE is shared by reverse and gxg/,
  );
});

test("npm run check fails when two client profiles share one Loops key variable", async () => {
  const root = await fixtureRoot();
  await checkProfiles(root);
  const path = join(root, "clients/_template/profile.json");
  const p = JSON.parse(await readFile(path, "utf8"));
  p.leadDelivery = { ...delivery, client: "_template" };
  await writeFile(path, JSON.stringify(p));
  await assert.rejects(checkProfiles(root), /shared by/);
});

async function packagedHandler({ demoMode }) {
  const root = await fixtureRoot();
  const b = await build({ root, codes: ["budget"], outputRoot: await mkdtemp(join(tmpdir(), "loops-api-")) });
  const runtimePath = join(b.directory, "lib/runtime.json");
  const runtime = JSON.parse(await readFile(runtimePath, "utf8"));
  assert.equal(runtime.leadDelivery.apiKeyEnv, "LOOPS_API_KEY_REVERSE");
  runtime.demoMode = demoMode;
  runtime.leadDelivery = delivery;
  await writeFile(runtimePath, JSON.stringify(runtime));
  return (await import(pathToFileURL(join(b.directory, "api/subscribe.mjs")))).default;
}

async function call(handler) {
  const result = {};
  const res = {
    setHeader() {},
    status(s) { result.status = s; return this; },
    json(v) { result.body = v; return this; },
  };
  await handler(
    {
      method: "POST",
      headers: { host: "reverse.example", "content-type": "application/json" },
      body: { email: "a@example.com", version: "budget", source: "hero", consent: true },
    },
    res,
  );
  return result;
}

test("packaged handler: demo mode is still 503 with a key set; live mode sends to Loops or refuses", async () => {
  const saved = { key: process.env.LOOPS_API_KEY_REVERSE, fetch: globalThis.fetch };
  const calls = [];
  globalThis.fetch = async (url, o) => {
    calls.push(url);
    return new Response(JSON.stringify({ success: true, id: "c" }), { status: 200 });
  };
  try {
    process.env.LOOPS_API_KEY_REVERSE = KEY;
    assert.deepEqual(await call(await packagedHandler({ demoMode: true })), { status: 503, body: { error: "demo_mode" } });
    assert.equal(calls.length, 0);
    const live = await packagedHandler({ demoMode: false });
    assert.deepEqual(await call(live), { status: 200, body: { ok: true, saved: "loops" } });
    assert.deepEqual(calls, ["https://app.loops.so/api/v1/contacts/update"]);
    delete process.env.LOOPS_API_KEY_REVERSE;
    assert.deepEqual(await call(live), { status: 503, body: { error: "receiver_not_configured" } });
    process.env.LOOPS_API_KEY_REVERSE = KEY;
    globalThis.fetch = reply(500, {});
    assert.deepEqual(await call(live), { status: 502, body: { error: "delivery_failed" } });
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.key === undefined) delete process.env.LOOPS_API_KEY_REVERSE;
    else process.env.LOOPS_API_KEY_REVERSE = saved.key;
  }
});

const gxgTest = {
  kind: "loops",
  client: "gxg-test",
  apiKeyEnv: "LOOPS_API_KEY_GXG_TEST",
  mailingListIdEnv: "LOOPS_LIST_GXG_TEST",
  userGroup: "gxg-test",
  consentTextVersion: "gxg-test-1",
};

test("gxg-test reads its list from its own env variable and never uses reVerse's key or list", async () => {
  const never = async () => assert.fail("fetch must not be called");
  for (const e of [
    { LOOPS_API_KEY_GXG_TEST: "gxg" },
    { LOOPS_LIST_GXG_TEST: "gxg_list", LOOPS_API_KEY_REVERSE: KEY },
    { LOOPS_API_KEY_REVERSE: KEY, LOOPS_API_KEY: "shared", LOOPS_LIST_REVERSE: "rev_list" },
  ])
    await assert.rejects(deliverToLoops(lead, gxgTest, { env: e, fetcher: never }), { code: "loops_not_configured" });
  let call;
  await deliverToLoops(lead, gxgTest, {
    env: { LOOPS_API_KEY_GXG_TEST: "gxg", LOOPS_LIST_GXG_TEST: "gxg_list", LOOPS_API_KEY_REVERSE: KEY },
    fetcher: async (_, o) => {
      call = o;
      return new Response(JSON.stringify({ success: true, id: "c" }), { status: 200 });
    },
  });
  assert.equal(call.headers.Authorization, "Bearer gxg");
  assert.deepEqual(JSON.parse(call.body).mailingLists, { gxg_list: true });
  assert.equal(JSON.parse(call.body).userGroup, "gxg-test");
  await assert.rejects(
    deliverToLoops(lead, delivery, { env: { LOOPS_API_KEY_GXG_TEST: "gxg", LOOPS_LIST_GXG_TEST: "gxg_list" }, fetcher: never }),
    { code: "loops_not_configured" },
  );
  validateLeadDelivery(gxgTest, "gxg-test");
  assert.throws(() => validateLeadDelivery({ ...gxgTest, mailingListIdEnv: "LOOPS_LIST" }, "gxg-test"), /leadDelivery/);
  assert.throws(() => validateLeadDelivery({ ...gxgTest, mailingListId: "x" }, "gxg-test"), /leadDelivery/);
  assert.throws(
    () => assertSeparateLoopsKeys([{ id: "gxg-test", leadDelivery: gxgTest }, { id: "other", leadDelivery: { ...gxgTest, client: "other", apiKeyEnv: "LOOPS_API_KEY_OTHER" } }]),
    /LOOPS_LIST_GXG_TEST is shared/,
  );
});

test("repository profiles: reVerse stays unconfigured, gxg-test uses its own variables", async () => {
  const reverse = JSON.parse(await readFile("clients/reverse/profile.json", "utf8")).leadDelivery;
  const gxg = JSON.parse(await readFile("clients/gxg-test/profile.json", "utf8")).leadDelivery;
  assert.equal(reverse.apiKeyEnv, "LOOPS_API_KEY_REVERSE");
  assert.equal(reverse.mailingListId, "");
  assert.equal(reverse.consentTextVersion, "");
  assert.deepEqual(gxg, gxgTest);
});

test("local stand: LOCAL_LEAD_CLIENT=gxg-test writes to Loops only after demo mode is off", async (t) => {
  const root = await fixtureRoot();
  const env = {
    LOCAL_LEAD_CLIENT: "gxg-test",
    LOOPS_API_KEY_GXG_TEST: "gxg",
    LOOPS_LIST_GXG_TEST: "gxg_list",
    LOOPS_API_KEY_REVERSE: KEY,
  };
  const server = await startServer({ root, port: 0, quiet: true, env });
  t.after(() => server.close());
  const realFetch = globalThis.fetch;
  const loops = [];
  globalThis.fetch = async (url, o) => {
    if (String(url).startsWith("https://app.loops.so/")) {
      loops.push(o);
      return new Response(JSON.stringify({ success: true, id: "c" }), { status: 200 });
    }
    return realFetch(url, o);
  };
  t.after(() => (globalThis.fetch = realFetch));
  const base = "http://127.0.0.1:" + server.address().port;
  const submit = () =>
    fetch(base + "/api/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "owner@example.com", version: "budget", source: "hero", consent: true }),
    });
  let r = await submit();
  assert.equal(r.status, 503);
  assert.equal(loops.length, 0);
  await writeFile(join(root, "data/settings.json"), JSON.stringify({ baseUrl: "", analyticsId: "", demoMode: false }));
  r = await submit();
  assert.deepEqual(await r.json(), { ok: true, saved: "loops" });
  assert.equal(loops.length, 1);
  assert.equal(loops[0].headers.Authorization, "Bearer gxg");
  assert.deepEqual(JSON.parse(loops[0].body).mailingLists, { gxg_list: true });
});
