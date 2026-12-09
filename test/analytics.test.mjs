import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureRoot } from "./support/fixture.mjs";
import { build } from "../src/build.mjs";
import { deploy } from "../src/deploy.mjs";
import { resolvePosthogKey } from "../src/analytics.mjs";
import { parseCSV, toCSV, render, validateSettings } from "../src/engine.mjs";

const env = { POSTHOG_PROJECT_KEY: "phc_test" };
const output = () => mkdtemp(join(tmpdir(), "reverse-analytics-"));
const edit = async (path, change) =>
  writeFile(path, change(await readFile(path, "utf8")));

test("settings default to the EU host and accept only official capture hosts", () => {
  assert.equal(render("{{posthog_host}}", {}, {}), "https://eu.i.posthog.com");
  validateSettings({ posthogHost: "https://us.i.posthog.com" });
  for (const posthogHost of ["https://eu.posthog.com", "https://evil.example"])
    assert.throws(() => validateSettings({ posthogHost }), /posthogHost/);
  assert.throws(() => validateSettings({ designVariant: "A b" }), /designVariant/);
});
test("a new CSV row is tracked with no other change", async () => {
  const root = await fixtureRoot();
  await edit(join(root, "clients/reverse/landings/versions.csv"), (csv) => {
    const rows = parseCSV(csv);
    return toCSV([...rows, { ...rows[0], code: "brand-new" }]);
  });
  const result = await build({
    root,
    outputRoot: await output(),
    target: "production",
    env,
  });
  assert.equal(result.manifest.analytics.status, "tracked");
  const html = await readFile(
    join(result.directory, "public/v/brand-new/index.html"),
    "utf8",
  );
  for (const part of [
    'data-version="brand-new"',
    'data-posthog-key="phc_test"',
    'data-posthog-host="https://eu.i.posthog.com"',
    'data-environment="production"',
    `data-build="${result.id}"`,
    'data-design="base"',
  ])
    assert.ok(html.includes(part), part);
  assert.ok(!JSON.stringify(result.manifest).includes("phc_test"));
});
test("every missing tracking element fails every build and names the version", async () => {
  for (const [from, to] of [
    ['<script src="/landing.js" defer></script>', ""],
    ['<script src="/landing.js" defer></script>', '<!-- <script src="/landing.js"></script> -->'],
    ['data-version="{{code}}"', ""],
    ['data-posthog-key="{{posthog_key}}"', ""],
    ['class="analytics-consent"', ""],
    ['data-analytics-choice="no"', ""],
    ["data-analytics-settings", ""],
    ["data-consent-ga", ""],
    [/data-cta="[^"]*"/g, ""],
    [/data-source="[^"]*"/g, ""],
  ]) {
    const root = await fixtureRoot(),
      outputRoot = await output();
    await edit(join(root, "clients/reverse/landings/styles/design-c-1/template.html"), (t) => {
      const changed = t.replace(from, to);
      assert.notEqual(changed, t);
      return changed;
    });
    for (const target of ["local", "staging", "production"])
      await assert.rejects(
        build({ root, outputRoot, target, env }),
        /Аналитика не подключена[\s\S]*budget/,
      );
    assert.deepEqual(await readdir(outputRoot), []);
  }
});
test("a missing key warns on staging and blocks production; a malformed key always fails", async () => {
  const root = await fixtureRoot(),
    outputRoot = await output();
  const staging = await build({ root, outputRoot, target: "staging", env: {} });
  assert.equal(staging.manifest.analytics.status, "no_key");
  assert.equal(staging.manifest.analytics.warnings.length, 1);
  await assert.rejects(
    build({ root, outputRoot, target: "production", env: {} }),
    /POSTHOG_PROJECT_KEY/,
  );
  await assert.rejects(
    build({ root, outputRoot, env: { POSTHOG_PROJECT_KEY: "phx_secret" } }),
    (e) => /posthogKey/.test(e.message) && !e.message.includes("phx_secret"),
  );
});
test("production refuses a build made for another environment before any request", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw Error("no request expected");
  });
  for (const target of ["local", "staging"])
    await assert.rejects(
      deploy(
        {
          id: "x",
          directory: "/nonexistent",
          manifest: {
            target,
            settings: { baseUrl: "https://x.example" },
          },
        },
        { production: true, token: "fake", ids: { projectId: "prj_x", orgId: "team_x" } },
      ),
      /production/,
    );
  assert.equal(fetchMock.mock.callCount(), 0);
});
test("deploy targets read the capture key from the matching Vercel environment", async () => {
  const settings = {};
  const calls = [];
  const request = async (url) => {
    calls.push(url);
    return Response.json(
      url.includes("/v10/")
        ? {
            envs: [
              { id: "branch", key: "POSTHOG_PROJECT_KEY", target: ["preview"], gitBranch: "x" },
              { id: "pre", key: "POSTHOG_PROJECT_KEY", target: ["preview"] },
              { id: "prod", key: "POSTHOG_PROJECT_KEY", target: "production" },
            ],
          }
        : { value: url.includes("/env/prod?") ? "phc_prod" : "phc_pre" },
    );
  };
  const vercel = { VERCEL_TOKEN: "fake", VERCEL_PROJECT_ID: "prj_x", VERCEL_ORG_ID: "team_x" };
  const resolve = (o) => resolvePosthogKey({ settings, env: vercel, request, ...o });
  assert.equal(await resolve({ target: "production" }), "phc_prod");
  assert.equal(await resolve({ target: "staging" }), "phc_pre");
  assert.ok(calls.every((url) => url.includes("/projects/prj_x/env") && url.endsWith("?teamId=team_x")));
  calls.length = 0;
  for (const name of ["VERCEL_PROJECT_ID", "VERCEL_ORG_ID"])
    await assert.rejects(
      resolve({ target: "staging", env: { ...vercel, [name]: "" } }),
      new RegExp("Не задан " + name),
    );
  assert.equal(await resolve({ target: "staging", env: {} }), "");
  assert.equal(await resolve({ target: "local" }), "");
  assert.equal(await resolve({ target: "staging", env: { ...vercel, ...env } }), "phc_test");
  assert.equal(calls.length, 0);
  await assert.rejects(
    resolve({ target: "staging", request: async () => new Response("", { status: 403 }) }),
    /HTTP 403/,
  );
});
