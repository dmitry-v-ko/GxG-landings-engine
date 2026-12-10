import net from "node:net";
import dgram from "node:dgram";
import dns from "node:dns";
import dnsPromises from "node:dns/promises";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

// A tripwire makes an attempted connection fatal even if catalogue code catches errors.
// The security boundary for native code and subprocesses remains the Linux network namespace.
export function installNetworkGuard({ denySubprocesses = false } = {}) {
  // macOS may add __CF_USER_TEXT_ENCODING after exec even when spawn receives env: {}.
  for (const name of Object.keys(process.env)) delete process.env[name];
  const deny = () => process.exit(78);
  net.Socket.prototype.connect = deny;
  net.Server.prototype.listen = deny;
  dgram.createSocket = deny;
  for (const target of [dns, dnsPromises]) for (const key of Object.keys(target)) if (/^(?:lookup|resolve|reverse)/.test(key) && typeof target[key] === "function") target[key] = deny;
  globalThis.fetch = deny;
  globalThis.WebSocket = deny;
  if (denySubprocesses) for (const key of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) childProcess[key] = deny;
  syncBuiltinESMExports();
}
