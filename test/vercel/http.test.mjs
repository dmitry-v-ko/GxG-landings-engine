import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";

const mod = await import("../../src/adapters/vercel/index.mjs").catch(() => ({}));
const bindings = { reverse: { projectId: "prj_test", orgId: "team_test", baseUrl: "https://example.test" } };
const html = '<body data-posthog-key="public" data-posthog-host="https://eu.i.posthog.com"><script src="/landing.js"></script><div class="analytics-consent"></div></body>';
async function fixture(t, handler) {
  assert.equal(typeof mod.VercelPublisher, "function");
  const stateDirectory = await mkdtemp(join(tmpdir(), "gxg-http-"));
  t.after(() => rm(stateDirectory, { recursive: true, force: true }));
  const calls = [];
  const failures = [];
  const server = createServer(async (incoming, outgoing) => {
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      const headers = { ...incoming.headers, Authorization: incoming.headers.authorization };
      const body = incoming.headers["content-type"] === "application/json" ? bytes.toString() : bytes;
      const result = await handler(new URL(incoming.url, incoming.headers["x-fixture-origin"]), { method: incoming.method, headers, body });
      outgoing.writeHead(result.status, Object.fromEntries(result.headers));
      outgoing.end(Buffer.from(await result.arrayBuffer()));
    } catch (error) {
      if (error.code === "ERR_ASSERTION") failures.push(error);
      incoming.socket.destroy();
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); assert.deepEqual(failures, []); });
  const request = async (url, options) => {
    calls.push({ url: String(url), options });
    assert.equal(options.redirect, "error");
    const target = new URL(url);
    return fetch(`http://127.0.0.1:${server.address().port}${target.pathname}${target.search}`, { ...options, headers: { ...options.headers, "x-fixture-origin": target.origin } });
  };
  return { calls, publisher: new mod.VercelPublisher({ stateDirectory, bindings, token: "fake_vercel_secret", request, wait: async () => {}, pollLimit: 2 }) };
}
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });

test("[AC-14] [AC-15] Vercel uploads a static site, attaches only intent/build metadata and verifies without credentials", async t => {
  let deployed;
  const { publisher, calls } = await fixture(t, (url, options) => {
    if (url.hostname === "example.test") {
      assert.equal(options.headers?.Authorization, undefined);
      return new Response(html);
    }
    assert.equal(options.headers.Authorization, "Bearer fake_vercel_secret");
    assert.equal(url.searchParams.get("teamId"), "team_test");
    if (url.pathname.startsWith("/v9/projects/")) return response({ id: "prj_test", accountId: "team_test", name: "fixture", targets: deployed ? { production: deployed } : {} });
    if (url.pathname === "/v2/files") return response({});
    if (url.pathname === "/v13/deployments" && options.method === "POST") {
      const body = JSON.parse(options.body);
      assert.equal(body.project, "prj_test");
      assert.equal(body.target, "production");
      assert.equal(body.projectSettings.buildCommand, "");
      assert.equal(body.projectSettings.installCommand, "");
      assert.deepEqual(Object.keys(body.meta).sort(), ["gxg_build_id", "gxg_intent_id"]);
      assert.equal(body.meta.gxg_intent_id, "intent-a");
      assert.ok(!options.body.includes("fake_vercel_secret"));
      deployed = { id: "dpl_one", meta: body.meta, readyState: "READY", target: "production", aliasAssigned: true };
      return response(deployed);
    }
    if (url.pathname === "/v13/deployments/dpl_one") return response(deployed);
    throw Error(`Unexpected fixture route ${url.pathname}`);
  });
  const result = await publisher.deploy({ clientId: "reverse", intentId: "intent-a", files: { "h/budget/a/index.html": html, "landing.js": "// tracker" } });
  assert.equal(result.deploymentId, "dpl_one");
  assert.equal(calls.filter(c => c.options.method === "POST" && new URL(c.url).pathname === "/v13/deployments").length, 1);
  assert.equal(calls.at(-1).url, "https://example.test/h/budget/a/");
});

test("[AC-15] metadata lookup falls back to paginated listing and ignores unrelated deployments", async t => {
  const { publisher, calls } = await fixture(t, url => {
    if (url.pathname === "/v6/deployments") {
      assert.equal(url.searchParams.get("projectId"), "prj_test");
      if (url.searchParams.has("meta-gxg_intent_id")) return response({}, 400);
      if (!url.searchParams.has("until")) return response({ deployments: [{ uid: "dpl_other", meta: { gxg_intent_id: "other" } }], pagination: { next: 100 } });
      assert.equal(url.searchParams.get("until"), "100");
      return response({ deployments: [{ uid: "dpl_match", meta: { gxg_intent_id: "intent-a" } }], pagination: { next: null } });
    }
    if (url.pathname === "/v13/deployments/dpl_match") return response({ id: "dpl_match", projectId: "prj_test", readyState: "READY", target: "production", readySubstate: "PROMOTED", aliasAssigned: true, meta: { gxg_intent_id: "intent-a", gxg_build_id: "build-a" } });
    throw Error("Unexpected fixture route");
  });
  const found = await publisher.findByIntent("intent-a");
  assert.equal(found.id, "dpl_match");
  assert.equal(found.promoted, true);
  assert.equal(calls.filter(c => new URL(c.url).pathname === "/v6/deployments").length, 3);
});

test("[AC-15] READY without promotion is unknown, not a successful reconciliation", async t => {
  const { publisher } = await fixture(t, url => {
    if (url.pathname === "/v6/deployments") return response({ deployments: [{ uid: "dpl_staged", meta: { gxg_intent_id: "intent-a" } }], pagination: { next: null } });
    if (url.pathname === "/v13/deployments/dpl_staged") return response({ id: "dpl_staged", projectId: "prj_test", readyState: "READY", target: "production", readySubstate: "STAGED", aliasAssigned: false, meta: { gxg_intent_id: "intent-a" } });
    if (url.pathname.startsWith("/v9/projects/")) return response({ id: "prj_test", accountId: "team_test", targets: {} });
    throw Error("Unexpected fixture route");
  });
  assert.equal((await mod.reconcilePublication(publisher, { intent_id: "intent-a", execution_id: "e" })).finding, "unknown");
});

test("[AC-16] HTTP timeout after POST never retries and response bodies cannot leak secrets", async t => {
  let posts = 0;
  const { publisher } = await fixture(t, (url, options) => {
    if (url.pathname.startsWith("/v9/projects/")) return response({ id: "prj_test", accountId: "team_test", name: "fixture", targets: {} });
    if (url.pathname === "/v2/files") return response({});
    if (options.method === "POST") { posts++; throw Error("fake_vercel_secret"); }
    return response({ error: { message: "fake_vercel_secret" } }, 503);
  });
  const input = { clientId: "reverse", intentId: "intent-a", files: { "h/budget/a/index.html": html } };
  await assert.rejects(publisher.deploy(input), e => e.code === "outcome_unknown" && !JSON.stringify(e).includes("fake_vercel_secret") && !e.message.includes("fake_vercel_secret"));
  await assert.rejects(publisher.deploy(input), { code: "outcome_unknown" });
  assert.equal(posts, 1);
  assert.equal((await mod.reconcilePublication(publisher, { intent_id: "intent-a", execution_id: "e" })).finding, "unknown");
});

test("[AC-14] public verification rejects redirects, missing tracking and non-200 responses", async t => {
  let status = 302;
  const { publisher } = await fixture(t, () => new Response("untracked", { status }));
  for (status of [302, 404, 200]) await assert.rejects(publisher.verify(["https://example.test/h/budget/a/"]));
  await assert.rejects(publisher.verify(["https://untrusted.test/h/budget/a/"]));
});

test("[AC-16] credential loader failures and secret artifact names never leak or upload", async t => {
  let uploads = 0;
  const { publisher } = await fixture(t, url => {
    if (url.pathname.startsWith("/v9/projects/")) return response({ id: "prj_test", accountId: "team_test", name: "fixture", targets: {} });
    uploads++;
    return response({});
  });
  await assert.rejects(publisher.deploy({ clientId: "reverse", intentId: "secret-artifact", files: { "fake_vercel_secret.css": "bad", "h/budget/a/index.html": html } }));
  assert.equal(uploads, 0);
  const failing = new mod.VercelPublisher({ stateDirectory: publisher.state.directory, bindings, token: async () => { throw Error("credential-canary"); } });
  await assert.rejects(failing.findByIntent("missing"), e => !e.message.includes("credential-canary"));
});

test("[AC-15] ambiguous matches and incomplete pagination never mean not_executed", async t => {
  let mode = "duplicate";
  const { publisher } = await fixture(t, url => {
    if (url.pathname === "/v6/deployments") return response(mode === "duplicate"
      ? { deployments: [{ uid: "dpl_a", meta: { gxg_intent_id: "same" } }, { uid: "dpl_b", meta: { gxg_intent_id: "same" } }], pagination: { next: null } }
      : { deployments: [], pagination: { next: 100 } });
    return response({ id: url.pathname.split("/").at(-1), projectId: "prj_test", readyState: "READY", target: "production", readySubstate: "PROMOTED", meta: { gxg_intent_id: "same" } });
  });
  assert.equal((await mod.reconcilePublication(publisher, { intent_id: "same", execution_id: "e" })).finding, "unknown");
  mode = "pagination-loop";
  assert.equal((await mod.reconcilePublication(publisher, { intent_id: "same", execution_id: "e" })).finding, "unknown");
});

test("a page published before a tracker update still verifies; a foreign script does not", async () => {
  const { tracked } = await import("../../src/adapters/vercel/validation.mjs");
  const page = src => `<body data-posthog-key="phc_x" data-posthog-host="https://eu.i.posthog.com"><div class="analytics-consent"></div><script src="${src}"></script></body>`;
  assert.equal(tracked(page(`/_tracking/${"a".repeat(64)}.js`)), true);
  assert.equal(tracked(page("/_tracking/old.js")), false);
  assert.equal(tracked(page("https://evil.example/_tracking/" + "a".repeat(64) + ".js")), false);
});
