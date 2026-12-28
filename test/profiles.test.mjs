import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, cp, readFile, writeFile, rm, rename, symlink, truncate } from "node:fs/promises";
import { join, dirname, relative } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fixtureRoot } from "./support/fixture.mjs";
import { build } from "../src/build.mjs";
import { startServer } from "../src/server.mjs";
import { parseCSV, toCSV, validateRows, render } from "../src/engine.mjs";
import { assertTracking } from "../src/analytics.mjs";
import { hashPath, checkProfiles, loadProfile } from "../src/profiles.mjs";

const repo = process.cwd();
async function put(path, value = "sample") {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value);
}
async function setup(t, external) {
  const root = await mkdtemp(join(tmpdir(), "profiles-gate-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const folder of ["src", "data"]) await cp(join(repo, folder), join(root, folder), { recursive: true });
  const profiles = join(root, external ? "private-profiles" : "clients");
  for (const file of ["profile.json", "landings/versions.csv", "landings/styles/design-c-1/template.html", "landings/styles/design-c-1/landing.css", "landings/assets/favicon-32.png", "landings/assets/apple-touch-icon.png"])
    await put(join(profiles, "reverse", file), await readFile(join(repo, "clients/reverse", file)));
  return { root, profiles, env: { ...process.env, CLIENT_PROFILES_DIR: external ? profiles : "" } };
}
function check(fixture) {
  return spawnSync(process.execPath, [join(fixture.root, "src/cli.mjs"), "validate"], { env: fixture.env, encoding: "utf8" });
}
function passes(fixture) {
  const result = check(fixture);
  assert.equal(result.status, 0, result.stderr);
}
function fails(fixture, path, rule) {
  const result = check(fixture);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(result.stderr.includes(path), result.stderr);
  assert.match(result.stderr, rule);
}

for (const external of [false, true]) {
  const mode = external ? "[LEGACY-11] CLIENT_PROFILES_DIR" : "clients";
  for (const extension of ["pdf", "zip", "psd", "ai", "fig"]) {
    test(`[LEGACY-6] ${mode} rejects ${extension} case-insensitively`, async (t) => {
      const f = await setup(t, external), file = `reverse/x.${extension.toUpperCase()}`;
      await put(join(f.profiles, file));
      fails(f, file, /public-safe.*forbidden extension/i);
    });
  }
  for (const extension of ["png", "woff2", "txt"]) {
    test(`[LEGACY-7] ${mode} rejects oversized ${extension}`, async (t) => {
      const f = await setup(t, external), file = `reverse/brand/x.${extension}`;
      await put(join(f.profiles, "reverse/brand/OFL.txt"));
      await put(join(f.profiles, file));
      await truncate(join(f.profiles, file), 5 * 1024 * 1024 + 1);
      fails(f, file, /public-safe.*5 MB/i);
    });
  }
  for (const [file, size, rule] of [
    ["reverse/landings/assets/v.MP4", 25 * 1024 * 1024 + 1, /25 MB/],
    ["reverse/brand/v.webm", 1024, /outside.*landings\/assets/],
  ]) {
    test(`[LEGACY-8] ${mode} rejects video ${file}`, async (t) => {
      const f = await setup(t, external);
      await put(join(f.profiles, file));
      await truncate(join(f.profiles, file), size);
      fails(f, file, rule);
    });
  }
  for (const extension of ["woff", "woff2", "ttf", "otf"]) {
    test(`[LEGACY-9] ${mode} requires a licence beside ${extension}`, async (t) => {
      const f = await setup(t, external);
      await put(join(f.profiles, `reverse/brand/fonts/x.${extension.toUpperCase()}`));
      fails(f, "reverse/brand/fonts", /licen[cs]e/i);
      await put(join(f.profiles, `reverse/brand/fonts/${extension.startsWith("w") ? "OFL.txt" : "LICENSE.txt"}`));
      passes(f);
    });
  }
  for (const segment of ["_source", "trial", "removed"]) {
    test(`[LEGACY-10] ${mode} rejects nested ${segment}`, async (t) => {
      const f = await setup(t, external), file = `reverse/brand/${segment.toUpperCase()}/a.png`;
      await put(join(f.profiles, file));
      fails(f, `reverse/brand/${segment.toUpperCase()}`, /public-safe.*forbidden path/i);
    });
  }
  test(`[LEGACY-7] [LEGACY-8] ${mode} accepts exact size limits and 19 MB video`, async (t) => {
    const f = await setup(t, external);
    for (const [file, size] of [["x.txt", 5 * 1024 * 1024], ["landings/assets/v.mp4", 19 * 1024 * 1024], ["landings/assets/w.webm", 25 * 1024 * 1024]]) {
      await put(join(f.profiles, "reverse", file));
      await truncate(join(f.profiles, "reverse", file), size);
    }
    passes(f);
  });
  for (const [name, mutate, entry] of [
    ["folder byte changed", (p) => put(join(p, "locked/a"), "b"), "locked"],
    ["folder file added", (p) => put(join(p, "locked/b")), "locked"],
    ["folder file removed", (p) => rm(join(p, "locked/a")), "locked"],
    ["folder file renamed", (p) => rename(join(p, "locked/a"), join(p, "locked/b")), "locked"],
    ["file byte changed", (p) => put(join(p, "brand/logo.svg"), "b"), "brand/logo.svg"],
    ["folder missing", (p) => rm(join(p, "locked"), { recursive: true }), "locked"],
    ["file missing", (p) => rm(join(p, "brand/logo.svg")), "brand/logo.svg"],
  ]) {
    test(`[LEGACY-12] ${mode} rejects lock ${name}`, async (t) => {
      const f = await setup(t, external), p = join(f.profiles, "reverse");
      await put(join(p, "locked/a"), "a");
      await put(join(p, "brand/logo.svg"), "a");
      await put(join(p, "lock.json"), JSON.stringify({ locked: await hashPath(join(p, "locked")), "brand/logo.svg": await hashPath(join(p, "brand/logo.svg")) }));
      passes(f);
      await mutate(p);
      fails(f, entry, /lock/i);
    });
  }
  for (const [name, contents] of [
    ["invalid JSON", "{"], ["null", "null"], ["array", "[]"],
    ["bad hash", '{"locked":"bad"}'], ["parent path", '{"../outside":"' + "0".repeat(64) + '"}'],
    ["absolute path", '{"/outside":"' + "0".repeat(64) + '"}'],
  ]) {
    test(`[LEGACY-12] ${mode} rejects malformed lock: ${name}`, async (t) => {
      const f = await setup(t, external);
      await put(join(f.profiles, "reverse/lock.json"), contents);
      fails(f, "lock.json", /lock/i);
    });
  }
  for (const kind of ["file", "directory", "dangling"]) {
    test(`[LEGACY-11] ${mode} rejects ${kind} symlinks rather than bypassing gates`, async (t) => {
      const f = await setup(t, external);
      const target = join(f.root, "outside");
      if (kind === "file") await put(target);
      if (kind === "directory") await mkdir(target);
      await symlink(target, join(f.profiles, "reverse/link"));
      fails(f, "reverse/link", /symbolic link/i);
    });
  }
  test(`[LEGACY-11] ${mode} rejects special files without blocking`, async (t) => {
    const f = await setup(t, external), file = "reverse/pipe";
    const result = spawnSync("mkfifo", [join(f.profiles, file)], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    fails(f, file, /unsupported file type/);
  });
  test(`[LEGACY-9] ${mode} a directory named LICENSE is not a licence file`, async (t) => {
    const f = await setup(t, external);
    await put(join(f.profiles, "reverse/brand/x.woff2"));
    await mkdir(join(f.profiles, "reverse/brand/LICENSE.txt"));
    fails(f, "reverse/brand", /licen[cs]e/i);
  });
  for (const path of ["root.PDF", "_template/secret.PDF", "another-client/x.PDF"]) {
    test(`[LEGACY-6] ${mode} checks all profiles and root files: ${path}`, async (t) => {
      const f = await setup(t, external);
      await put(join(f.profiles, path));
      fails(f, path, /forbidden extension/);
    });
  }
  test(`[LEGACY-12] ${mode} unreadable lock type does not mean absent lock`, async (t) => {
    const f = await setup(t, external);
    await mkdir(join(f.profiles, "reverse/lock.json"));
    fails(f, "lock.json", /EISDIR/);
  });
}

test("[LEGACY-5] fictional template is complete, renderable and passes all profile checks", async () => {
  await checkProfiles(repo, {});
  const p = await loadProfile(repo, {}, "_template");
  for (const file of ["profile.json", "sources.md", "brand/brand.json", "brand/logo/mark-1.svg", "landings/versions.csv", "landings/styles/plain-1/landing.css", "landings/styles/plain-1/template.html"]) {
    const text = await readFile(join(p.directory, file), "utf8");
    assert.doesNotMatch(text, /reverse|re:verse|asset\d+/i);
  }
  const rows = parseCSV(await readFile(p.versions, "utf8"));
  validateRows(rows);
  const html = render(await readFile(p.template, "utf8"), rows[0], {});
  assert.ok(!html.includes("{{"));
  assertTracking([{ row: rows[0], html }], { settings: {}, target: "local" });
});

test("[LEGACY-4] an unavailable external root never falls back to clients", async (t) => {
  const f = await setup(t, true);
  await rm(f.profiles, { recursive: true });
  fails(f, "private-profiles", /ENOENT/);
  await assert.rejects(build({ root: f.root, env: f.env }), /ENOENT/);
});

test("[LEGACY-4] loader rejects unsafe ids and invalid default style metadata", async (t) => {
  const f = await setup(t, false);
  await assert.rejects(loadProfile(f.root, f.env, "../reverse"), /Invalid profile id/);
  for (const metadata of [{ id: "different", defaultLandingStyle: "design-c-1" }, { id: "reverse", defaultLandingStyle: "../../outside" }]) {
    await put(join(f.profiles, "reverse/profile.json"), JSON.stringify(metadata));
    fails(f, "profile.json", /Invalid/);
  }
});

for (const relativePath of [false, true]) {
  test(`[LEGACY-4] build and check use only ${relativePath ? "relative" : "absolute"} external profiles`, async (t) => {
    const root = await fixtureRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    await rename(join(root, "clients"), join(root, "private-profiles"));
    const profiles = join(root, "private-profiles");
    const csv = join(profiles, "reverse/landings/versions.csv");
    const rows = parseCSV(await readFile(csv, "utf8"));
    rows[0].title = "External profile title";
    await writeFile(csv, toCSV(rows));
    const env = { ...process.env, CLIENT_PROFILES_DIR: relativePath ? relative(root, profiles) : profiles };
    passes({ root, env });
    const result = spawnSync(process.execPath, [join(root, "src/cli.mjs"), "build", "--versions", "budget"], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(await readFile(join(JSON.parse(result.stdout).directory, "public/v/budget/index.html"), "utf8"), /External profile title/);
    await assert.rejects(readFile(join(root, "data/versions.csv")), { code: "ENOENT" });
  });
}

for (const external of [false, true]) {
  test(`[LEGACY-17] [LEGACY-2] Studio saves CSV and template and serves moved resources (${external ? "external" : "default"})`, async (t) => {
    const root = await fixtureRoot();
    t.after(() => rm(root, { recursive: true, force: true }));
    const profiles = join(root, external ? "private-profiles" : "clients");
    if (external) await rename(join(root, "clients"), profiles);
    const env = { CLIENT_PROFILES_DIR: external ? profiles : "" };
    const server = await startServer({ root, port: 0, quiet: true, env });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const base = "http://127.0.0.1:" + server.address().port;
    const { token } = await (await fetch(base + "/api/session")).json();
    const headers = { "X-Studio-Token": token, "Content-Type": "application/json" };
    const p = await (await fetch(base + "/api/project", { headers })).json();
    p.rows[0].title = "Saved external title";
    const save = await fetch(base + "/api/save", { method: "POST", headers, body: JSON.stringify({ rows: p.rows, revision: p.revision }) });
    assert.equal(save.status, 200, await save.text());
    assert.match(await readFile(join(profiles, "reverse/landings/versions.csv"), "utf8"), /Saved external title/);
    const template = p.template + "\n<!-- local edit -->";
    const savedTemplate = await fetch(base + "/api/template", { method: "POST", headers, body: JSON.stringify({ template, revision: p.templateRevision }) });
    assert.equal(savedTemplate.status, 200, await savedTemplate.text());
    assert.equal(await readFile(join(profiles, "reverse/landings/styles/design-c-1/template.html"), "utf8"), template);
    for (const [url, path] of [["/landing.css", "landings/styles/design-c-1/landing.css"], ["/assets/asset13.woff2", "landings/assets/asset13.woff2"]]) {
      const response = await fetch(base + url);
      assert.equal(response.status, 200);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(join(profiles, "reverse", path)));
    }
    await assert.rejects(readFile(join(root, "data/versions.csv")), { code: "ENOENT" });
  });
}
