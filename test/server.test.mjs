import {fixtureRoot} from "./support/fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const mod = await import("../src/server.mjs").catch(() => ({}));
test("[LEGACY-2] studio rejects cross-origin writes and stale CSV saves", async (t) => {
  assert.equal(typeof mod.startServer, "function");
  const root = await fixtureRoot();
  const server = await mod.startServer({ root, port: 0, quiet: true });
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  const session = await (await fetch(base + "/api/session")).json();
  const headers = {
    "Content-Type": "application/json",
    "X-Studio-Token": session.token,
    Origin: base,
  };
  const project = await (
    await fetch(base + "/api/project", { headers })
  ).json();
  let r = await fetch(base + "/api/save", {
    method: "POST",
    headers: { ...headers, Origin: "https://evil.test" },
    body: JSON.stringify({ rows: project.rows, revision: project.revision }),
  });
  assert.equal(r.status, 403);
  r = await fetch(base + "/api/save", {
    method: "POST",
    headers,
    body: JSON.stringify({ rows: project.rows, revision: "stale" }),
  });
  assert.equal(r.status, 409);
  const rows = structuredClone(project.rows);
  rows[0].title = "Обновлённый заголовок";
  r = await fetch(base + "/api/save", {
    method: "POST",
    headers,
    body: JSON.stringify({ rows, revision: project.revision }),
  });
  assert.equal(r.status, 200);
  assert.match(
    await readFile(join(root, "clients/reverse/landings/versions.csv"), "utf8"),
    /Обновлённый заголовок/,
  );
  r = await fetch(base + "/data/settings.json");
  assert.equal(r.status, 404);
  r = await fetch(base + "/api/project", { headers: { Host: "evil.test" } });
  assert.equal(r.status, 403);
});
