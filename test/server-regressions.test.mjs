import {fixtureRoot} from "./support/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startServer } from "../src/server.mjs";
import { build } from "../src/build.mjs";
async function fixture(t) {
  const root = await fixtureRoot();
  const server = await startServer({ root, port: 0, quiet: true });
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  const { token } = await (await fetch(base + "/api/session")).json();
  const headers = {
    "X-Studio-Token": token,
    "Content-Type": "application/json",
  };
  return { root, base, headers };
}
test("concurrent builds accept one operation only", async (t) => {
  const { base, headers } = await fixture(t);
  const p = await (await fetch(base + "/api/project", { headers })).json();
  const responses = await Promise.all(
    Array.from({ length: 5 }, () =>
      fetch(base + "/api/build", {
        method: "POST",
        headers,
        body: JSON.stringify({ codes: ["budget"], revision: p.revision }),
      }),
    ),
  );
  assert.equal(responses.filter((r) => r.status === 202).length, 1);
  for (let i = 0; i < 100; i++) {
    const { jobs } = await (
      await fetch(base + "/api/jobs", { headers })
    ).json();
    if (jobs.every((j) => j.status !== "running")) break;
    await new Promise((r) => setTimeout(r, 10));
  }
});
test("historical pages and CSS reference their own archived assets", async (t) => {
  const { root, base } = await fixture(t);
  const b = await build({ root, codes: ["budget"] });
  await writeFile(join(root, "public/landing.js"), "CHANGED");
  const html = await (
    await fetch(base + "/builds/" + b.id + "/v/budget/")
  ).text();
  assert.ok(html.includes("/builds/" + b.id + "/landing.js"));
  const css = await (
    await fetch(base + "/builds/" + b.id + "/landing.css")
  ).text();
  assert.ok(css.includes("/builds/" + b.id + "/assets/asset13.woff2"));
  assert.notEqual(
    await (await fetch(base + "/builds/" + b.id + "/landing.js")).text(),
    "CHANGED",
  );
});
test("opaque sandbox origin can read fonts but cannot write to API", async (t) => {
  const { base } = await fixture(t);
  const r = await fetch(base + "/assets/asset13.woff2", {
    headers: { Origin: "null" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), "*");
  assert.equal(
    (
      await fetch(base + "/api/save", {
        method: "POST",
        headers: { Origin: "null", "Content-Type": "application/json" },
        body: "{}",
      })
    ).status,
    403,
  );
});
