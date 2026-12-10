import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, readFile, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { spawnSync } from "node:child_process";

const mod = await import("../../src/build-runner/index.mjs").catch(() => ({}));
import { FakePublisher, executePublication, reconcilePublication } from "../../src/adapters/vercel/index.mjs";
// This test backend is not an OS security boundary. Production must use LinuxSandbox.
const portableSandbox = { wrap: ({ command, args }) => ({ command, args }) };
function setEnvironment(t, name, value) {
  const previous = process.env[name];
  process.env[name] = value;
  t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
}
async function fixture(t) {
  assert.equal(typeof mod.BuildRunner, "function");
  const directory = await mkdtemp(join(tmpdir(), "gxg-build-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, runner: new mod.BuildRunner({ sandbox: portableSandbox }) };
}

test("[AC-30] catalogue build executes in a child with an exactly empty environment", async t => {
  const { runner, directory } = await fixture(t);
  setEnvironment(t, "VERCEL_TOKEN", "test_vercel_secret");
  setEnvironment(t, "POSTHOG_READ_KEY", "test_posthog_secret");
  setEnvironment(t, "HUB_SERVICE_TOKEN", "test_service_secret");
  setEnvironment(t, "HUB_AGENT_TOKEN", "test_agent_secret");
  setEnvironment(t, "LEAD_WEBHOOK_TOKEN", "test_webhook_secret");
  const files = await runner.build({ cwd: directory, input: { message: "hello" }, build: async input => ({ "result.json": JSON.stringify({ env: process.env, pid: process.pid, message: input.message }) }) });
  const result = JSON.parse(files["result.json"].toString());
  assert.deepEqual(result.env, {});
  assert.notEqual(result.pid, process.pid);
  assert.equal(result.message, "hello");
});

test("[AC-33] TCP attempts fail the whole build even when catalogue code catches the error", async t => {
  const { runner, directory } = await fixture(t);
  let connections = 0;
  const server = createServer(socket => { connections++; socket.end(); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await assert.rejects(runner.build({ cwd: directory, input: { port: server.address().port }, build: async ({ port }) => {
    const net = await import("node:net");
    try { net.connect({ port, host: "127.0.0.1" }); } catch {}
    return { "index.html": "should never be published" };
  } }), e => e.code === "build_failed" && !e.retryable);
  assert.equal(connections, 0);
});

test("[AC-33] fetch, UDP and subprocess network bypass attempts fail closed", async t => {
  const { runner, directory } = await fixture(t);
  for (const build of [
    async () => { try { await fetch("https://example.invalid"); } catch {} return { "index.html": "bad" }; },
    async () => { (await import("node:dgram")).createSocket("udp4").send("test", 80, "127.0.0.1"); return { "index.html": "bad" }; },
    async () => { (await import("node:child_process")).spawnSync(process.execPath, ["-e", "process.exit(0)"]); return { "index.html": "bad" }; },
  ]) await assert.rejects(runner.build({ cwd: directory, build }), { code: "build_failed" });
});

test("[AC-30] failed build logs and output secrets never cross the build boundary", async t => {
  const { runner, directory } = await fixture(t);
  setEnvironment(t, "VERCEL_TOKEN", "test_sensitive_canary");
  for (const build of [
    async () => { console.log("test_sensitive_canary"); throw Error("test_sensitive_canary"); },
    async () => ({ "index.html": "test_sensitive_canary" }),
  ]) await assert.rejects(runner.build({ cwd: directory, build }), e => !e.message.includes("test_sensitive_canary") && !JSON.stringify(e).includes("test_sensitive_canary"));
});

test("[AC-30] child stdout and stderr never enter the engine log stream", async t => {
  const { directory } = await fixture(t);
  const entrypoint = new URL("../../src/build-runner/index.mjs", import.meta.url).href;
  const script = `import { BuildRunner } from ${JSON.stringify(entrypoint)};
    const runner = new BuildRunner({ sandbox: { wrap: value => value } });
    try { await runner.build({ cwd: ${JSON.stringify(directory)}, build: async () => {
      console.log("log-secret-canary"); console.error("log-secret-canary"); throw Error("log-secret-canary");
    } }); } catch (error) { console.log(error.message); }
  `;
  const output = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env: {}, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(output.status, 0);
  assert.match(output.stdout, /Isolated build failed/);
  assert.ok(!(output.stdout + output.stderr).includes("log-secret-canary"));
});

test("[AC-30] trusted catalogue module and command builds return byte files", async t => {
  const { runner, directory } = await fixture(t);
  const module = join(directory, "catalogue.mjs");
  await writeFile(module, 'export async function build(input) { return { "index.html": `<h1>${input.title}</h1>` }; }');
  const files = await runner.build({ cwd: directory, module, input: { title: "Hello" } });
  assert.equal(files["index.html"].toString(), "<h1>Hello</h1>");
  const outputDirectory = join(directory, "dist");
  const output = await runner.run({ cwd: directory, command: process.execPath, args: ["-e", 'const fs = require("node:fs"); fs.mkdirSync("dist"); fs.writeFileSync("dist/index.html", JSON.stringify(process.env));'], outputDirectory });
  assert.deepEqual(JSON.parse(output["index.html"].toString()), {});
});

test("[AC-30] binary profile assets survive the isolated Catalogue boundary", async t => {
  const { runner, directory } = await fixture(t);
  const files = await runner.build({ cwd: directory, input: { assets: { logo: Buffer.from([0, 128, 255]) } }, build: async ({ assets }) => {
    if (!(assets.logo instanceof Uint8Array)) throw Error("Asset bytes were not preserved");
    return { "logo.png": assets.logo };
  } });
  assert.deepEqual(files["logo.png"], Buffer.from([0, 128, 255]));
});

test("[AC-33] a timeout kills the build and symlink output is refused", async t => {
  const { directory } = await fixture(t);
  const runner = new mod.BuildRunner({ sandbox: portableSandbox, timeoutMs: 100 });
  await assert.rejects(runner.build({ cwd: directory, build: async () => { await new Promise(r => setTimeout(r, 5000)); return {}; } }), { code: "build_failed" });
  const outputDirectory = join(directory, "dist");
  await assert.rejects(new mod.BuildRunner({ sandbox: portableSandbox }).run({ cwd: directory, command: process.execPath, args: ["-e", 'const fs = require("node:fs"); fs.mkdirSync("dist"); fs.symlinkSync("../private", "dist/index.html");'], outputDirectory }), { code: "build_failed" });
});

test("[AC-30] a command cannot return artifacts left by an earlier build", async t => {
  const { runner, directory } = await fixture(t);
  const outputDirectory = join(directory, "dist");
  await mkdir(outputDirectory);
  await writeFile(join(outputDirectory, "index.html"), "stale");
  await assert.rejects(runner.run({ cwd: directory, command: process.execPath, args: ["-e", "process.exit(0)"], outputDirectory }), { code: "build_failed" });
});

test("[AC-33] a network attempt during Catalogue publication leaves the publisher untouched", async t => {
  const { runner, directory } = await fixture(t);
  const publisher = new FakePublisher({ stateDirectory: join(directory, "state"), bindings: { reverse: { projectId: "prj_test", orgId: "team_test", baseUrl: "https://example.test" } } });
  const catalogue = { build: input => runner.build({ cwd: directory, input, build: async () => {
    (await import("node:net")).connect({ host: "192.0.2.1", port: 80 });
    return { "h/budget/a/index.html": "bad" };
  } }) };
  const outcome = await executePublication(publisher, { clientId: "reverse", intentId: "intent-build", inputs: { page: "budget" }, catalogue });
  assert.deepEqual(outcome, { operation_id: "intent-build", status: "failed_before_effect", reconciliation_required: false });
  assert.equal(publisher.provider.deployments.length, 0);
  assert.equal((await publisher.liveSet({ clientId: "reverse" })).landings.length, 0);
  assert.deepEqual(await reconcilePublication(publisher, { intent_id: "intent-build", execution_id: "execution-build" }), {
    intent_id: "intent-build", execution_id: "execution-build", finding: "not_executed",
  });
});

test("[AC-30] [AC-33] Linux production sandbox requires a distinct unprivileged account and no network namespace fallback", async () => {
  assert.equal(typeof mod.LinuxSandbox, "function");
  assert.throws(() => new mod.LinuxSandbox({ uid: 0, gid: 0 }));
  assert.throws(() => new mod.LinuxSandbox({ uid: process.getuid(), gid: process.getgid() }));
  const sandbox = new mod.LinuxSandbox({ uid: 65534, gid: 65534 });
  if (process.platform !== "linux") {
    assert.throws(() => sandbox.wrap({ command: "/usr/bin/node", args: ["/srv/build.mjs"] }), { code: "build_failed" });
    return;
  }
  const launch = sandbox.wrap({ command: "/usr/bin/node", args: ["/srv/build.mjs"] });
  assert.equal(launch.command, "/usr/bin/unshare");
  assert.ok(launch.args.includes("--net"));
  assert.ok(launch.args.includes("--reuid=65534"));
  assert.ok(launch.args.includes("--clear-groups"));
  assert.ok(launch.args.includes("--no-new-privs"));
});

test("[AC-34] pinned dependency installation uses npm ci with lifecycle scripts disabled", async t => {
  assert.equal(typeof mod.installDependencies, "function");
  const directory = await mkdtemp(join(tmpdir(), "gxg-install-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { preinstall: 'node -e "require(\"fs\").writeFileSync(\"script-ran\", \"bad\")"' } }));
  const lock = JSON.stringify({ name: "fixture", version: "1.0.0", lockfileVersion: 3, requires: true, packages: { "": { name: "fixture", version: "1.0.0" } } });
  await writeFile(join(directory, "package-lock.json"), lock);
  const npmCli = await findNpmCli();
  const lockfileSha256 = createHash("sha256").update(lock).digest("hex");
  await mod.installDependencies({ directory, npmCli, lockfileSha256, offline: true });
  assert.equal(await readFile(join(directory, "package-lock.json"), "utf8"), lock);
  await assert.rejects(stat(join(directory, "script-ran")), { code: "ENOENT" });
  await assert.rejects(mod.installDependencies({ directory, npmCli, lockfileSha256: "0".repeat(64) }), { code: "build_failed" });
});

async function findNpmCli() {
  const candidates = [process.env.npm_execpath, ...process.env.PATH.split(":").map(p => join(p, "npm")), resolve(dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js")].filter(Boolean);
  for (const path of candidates) {
    try { const actual = await realpath(path); if ((await readFile(actual, "utf8")).startsWith("#!/usr/bin/env node")) return actual; } catch {}
  }
  throw Error("A local npm installation is required");
}
