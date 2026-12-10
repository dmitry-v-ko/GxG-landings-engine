import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { compareTrees } from "../scripts/compare-builds.mjs";

async function trees(t) {
  const root = await mkdtemp(join(tmpdir(), "byte-identity-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const id of ["before", "after"]) {
    await mkdir(join(root, id, "public"), { recursive: true });
    await writeFile(join(root, id, "manifest.json"), JSON.stringify({ id, createdAt: id, templateHash: "same", tableHash: "same", settings: {} }, null, 2));
    await writeFile(join(root, id, "public/index.html"), `<body data-build="${id}">same copy</body>`);
    await writeFile(join(root, id, "public/asset.bin"), Buffer.from([0, 255, 1]));
  }
  return [join(root, "before"), join(root, "after")];
}

test("[LEGACY-1] comparison normalises only build id and manifest createdAt", async (t) => {
  const paths = await trees(t);
  assert.equal(await compareTrees(...paths), 3);
});
for (const [name, file, content] of [
  ["binary byte", "public/asset.bin", Buffer.from([0, 254, 1])],
  ["HTML byte", "public/index.html", '<body data-build="after">same copz</body>'],
  ["template hash", "manifest.json", JSON.stringify({ id: "after", createdAt: "after", templateHash: "changed", tableHash: "same", settings: {} }, null, 2)],
  ["table hash", "manifest.json", JSON.stringify({ id: "after", createdAt: "after", templateHash: "same", tableHash: "changed", settings: {} }, null, 2)],
  ["file list", "public/extra.txt", "extra"],
]) {
  test(`[LEGACY-1] comparison CLI exits non-zero on changed ${name}`, async (t) => {
    const paths = await trees(t);
    await writeFile(join(paths[1], file), content);
    const result = spawnSync(process.execPath, ["scripts/compare-builds.mjs", "--compare", ...paths], { encoding: "utf8" });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /differs/);
  });
}

test("[LEGACY-1] normalisation preserves differences between invalid UTF-8 bytes", async (t) => {
  const paths = await trees(t);
  await writeFile(join(paths[0], "public/index.html"), Buffer.from([255]));
  await writeFile(join(paths[1], "public/index.html"), Buffer.from([254]));
  await assert.rejects(compareTrees(...paths), /differs/);
});
