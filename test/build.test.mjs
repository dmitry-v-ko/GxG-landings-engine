import {fixtureRoot} from "./support/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const mod = await import("../src/build.mjs").catch(() => ({}));
test("build produces only selected static routes and deployable API, without studio", async () => {
  assert.equal(typeof mod.build, "function");
  const root = await fixtureRoot();
  const output = await mkdtemp(join(tmpdir(), "reverse-build-"));
  const result = await mod.build({
    root,
    codes: ["budget", "goals"],
    outputRoot: output,
  });
  assert.deepEqual(await readdir(join(result.directory, "public/v")), [
    "budget",
    "goals",
  ]);
  const html = await readFile(
    join(result.directory, "public/v/budget/index.html"),
    "utf8",
  );
  assert.match(html, /<h1>Знайте/);
  assert.ok(!html.includes("{{"));
  assert.match(html, /data-preview="false"/);
  assert.match(html, /data-demo="true"/);
  assert.ok(!html.includes('rel="canonical"'), "preview must omit empty canonical");
  assert.equal(
    JSON.parse(await readFile(join(result.directory, "manifest.json"))).versions
      .length,
    2,
  );
  assert.ok(!(await readdir(result.directory)).includes("studio"));
  assert.match(
    await readFile(join(result.directory, "api/subscribe.mjs"), "utf8"),
    /export default/,
  );
  const second = await mod.build({
    root,
    codes: ["admin"],
    outputRoot: output,
  });
  assert.notEqual(second.directory, result.directory);
  assert.deepEqual(await readdir(join(second.directory, "public/v")), [
    "admin",
  ]);
});

test("hubPagesOrigin serves the Hub marketer pages on the versions domain; without it there are no rewrites", async () => {
  const root = await fixtureRoot();
  const output = await mkdtemp(join(tmpdir(), "reverse-build-"));
  const plain = await mod.build({ root, codes: ["budget"], outputRoot: output });
  assert.equal(JSON.parse(await readFile(join(plain.directory, "vercel.json"), "utf8")).rewrites, undefined);
  const { writeFile } = await import("node:fs/promises");
  await writeFile(join(root, "data/settings.json"), JSON.stringify({ baseUrl: "", demoMode: true, hubPagesOrigin: "https://hub.example.app" }));
  const routed = await mod.build({ root, codes: ["budget"], outputRoot: await mkdtemp(join(tmpdir(), "reverse-build-")) });
  const config = JSON.parse(await readFile(join(routed.directory, "vercel.json"), "utf8"));
  assert.deepEqual(config.rewrites.map((r) => [r.source, r.destination]), [
    ["/h/:path*/", "https://hub.example.app/h/:path*/"],
    ["/:code([a-z0-9]{6})/", "https://hub.example.app/:code/"],
    ["/api/hub-subscribe/", "https://hub.example.app/api/hub-subscribe/"],
    ["/_astro/:path*", "https://hub.example.app/_astro/:path*"],
    ["/_assets/:path*", "https://hub.example.app/_assets/:path*"],
    ["/_tracking/:path*", "https://hub.example.app/_tracking/:path*"],
  ]);
  // The filesystem wins over a rewrite on Vercel: no studio root entry may look like a short page code.
  const { isPageCode, RESERVED_ROOT_SEGMENTS } = await import("../src/core/publish.mjs");
  for (const name of [...await readdir(join(routed.directory, "public")), ...config.rewrites.map((r) => r.source.split("/")[1])])
    if (!name.startsWith(":")) assert.ok(!isPageCode(name) && (RESERVED_ROOT_SEGMENTS.has(name) || !/^[a-z0-9]{6}$/.test(name)), name);
  await writeFile(join(root, "data/settings.json"), JSON.stringify({ baseUrl: "", demoMode: true, hubPagesOrigin: "http://hub.example.app/x" }));
  await assert.rejects(mod.build({ root, codes: ["budget"], outputRoot: output }), /hubPagesOrigin/);
});
