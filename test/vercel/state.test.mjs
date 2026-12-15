import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readdir, readFile, stat, utimes, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { PrivateState } from "../../src/adapters/vercel/state.mjs";

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), "gxg-lock-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // Recovery uses the production admission budget; only rejection tests need an abbreviated wait.
  return { directory, state: new PrivateState(directory, { buildTimeoutMs: 1000, staleMarginMs: 100, ...options }) };
}
async function abandoned(directory, { pid, age = 2000, empty = false }) {
  const path = join(directory, "reverse.lock");
  await mkdir(path, { mode: 0o700 });
  if (!empty) await writeFile(join(path, `${randomUUID()}.json`), JSON.stringify({ pid, createdAt: Date.now() - age }), { mode: 0o600 });
  const old = new Date(Date.now() - age);
  await utimes(path, old, old);
  return path;
}
function exitedPid() {
  const child = spawnSync(process.execPath, ["-e", "process.exit(0)"], { env: {} });
  assert.equal(child.status, 0);
  return child.pid;
}

test("[AC-14] client locks record private owner PID/time and release cleanly", async t => {
  const { state, directory } = await fixture(t);
  const before = Date.now();
  await state.lock("reverse", async () => {
    const path = join(directory, "reverse.lock");
    const names = await readdir(path);
    assert.equal(names.length, 1);
    const owner = JSON.parse(await readFile(join(path, names[0]), "utf8"));
    assert.equal(owner.pid, process.pid);
    assert.ok(owner.createdAt >= before && owner.createdAt <= Date.now());
    assert.equal((await stat(path)).mode & 0o777, 0o700);
    assert.equal((await stat(join(path, names[0]))).mode & 0o777, 0o600);
  });
  assert.deepEqual(await readdir(directory), []);
});

test("[AC-14] stale locks from exited owners are recovered without admitting concurrent publishers", async t => {
  const { state, directory } = await fixture(t);
  await abandoned(directory, { pid: exitedPid() });
  let active = 0;
  let maximum = 0;
  await Promise.all(Array.from({ length: 3 }, () => state.lock("reverse", async () => {
    maximum = Math.max(maximum, ++active);
    await new Promise(resolve => setTimeout(resolve, 10));
    active--;
  })));
  assert.equal(maximum, 1);
  assert.deepEqual(await readdir(directory), []);
});

test("[AC-14] a live owner is never stolen and a dead owner's lock waits for timeout plus margin", async t => {
  const { state, directory } = await fixture(t, { lockWaitMs: 100 });
  for (const owner of [{ pid: process.pid, age: 2000 }, { pid: exitedPid(), age: 0 }]) {
    const path = await abandoned(directory, owner);
    await assert.rejects(state.lock("reverse", () => assert.fail("Lock was stolen")), { code: "rate_limited" });
    await rm(path, { recursive: true });
  }
});

test("[AC-14] an aged empty lock left by a crash during cleanup is recoverable", async t => {
  const { state, directory } = await fixture(t);
  await abandoned(directory, { empty: true });
  assert.equal(await state.lock("reverse", () => "recovered"), "recovered");
  assert.deepEqual(await readdir(directory), []);
});
