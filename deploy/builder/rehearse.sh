#!/bin/sh
# Local Docker rehearsal of the builder container: one real catalogue build, then the boundary probes.
# Usage: deploy/builder/rehearse.sh (from the repository root, Docker running). Touches only rehearsal-named objects.
set -eu
image=landing-builder-rehearsal
p=landing-builder-rehearsal
docker rm -f "$p-builder" >/dev/null 2>&1 || true
docker volume rm -f "$p-jobs" "$p-results" >/dev/null 2>&1 || true
dir=$(mktemp -d)
trap 'rm -rf "$dir"; docker rm -f "$p-builder" >/dev/null 2>&1 || true; docker volume rm -f "$p-jobs" "$p-results" >/dev/null 2>&1 || true' EXIT
git archive HEAD | tar -x -C "$dir"
cat > "$dir/Dockerfile" <<'DOCKERFILE'
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && rm -rf /root/.npm
COPY . .
DOCKERFILE
docker build -q -t "$image" "$dir" >/dev/null
# The two shared directories, as the operator prepares them once: engine 10001, builder 10002, group 10003.
docker run --rm -v "$p-jobs:/j" -v "$p-results:/r" "$image" sh -c 'chown 10001:10003 /j /r && chmod 2750 /j && chmod 2770 /r'
builder() {
  docker run --network none --user 10002:10003 --read-only --cap-drop ALL --security-opt no-new-privileges:true \
    --tmpfs /work:rw,noexec,nosuid,size=512m,mode=0700,uid=10002,gid=10003 \
    --pids-limit 128 --memory 1g --cpus 1 \
    -v "$p-jobs:/var/lib/landing-build/jobs:ro" -v "$p-results:/var/lib/landing-build/results" "$@"
}
builder -d --name "$p-builder" "$image" node src/build-runner/builder.mjs /var/lib/landing-build/jobs /var/lib/landing-build/results /work 120000 >/dev/null
echo "== engine side (uid 10001, group 10003, no catalogue code run) =="
docker run --rm --network none --user 10001:10001 --group-add 10003 --read-only --tmpfs /tmp --cap-drop ALL \
  --security-opt no-new-privileges:true -v "$p-jobs:/var/lib/landing-build/jobs" -v "$p-results:/var/lib/landing-build/results" \
  "$image" node deploy/builder/engine-job.mjs
echo "builder exit code after its one job: $(docker wait "$p-builder")"
echo "== probes inside the builder's confinement =="
builder --rm --entrypoint node "$image" -e '
const net = require("node:net"), fs = require("node:fs");
const probe = (name, f) => { try { f(); console.log(name, "ALLOWED"); } catch (e) { console.log(name, "denied:", e.code); } };
probe("write /app", () => fs.writeFileSync("/app/x", "x"));
probe("write /jobs", () => fs.writeFileSync("/var/lib/landing-build/jobs/x", "x"));
probe("write /tmp", () => fs.writeFileSync("/tmp/x", "x"));
probe("write /work", () => fs.writeFileSync("/work/x", "x"));
console.log("uid", process.getuid(), "gid", process.getgid(), "interfaces", Object.keys(require("node:os").networkInterfaces()).join(","));
const s = net.connect(443, "1.1.1.1"); s.on("connect", () => { console.log("network ALLOWED"); process.exit(1); });
s.on("error", e => console.log("network denied:", e.code));
require("node:dns").lookup("example.com", e => console.log("dns denied:", e && e.code));' \
  | sed 's/^/  /'
