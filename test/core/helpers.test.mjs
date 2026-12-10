import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../../src/core/helpers.mjs";
import * as engine from "../../src/engine.mjs";

test("moved helpers preserve the engine API and HTML/asset/hash behavior", () => {
  for (const name of ["escapeHTML", "safeAsset", "hash", "EU_HOST"]) assert.equal(core[name], engine[name]);
  assert.equal(core.escapeHTML('<script>"x" & \'y\'</script>'), "&lt;script&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/script&gt;");
  assert.equal(core.hash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(core.safeAsset("/assets/image.png"), true);
  assert.equal(core.safeAsset("https://example.test/image.png"), true);
  for (const asset of ["/assets/../secret", "javascript:alert(1)", "https://user:pass@example.test/x"]) assert.equal(core.safeAsset(asset), false);
});
