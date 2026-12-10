import { readFile, readdir, lstat } from "node:fs/promises";
import { resolve, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { serialize } from "node:v8";
import { BuildError, runProcess } from "./process.mjs";

export { LinuxSandbox } from "./linux.mjs";
export { BuildError } from "./process.mjs";
const worker = fileURLToPath(new URL("./worker.mjs", import.meta.url));
const preload = fileURLToPath(new URL("./preload.mjs", import.meta.url));
const secretNames = ["VERCEL_TOKEN", "POSTHOG_READ_KEY", "LEAD_WEBHOOK_TOKEN", "HUB_SERVICE_TOKEN", "HUB_AGENT_TOKEN"];

function checkFiles(files, extraSecrets) {
  const secrets = [...extraSecrets, ...secretNames.map(name => process.env[name])].filter(value => typeof value === "string" && value.length);
  if (!Object.keys(files).length) throw new BuildError();
  for (const [path, bytes] of Object.entries(files)) {
    if (path.startsWith("/") || path.split(/[\\/]/).some(p => !p || p.startsWith(".")) || secrets.some(secret => path.includes(secret) || bytes.includes(Buffer.from(secret)))) throw new BuildError();
  }
  return files;
}

export class BuildRunner {
  constructor({ sandbox, timeoutMs = 120000, secretValues = [] } = {}) {
    // No unisolated default: T11 must explicitly provide the production sandbox.
    if (!sandbox || typeof sandbox.wrap !== "function") throw new BuildError();
    this.sandbox = sandbox;
    this.timeoutMs = timeoutMs;
    this.secretValues = secretValues;
  }

  async build({ build, module, exportName = "build", input = null, cwd }) {
    try {
      if ((!module && typeof build !== "function") || !isAbsolute(cwd)) throw new BuildError();
      const body = serialize({ ...(module ? { module: resolve(cwd, module), exportName } : { source: build.toString() }), input });
      const launch = this.sandbox.wrap({ command: process.execPath, args: [worker] });
      const output = await runProcess({ ...launch, cwd, input: body, timeoutMs: this.timeoutMs, resultPipe: true });
      const encoded = JSON.parse(output.toString("utf8"));
      return checkFiles(Object.fromEntries(Object.entries(encoded).map(([path, bytes]) => [path, Buffer.from(bytes, "base64")])), this.secretValues);
    } catch { throw new BuildError(); }
  }

  async run({ command, args = [], cwd, outputDirectory }) {
    try {
      if (!isAbsolute(command) || !isAbsolute(cwd) || !isAbsolute(outputDirectory)) throw new BuildError();
      try { await lstat(outputDirectory); throw new BuildError(); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      // Node commands get the same fatal network tripwire. Native tools are confined by LinuxSandbox.
      const guarded = command === process.execPath ? ["--import", preload, ...args] : args;
      await runProcess({ ...this.sandbox.wrap({ command, args: guarded }), cwd, timeoutMs: this.timeoutMs });
      const files = {};
      const walk = async (directory, prefix = "") => {
        if (!(await lstat(directory)).isDirectory()) throw new BuildError();
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          const path = join(directory, entry.name);
          const relative = prefix + entry.name;
          if (entry.isDirectory()) await walk(path, `${relative}/`);
          else if (entry.isFile()) files[relative] = await readFile(path);
          else throw new BuildError();
        }
      };
      await walk(outputDirectory);
      return checkFiles(files, this.secretValues);
    } catch { throw new BuildError(); }
  }
}

// Run once when provisioning the pinned catalogue release, never during a publication.
export async function installDependencies({ directory, npmCli, lockfileSha256, offline = false }) {
  try {
    if (!isAbsolute(directory) || !isAbsolute(npmCli) || !/^[a-f0-9]{64}$/.test(lockfileSha256 ?? "")) throw new BuildError();
    const lockPath = join(directory, "package-lock.json");
    const digest = async () => createHash("sha256").update(await readFile(lockPath)).digest("hex");
    if (await digest() !== lockfileSha256) throw new BuildError();
    await runProcess({ command: process.execPath, args: [npmCli, "ci", "--ignore-scripts", ...(offline ? ["--offline"] : []), "--no-audit", "--no-fund", "--cache", join(directory, ".npm-cache")], cwd: directory });
    if (await digest() !== lockfileSha256) throw new BuildError();
  } catch { throw new BuildError(); }
}
