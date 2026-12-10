import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { deserialize } from "node:v8";
import { installNetworkGuard } from "./network-guard.mjs";

installNetworkGuard({ denySubprocesses: true });
try {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const { source, module, exportName, input } = deserialize(Buffer.concat(chunks));
  // Only trusted, engine-configured catalogue code reaches this process; never agent source.
  const build = module ? (await import(pathToFileURL(module)))[exportName] : (0, eval)(`(${source})`);
  const files = await build(input);
  if (!files || typeof files !== "object" || Array.isArray(files)) throw Error();
  const encoded = Object.fromEntries(Object.entries(files).map(([path, bytes]) => {
    if (typeof bytes !== "string" && !(bytes instanceof Uint8Array)) throw Error();
    return [path, Buffer.from(bytes).toString("base64")];
  }));
  writeFileSync(3, JSON.stringify(encoded));
} catch { process.exitCode = 1; }
