// Executed explicitly by sandbox.yml: root is needed to create a network namespace
// and drop to a separate UID. Ordinary test jobs never acquire privileges.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, chown, chmod, copyFile, readFile, readlink, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { execFileSync } from 'node:child_process';
import { BuildRunner, LinuxSandbox } from "../../src/build-runner/index.mjs";
import { runProcess } from "../../src/build-runner/process.mjs";

test('[AC-30] separate Linux build UID reads and writes private inputs and the engine can read dist', {
  skip: process.platform !== 'linux' ? 'requires Linux account switching and network namespaces' : false,
}, async t => {
  assert.equal(process.getuid(), 0, 'Run this dedicated suite in the privileged sandbox CI job');
  const root = await mkdtemp(join(tmpdir(), 'gxg-linux-permissions-'));
  const engineState = await mkdtemp(join(tmpdir(), 'gxg-engine-private-'));
  t.after(() => Promise.all([root, engineState].map(path => rm(path, { recursive: true, force: true }))));
  await mkdir(join(root, 'src'), { mode: 0o700 });
  await writeFile(join(root, 'src/input.txt'), 'build input', { mode: 0o600 });
  await writeFile(join(engineState, 'secret'), 'synthetic-private-canary', { mode: 0o600 });
  // CI's checkout is private to the runner account; provision the real helper locally.
  for (const name of ['directory.mjs', 'process.mjs']) {
    await copyFile(new URL(`../../src/build-runner/${name}`, import.meta.url), join(root, name));
  }
  for (const path of [root, join(root, 'src'), join(root, 'src/input.txt'), join(root, 'directory.mjs'),
    join(root, 'process.mjs'), engineState, join(engineState, 'secret')]) {
    await chown(path, 65533, 65533);
  }
  const engine = code => execFileSync('/usr/bin/setpriv', ['--reuid=65533', '--regid=65533',
    '--groups=65534', '--no-new-privs', '--', process.execPath, '--input-type=module', '-e', code], { cwd: root, env: {} });
  // Preparation works as the unprivileged engine with only build-group membership.
  await engine(`import { prepareBuildDirectory } from './directory.mjs';
    await prepareBuildDirectory(process.cwd(), { gid: 65534 });`);
  assert.equal((await stat(root)).uid, 65533);
  assert.equal((await stat(root)).gid, 65534);
  assert.equal((await stat(root)).mode & 0o7777, 0o2770);

  const runner = new BuildRunner({ sandbox: new LinuxSandbox({ uid: 65534, gid: 65534 }) });
  // Exercise the kernel boundary without a preload from the inaccessible checkout.
  const files = await runner.run({ command: '/usr/bin/env', cwd: root, outputDirectory: join(root, 'dist'), args: [process.execPath, '-e', `
    const fs = require('node:fs');
    const assert = require('node:assert/strict');
    assert.equal(process.getuid(), 65534);
    assert.equal(process.getgid(), 65534);
    assert.throws(() => fs.readFileSync(${JSON.stringify(join(engineState, 'secret'))}), { code: 'EACCES' });
    process.umask(0o007);
    const input = fs.readFileSync('src/input.txt', 'utf8');
    fs.writeFileSync('src/generated.txt', input);
    fs.mkdirSync('.cache/astro', { recursive: true });
    fs.mkdirSync('dist');
    fs.writeFileSync('dist/index.html', '<h1>' + input + '</h1>');
  `] });
  assert.equal(files['index.html'].toString(), '<h1>build input</h1>');
  assert.equal((await stat(join(root, 'dist/index.html'))).uid, 65534);
  await engine(`import { readFile } from 'node:fs/promises';
    import assert from 'node:assert/strict';
    assert.equal(await readFile('dist/index.html', 'utf8'), '<h1>build input</h1>');`);
  await runProcess({ command: '/usr/bin/setpriv', args: ['--reuid=65532', '--regid=65532', '--clear-groups', '--',
    process.execPath, '-e', `const fs = require('node:fs'); const assert = require('node:assert/strict');
      for (const path of ['src/input.txt', 'dist/index.html']) {
        assert.throws(() => fs.readFileSync(path), { code: 'EACCES' });
        assert.throws(() => fs.writeFileSync(path, 'bad'), { code: 'EACCES' });
      }`], cwd: root });
});

test("[AC-30] [AC-33] real LinuxSandbox denies main-thread and Worker sockets under a separate UID; other platforms refuse to launch", async t => {
  const directory = await mkdtemp(join(tmpdir(), "gxg-linux-boundary-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sandbox = new LinuxSandbox({ uid: 65534, gid: 65534 });
  const runner = new BuildRunner({ sandbox, timeoutMs: 10000 });
  if (process.platform !== "linux") {
    // An injected usable executable must not turn an unsupported OS into a fallback.
    const unsupported = new LinuxSandbox({ uid: 65534, gid: 65534, unshare: process.execPath });
    assert.throws(() => unsupported.wrap({ command: process.execPath, args: ["-e", "process.exit(0)"] }), { code: "build_failed" });
    await assert.rejects(runner.run({ command: process.execPath, args: ["-e", "process.exit(0)"],
      cwd: directory, outputDirectory: join(directory, "dist") }), { code: "build_failed" });
    return;
  }
  assert.equal(process.getuid(), 0, "Run this dedicated suite in the privileged sandbox CI job");
  // The account can write only scratch files; the engine's private file remains 0600.
  await chmod(directory, 0o777);
  const secretPath = join(directory, "engine-private");
  await writeFile(secretPath, "synthetic-private-canary", { mode: 0o600 });
  const fixture = join(directory, "socket-build.mjs");
  await copyFile(new URL("./socket-build.mjs", import.meta.url), fixture);
  await chmod(fixture, 0o644);
  let connections = 0;
  const server = createServer(socket => { connections++; socket.end(); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const argsFor = name => [process.execPath, fixture, String(server.address().port),
    join(directory, `${name}.json`), join(directory, name), secretPath];
  // Positive control: the exact same build, separate UID and empty environment can
  // reach the listener without --net. Neither probe uses the JavaScript tripwire.
  await runProcess({ command: "/usr/bin/setpriv", args: ["--reuid=65534", "--regid=65534",
    "--clear-groups", "--no-new-privs", "--", ...argsFor("control")], cwd: directory, timeoutMs: 10000 });
  const control = JSON.parse(await readFile(join(directory, "control.json"), "utf8"));
  assert.deepEqual(control.main, { connected: true });
  assert.deepEqual(control.worker, { connected: true });
  assert.equal(connections, 2);
  assert.equal(control.namespace, await readlink("/proc/self/ns/net"));

  const previous = process.env.GXG_PARENT_CANARY;
  process.env.GXG_PARENT_CANARY = "must-not-reach-build";
  t.after(() => { if (previous === undefined) delete process.env.GXG_PARENT_CANARY; else process.env.GXG_PARENT_CANARY = previous; });
  // /usr/bin/env is a native command: the real kernel boundary is tested without
  // preloading or relying on the in-process guard (which Workers can bypass).
  await assert.rejects(runner.run({ command: "/usr/bin/env", args: argsFor("isolated"),
    cwd: directory, outputDirectory: join(directory, "isolated") }), {
    code: "build_failed", outcome: "failed_before_effect",
  });
  const isolated = JSON.parse(await readFile(join(directory, "isolated.json"), "utf8"));
  for (const result of [isolated.main, isolated.worker]) {
    assert.equal(result.connected, false);
    assert.ok(["ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH"].includes(result.code), JSON.stringify(result));
  }
  assert.equal(isolated.uid, 65534);
  assert.notEqual(isolated.pid, process.pid);
  assert.deepEqual(isolated.env, {});
  assert.equal(isolated.secretReadable, false);
  assert.notEqual(isolated.namespace, control.namespace);
  assert.equal(connections, 2, "Neither isolated socket reached the host listener");
  await assert.rejects(readFile(join(directory, "isolated", "index.html")), { code: "ENOENT" });
});
