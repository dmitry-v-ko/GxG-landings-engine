import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { configureToken } = await import("../src/setup-vercel.mjs").catch(() => ({}));
const ids = { projectId: "prj_test", orgId: "team_test" };
const valid = async () => new Response(JSON.stringify({ id: "prj_test", accountId: "team_test" }));
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "reverse-token-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, ".env");
}
test("token setup verifies project access and writes owner-only env", async t => {
  assert.equal(typeof configureToken, "function");
  const path = await fixture(t);
  await configureToken({ token: "test_token", ids, path, request: valid });
  assert.equal(await readFile(path, "utf8"), `VERCEL_TOKEN=test_token\nVERCEL_PROJECT_ID=${ids.projectId}\nVERCEL_ORG_ID=${ids.orgId}\n`);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});
test("invalid credentials and wrong teams never create an env file", async t => {
  assert.equal(typeof configureToken, "function");
  const path = await fixture(t);
  for (const response of [new Response("secret must not be echoed", {status: 403}), new Response(JSON.stringify({id: "prj_test", accountId: "wrong"}))]) {
    await assert.rejects(() => configureToken({ token: "test_token", ids, path, request: async () => response }), error => !error.message.includes("test_token") && !error.message.includes("secret must not be echoed"));
    await assert.rejects(() => stat(path), { code: "ENOENT" });
  }
});
test("setup refuses to overwrite an existing env and rejects newline injection", async t => {
  assert.equal(typeof configureToken, "function");
  const path = await fixture(t);
  await writeFile(path, "PORT=5000\n");
  await assert.rejects(() => configureToken({token: "test_token", ids, path, request: valid}), /существует/);
  assert.equal(await readFile(path, "utf8"), "PORT=5000\n");
  await assert.rejects(() => configureToken({token: "bad\nKEY=value", ids, path, request: valid}), /формат/);
});
