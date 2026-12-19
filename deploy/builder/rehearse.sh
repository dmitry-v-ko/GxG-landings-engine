#!/bin/sh
# Local Docker rehearsal of the builder container: one real catalogue build, then the boundary probes.
# Usage: deploy/builder/rehearse.sh (from the repository root, Docker running). Touches only rehearsal-named objects.
set -eu
image=landing-builder-rehearsal
p=landing-builder-rehearsal
docker rm -f "$p-builder" "$p-engine" >/dev/null 2>&1 || true
docker volume rm -f "$p-jobs" "$p-results" >/dev/null 2>&1 || true
dir=$(mktemp -d)
trap 'rm -rf "$dir"; docker rm -f "$p-builder" "$p-engine" >/dev/null 2>&1 || true; docker volume rm -f "$p-jobs" "$p-results" >/dev/null 2>&1 || true' EXIT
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
# The two shared directories as tmpfs volumes with byte and inode quotas: engine 10001, builder 10002, group 10003.
# jobs: the builder reads; results: the builder may only enter the per-job directory the engine creates.
docker volume create --driver local --opt type=tmpfs --opt device=tmpfs --opt o=size=128m,nr_inodes=8192,uid=10001,gid=10003,mode=2750 "$p-jobs" >/dev/null
docker volume create --driver local --opt type=tmpfs --opt device=tmpfs --opt o=size=128m,nr_inodes=8192,uid=10001,gid=10003,mode=2710 "$p-results" >/dev/null
builder() {
  docker run --network none --user 10002:10003 --read-only --cap-drop ALL --security-opt no-new-privileges:true \
    --tmpfs /work:rw,noexec,nosuid,size=512m,mode=0700,uid=10002,gid=10003 \
    --pids-limit 128 --memory 1g --cpus 1 \
    -v "$p-jobs:/var/lib/landing-build/jobs:ro" -v "$p-results:/var/lib/landing-build/results" "$@"
}
builder -d --name "$p-builder" "$image" node src/build-runner/builder.mjs /var/lib/landing-build/jobs /var/lib/landing-build/results /work 120000 >/dev/null
engine() {
  docker run --network none --user 10001:10001 --group-add 10003 --read-only --tmpfs /tmp --cap-drop ALL \
    --security-opt no-new-privileges:true -v "$p-jobs:/var/lib/landing-build/jobs" -v "$p-results:/var/lib/landing-build/results" "$@"
}
# A builder that claims the job and answers with a valid result, but keeps its process alive.
hostile() {
  builder -d --name "$p-builder" "$image" node -e '
const fs = require("node:fs"), { join } = require("node:path");
const jobs = "/var/lib/landing-build/jobs", results = "/var/lib/landing-build/results";
const take = () => {
  const [id] = fs.readdirSync(jobs).filter(name => /^[0-9a-f-]{36}$/.test(name));
  if (!id) return setTimeout(take, 100);
  fs.writeFileSync(join(results, id, "taken"), "", { flag: "wx" });
  const alive = fs.openSync(join(jobs, id, "alive"), fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
  fs.writeSync(alive, "S");
  const files = { "index.html": Buffer.from("<h1>forged</h1>").toString("base64") };
  fs.writeFileSync(join(results, id, "result.json"), JSON.stringify({ id, ok: true, files }));
  console.log("claimed");
  setInterval(() => {}, 1000);
};
take();'
}
real_builder() {
  builder -d --name "$p-builder" "$image" node src/build-runner/builder.mjs /var/lib/landing-build/jobs /var/lib/landing-build/results /work 120000 >/dev/null
}
echo "== engine side (uid 10001, group 10003, no catalogue code run) =="
engine --rm "$image" node deploy/builder/engine-job.mjs
echo "builder exit code after its one job: $(docker wait "$p-builder")"
docker rm "$p-builder" >/dev/null
echo "== lingering builder: answers with a valid result, keeps its process alive =="
engine -d --name "$p-engine" "$image" node deploy/builder/engine-job.mjs lingering >/dev/null
hostile >/dev/null
until docker logs "$p-engine" 2>&1 | grep -q blocked; do sleep 1; done
docker kill "$p-builder" >/dev/null && docker rm "$p-builder" >/dev/null
real_builder
docker wait "$p-engine" >/dev/null
docker logs "$p-engine" 2>&1 | grep -v blocked | sed 's/^/  /'
docker rm "$p-engine" "$p-builder" >/dev/null 2>&1; docker rm -f "$p-builder" >/dev/null 2>&1 || true
echo "== engine restart during a build: the engine is killed while its builder still runs =="
engine -d --name "$p-engine" "$image" node deploy/builder/engine-job.mjs >/dev/null
hostile >/dev/null
until docker logs "$p-builder" 2>&1 | grep -q claimed; do sleep 1; done
docker kill "$p-engine" >/dev/null && docker rm "$p-engine" >/dev/null
engine -d --name "$p-engine" "$image" node deploy/builder/engine-job.mjs after-restart >/dev/null
until docker logs "$p-engine" 2>&1 | grep -q blocked; do sleep 1; done
docker kill "$p-builder" >/dev/null && docker rm "$p-builder" >/dev/null
real_builder
docker wait "$p-engine" >/dev/null
docker logs "$p-engine" 2>&1 | grep -v blocked | sed 's/^/  /'
echo "== probes inside the builder's confinement =="
builder --rm --entrypoint node "$image" -e '
const net = require("node:net"), fs = require("node:fs");
const probe = (name, f) => { try { f(); console.log(name, "ALLOWED"); } catch (e) { console.log(name, "denied:", e.code); } };
probe("write /app", () => fs.writeFileSync("/app/x", "x"));
probe("write /jobs", () => fs.writeFileSync("/var/lib/landing-build/jobs/x", "x"));
probe("write results root", () => fs.writeFileSync("/var/lib/landing-build/results/x", "x"));
probe("list results root", () => fs.readdirSync("/var/lib/landing-build/results"));
probe("write /tmp", () => fs.writeFileSync("/tmp/x", "x"));
probe("write /work", () => fs.writeFileSync("/work/x", "x"));
console.log("uid", process.getuid(), "gid", process.getgid(), "interfaces", Object.keys(require("node:os").networkInterfaces()).join(","));
const s = net.connect(443, "1.1.1.1"); s.on("connect", () => { console.log("network ALLOWED"); process.exit(1); });
s.on("error", e => console.log("network denied:", e.code));
require("node:dns").lookup("example.com", e => console.log("dns denied:", e && e.code));' \
  | sed 's/^/  /'
