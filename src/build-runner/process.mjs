import { spawn } from "node:child_process";

export class BuildError extends Error {
  constructor() {
    super("Isolated build failed; no files are publishable");
    this.code = "build_failed";
    this.retryable = false;
    this.outcome = "failed_before_effect";
  }
}

export function runProcess({ command, args, cwd, input = "", timeoutMs = 120000, resultPipe = false }) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(command, args, { cwd, env: {}, shell: false, detached: true, stdio: ["pipe", "ignore", "ignore", resultPipe ? "pipe" : "ignore"] }); }
    catch { reject(new BuildError()); return; }
    let failed = false;
    const chunks = [];
    let size = 0;
    const kill = () => { failed = true; try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } };
    const timer = setTimeout(kill, timeoutMs);
    child.on("error", () => { failed = true; });
    child.stdin.on("error", () => { failed = true; });
    child.stdio[3]?.on("data", chunk => {
      size += chunk.length;
      if (size > 64 * 1024 * 1024) kill(); else chunks.push(chunk);
    });
    child.on("close", code => {
      clearTimeout(timer);
      if (failed || code !== 0) reject(new BuildError());
      else resolve(Buffer.concat(chunks));
    });
    child.stdin.end(input);
  });
}
