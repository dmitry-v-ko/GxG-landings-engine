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
