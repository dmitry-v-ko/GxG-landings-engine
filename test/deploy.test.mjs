import test from "node:test";
import assert from "node:assert/strict";
const mod = await import("../src/deploy.mjs").catch(() => ({}));
const ids = { projectId: "prj_test", orgId: "team_test" };
test("deploy polls until ready and does not confuse build failure with success", async () => {
  assert.equal(typeof mod.waitForDeployment, "function");
  let n = 0;
  const ready = await mod.waitForDeployment(
    "dpl_x",
    async () =>
      ++n === 1
        ? { readyState: "BUILDING" }
        : { readyState: "READY", url: "test.vercel.app" },
    async () => {},
  );
  assert.equal(ready.url, "https://test.vercel.app");
  assert.equal(n, 2);
  await assert.rejects(
    () =>
      mod.waitForDeployment(
        "dpl_x",
        async () => ({ readyState: "ERROR", errorMessage: "build failed" }),
        async () => {},
      ),
    /build failed/,
  );
});
test("default deploy explicitly requests staging and keeps secrets out of files", async (t) => {
  const { mkdtemp, writeFile, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = await mkdtemp(join(tmpdir(), "reverse-deploy-"));
  await writeFile(join(directory, "index.html"), "<h1>Test</h1>");
  let requestBody;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    let result;
    if (url.includes("/v9/projects/"))
      result = { id: "prj_test", accountId: "team_test", name: "test" };
    else if (url.includes("/v2/files")) result = {};
    else if (options?.method === "POST") {
      requestBody = JSON.parse(options.body);
      result = { id: "dpl_test" };
    } else result = { readyState: "READY", url: "test.vercel.app" };
    return new Response(JSON.stringify(result), { status: 200 });
  });
  const result = await mod.deploy(
    {
      id: "test-build",
      directory,
      manifest: { settings: {} },
    },
    { token: "fake-test-token", ids },
  );
  assert.equal(requestBody.target, "staging");
  assert.equal(result.state, "READY");
  assert.ok(
    !(
      await readFile(join(directory, "deployment-state.json"), "utf8")
    ).includes("fake-test-token"),
  );
});
for (const hasProduction of [true, false])
  test(`preview deploy ${hasProduction ? "sends no target" : "is refused without a production deployment"}`, async (t) => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const directory = await mkdtemp(join(tmpdir(), "reverse-deploy-"));
    await writeFile(join(directory, "index.html"), "<h1>Test</h1>");
    let requestBody;
    t.mock.method(globalThis, "fetch", async (url, options) => {
      let result = {};
      if (url.includes("/v9/projects/"))
        result = {
          id: "prj_test",
          accountId: "team_test",
          name: "test",
          targets: hasProduction ? { production: { id: "dpl_prod" } } : {},
        };
      else if (url.includes("/v13/") && options?.method === "POST") {
        requestBody = JSON.parse(options.body);
        result = { id: "dpl_test" };
      } else if (url.includes("/v13/"))
        result = { readyState: "READY", url: "test.vercel.app" };
      return new Response(JSON.stringify(result), { status: 200 });
    });
    const run = mod.deploy(
      {
        id: "test-build",
        directory,
        manifest: { settings: {} },
      },
      { token: "fake-test-token", ids, preview: true },
    );
    if (hasProduction) {
      await run;
      assert.equal("target" in requestBody, false);
    } else {
      await assert.rejects(run, /production/);
      assert.equal(requestBody, undefined);
    }
  });
test("deploy takes Vercel IDs from the environment and names the missing variable", () => {
  const env = { VERCEL_PROJECT_ID: ids.projectId, VERCEL_ORG_ID: ids.orgId };
  assert.deepEqual(mod.vercelIds(env), ids);
  for (const name of Object.keys(env)) {
    assert.throws(() => mod.vercelIds({ ...env, [name]: "" }), new RegExp("Не задан " + name));
    assert.throws(() => mod.vercelIds({ ...env, [name]: "bad" }), new RegExp("формат " + name));
  }
});
test("settings with Vercel IDs are rejected so they cannot be committed again", async () => {
  const { validateSettings } = await import("../src/engine.mjs");
  for (const key of ["projectId", "orgId"])
    assert.throws(() => validateSettings({ [key]: ids[key] }), /VERCEL_PROJECT_ID/);
});
