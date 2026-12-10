import { connect } from "node:net";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { writeFile, mkdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";

async function probe(port) {
  return new Promise(resolve => {
    const socket = connect({ host: "127.0.0.1", port });
    const finish = result => { socket.destroy(); resolve(result); };
    socket.once("connect", () => finish({ connected: true }));
    socket.once("error", error => finish({ connected: false, code: error.code }));
    socket.setTimeout(3000, () => finish({ connected: false, code: "TIMEOUT" }));
  });
}

if (!isMainThread) {
  parentPort.postMessage(await probe(workerData.port));
} else {
  const [port, reportPath, outputDirectory, secretPath] = process.argv.slice(2);
  const workerResult = new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { port: Number(port) } });
    worker.once("message", resolve);
    worker.once("error", reject);
  });
  const [main, worker] = await Promise.all([probe(Number(port)), workerResult]);
  const secretReadable = await readFile(secretPath).then(() => true, () => false);
  await writeFile(reportPath, JSON.stringify({ main, worker, secretReadable, uid: process.getuid(),
    pid: process.pid, env: process.env, namespace: await readlink("/proc/self/ns/net") }));
  if (!main.connected || !worker.connected) process.exitCode = 1;
  else {
    await mkdir(outputDirectory);
    await writeFile(join(outputDirectory, "index.html"), "build completed");
  }
}
