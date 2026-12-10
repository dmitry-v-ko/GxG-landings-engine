import { BuildError } from "./process.mjs";

export class LinuxSandbox {
  constructor({ uid, gid, unshare = "/usr/bin/unshare", setpriv = "/usr/bin/setpriv" } = {}) {
    if (!Number.isSafeInteger(uid) || uid <= 0 || uid === process.getuid?.() || !Number.isSafeInteger(gid) || gid <= 0) throw new BuildError();
    this.uid = uid;
    this.gid = gid;
    this.unshare = unshare;
    this.setpriv = setpriv;
  }

  wrap({ command, args }) {
    if (process.platform !== "linux") throw new BuildError();
    return { command: this.unshare, args: ["--net", "--", this.setpriv,
      `--reuid=${this.uid}`, `--regid=${this.gid}`, "--clear-groups", "--no-new-privs",
      "--bounding-set=-all", "--inh-caps=-all", "--ambient-caps=-all", "--", command, ...args] };
  }
}
