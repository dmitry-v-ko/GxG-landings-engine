# Landing engine on hermes-eu-01

## Running setup

Read-only deployment check on December 29, 2026 found the landing engine and
its builder in the Hub Compose stack on `hermes-eu-01`, running the
`fcee9f007f32` engine image. The separate creative engine was running `a1ee17ba2123`.

| Component | Active setup |
| --- | --- |
| Routing | GxG Hub routes the `landing` MCP connector to the landing engine. The Hermes `marketer` profile uses its own scoped Hub connection for `reverse`. |
| Profiles | `profileSource: directory`. Both engines mount the versioned reVerse client profile read-only. An intent pins a profile version and its checksum. |
| Building | `build.runner: container`. The engine sends build work to a separate unprivileged builder with no network. |
| Publication | `publication.enabled: true` for `reverse`. Hub requires human approval for every landing publication. The publisher verifies the live Vercel routes before reporting success. |
| Public pages | `https://lp.revrs.ai`. The Studio Vercel project serves `/v/<code>/` and rewrites Hub pages, their shared assets and `/api/hub-subscribe/` to the Hub Vercel project. New Hub pages use short codes. The existing `/h/...` URLs retain their routes. |
| Waitlist | The engine packages `reverse`'s Loops delivery configuration with its pages. The form handler upserts a contact in the REVRS waitlist. The sending domain is configured in Loops. |
| Bundles | The running engine has the Supabase bundle store configured. The marketer can create hypotheses and pairs through Hub. The campaign operator handles advertising and run records. |

### Shared profile updates

Build a new version with [`scripts/profile-bundle.mjs`](../../scripts/profile-bundle.mjs)
and stage it in a clean directory. On macOS, use `COPYFILE_DISABLE=1` when
archiving it to prevent AppleDouble `._*` files from being generated. Check
the staged inventory for `._*` and `.DS_Store`. The bundle must contain only
the paths in `CHECKSUMS.sha256` and the manifest itself. Load the exact staged
version with both engines' `DirectoryProfileSource.get` before advancing
`latest.json`. A valid pointer only proves that the version was selected.

The December 29 check found `._*` files in `reverse/v5` and both running
readers rejected that directory. A clean v5 rebuilt from the repository has
the same checksum manifest as the deployed payload. The creative engine's
earlier profile schema also lacked the optional `favicon` field. Validate the
clean copy with both readers before retrying new work with v5. The creative
reader needs the updated shared schema. Keep existing version pins intact.

The runtime configuration lives in `/srv/hub/config/landing-engine.json`.
Use the Hub Compose release process for the engine and builder. The
[container build boundary](../../src/build-runner/README.md),
[MCP contracts](../../src/mcp/README.md),
[waitlist runbook](loops-waitlist.md) and
[publisher recovery rules](../../src/adapters/vercel/README.md) describe the
active interfaces and safeguards. For a publication with an uncertain
outcome, check its Hub intent and reconcile the existing deployment before
attempting another publication.

## Historical T11 preparation

The rest of this file records the T11 preparation proposal from December 2026.
Use the running setup above for the Hub Compose deployment.

This is T11 **preparation**, not an executed deployment or permission to deploy.
No SSH, secret access, DNS change, provider publication or server command was
performed. The home deployment registry is unchanged; its proposed entry is
below. The configuration is a reviewable template, **not a working production
composition**. Do not install/start it until all release gates are closed.

Read the [architecture, especially §§2, 10 and T11](../decisions/landing-tool-architecture.md),
[MCP composition contract](../../src/mcp/README.md),
[build boundary](../../src/build-runner/README.md), and
[publisher recovery rules](../../src/adapters/vercel/README.md) first.

The build permission contract below follows
[PR #26](https://github.com/dmitry-v-ko/GxG-landings-engine/pull/26) at
`08bb262`: the eventual release must include its reviewed engine-side directory
preparation and worker umask changes as well as the broker integration gate.

## Host and existing services

Registry source: home repository `data/deployments.json`, place
`vps-hermes-eu-01`, read on 2026-12-10. Host: AlphaVPS, Sofia,
`hermes-eu-01`, IPv4 `217.217.235.160`, Ubuntu 24.04 in the owning manual.
The registry leaves the accountable owner/billing contact unverified.
Existing access is SSH as root using the owner's existing private key in
`owner-mac:~/.ssh`; password login is off. Do not copy that key to CI or agents.

**Known host risk:** the single root login serves all applications; whoever can
publish an artifact with that access can also read Hermes and engine secrets.
The owner accepted this risk on 2026-12-04 for now. A dedicated engine OS account
does not protect against host root or compromised root workloads. A restricted
deployment account and broader host isolation remain separate follow-up work.

The readable home runbooks were `docs/runbooks/hermes-vps.md` and
`docs/runbooks/artifact-store.md`; their owning manual is
[Hermes VPS runtime](https://github.com/dmitry-v-ko/hermes-agent-admin/blob/main/docs/operations/vps-runtime.md#presentation-files-separate-public-https-service).
Its current presentation section supersedes historical closed-443 statements:
`/srv/presentations` already runs a Caddy container on public IPv4 TCP 443,
as `1000:1000`, with its own bridge network. It serves `decks.gxg-labs.com`;
Hermes panels remain tailnet-only. The existing exception allows presentation
files only: adding an engine hostname is an owner-approved widening.

Do not start a competing proxy on 443, change `/srv/hermes`, enable Funnel,
expose port 80, or modify the artifact route. No new public port is needed.
Existing administrative SSH 22 remains as-is; “only 443 public” here means the
only public **application** port, not removing the owner's SSH access.

## Files and defaults

| File | Purpose |
| --- | --- |
| `deploy/landing-engine.service` | Dedicated non-login user, read-only release, private durable state, no capabilities or privilege escalation |
| `deploy/landing-engine-proxy.socket` and `.service` | Socket-activated local relay into `127.0.0.1:9080` |
| `deploy/compose.engine.yaml` | One read-only directory mount added to the existing presentation Caddy |
| `deploy/Caddyfile.engine` | New hostname appended to the existing Caddyfile; TLS-ALPN-01 on TCP 443 |
| `deploy/config.example.json` | Proposed composition configuration, names/paths only; no current code consumes it |

Default DNS placeholder is `landing-engine.example.invalid` (intentionally
unresolvable), engine account/group `landing-engine`, loopback port 9080,
Node at `/usr/bin/node` (>=22.9, pin a reviewed supported patch), one instance,
build timeout 120 seconds, Hub dispatch timeout 180 seconds, proxy response
timeout 185 seconds. `MemoryMax=1G`, `CPUQuota=200%`, `TasksMax=128` are initial
engine budgets to validate with the owner against co-located workloads.
The separate build broker must have its own reviewed limits.

Build account/group is `landing-build`, dedicated to this engine; do not use
`nobody`/`nogroup` or UID/GID 65534. Only `landing-engine` and `landing-build`
may belong to the build group. Replace `build.uid` and `build.gid` placeholders
with the host-assigned positive integer IDs (JSON numbers, not strings), verified
with `id -u landing-build` and `id -g landing-build`. The engine's private primary
group stays `landing-engine`; the build account must never join it.

Request path:

```text
internet / ContextForge / Executor -> existing Caddy TCP 443 (TLS)
  -> /run/landing-engine-proxy/http.sock (read-only directory bind mount)
  -> systemd-socket-proxyd -> 127.0.0.1:9080 -> createLandingServer
```

Container loopback is not host loopback. The Unix relay avoids a Docker host
gateway TCP listener, host networking and extra published ports. Socket mode
0660, root:1000, matches the documented Caddy group; verify the actual numeric
group before installing. It grants transport access only, never Hub authority.
The engine authenticates forwarded `Authorization` and `X-GxG-Identity`; the
proxy must never insert credentials or bypass auth for internal paths.

The existing global Caddy settings must remain: `admin off`, `persist_config off`,
`auto_https disable_redirects`, protocols `h1 h2`, logs discarded. Keep HTTP/3
(UDP 443), HTTP 80 and the admin API closed. Preserve the default 404 site and
the original artifact site. Add no TLS wildcard or catch-all engine route.
The shared TLS account/certificate keys remain in `/srv/presentations/data`;
do not mount engine secrets or private state into Caddy.

## Release gates (all mandatory before execution)

1. **Production composition is absent at preparation base `22608a8`.**
   `src/mcp/server.mjs` exports an unbound server; `npm start` starts the legacy
   studio and is not the deployment entrypoint. A separately reviewed
   `deploy/serve.mjs` must implement the MCP README's concrete ports and load
   this config (or update the template to its reviewed schema). Reject all
   placeholders, invalid file permissions, non-loopback listen addresses and
   missing probes; bind explicitly with `server.listen(9080, '127.0.0.1')`.
   No `--env-file`, `.env`, fixture profile source, fake publisher, constant-true
   readiness, or in-process/unisolated Astro fallback is allowed.
2. **The privilege boundary is not provisioned by this PR.** `LinuxSandbox`
   calls `unshare --net` then `setpriv`; a normal engine account cannot do this
   on the host. The hardened unit intentionally has no `CAP_SYS_ADMIN`,
   `CAP_SETUID`, `CAP_SETGID`, sudo, setuid helper access or namespace creation.
   Do not weaken it to make a build succeed. A separately reviewed privileged
   broker, outside the HTTP process, must create namespaces and drop to the
   build UID before running catalogue code. The current synchronous
   `LinuxSandbox.wrap` process interface needs an integration design; merely
   putting a broker name in JSON does not supply one.
   For the containerised Hub rollout the proposed answer needs no privilege
   at all: build runner `"container"` hands each build to a separate builder
   container with no network, its own uid and a read-only root
   ([build boundary, "Container builder"](../../src/build-runner/README.md)).
   It still needs review and a host rehearsal before publication is enabled.
3. **T9/Hub:** resolve the manifest `landing` versus JWT audience
   `landing-engine` mismatch; install the signed bundle, service registration,
   gateway bearer, trust pins, connection `landing-pilot`, client grants and
   engine principal. Record the public-URL/egress exception. Set
   `dispatch_timeout_s: 180`; keep effect tools disabled until smoke checks.
   The owner supplies `widening-approved` for named requester/client limits;
   approval policy is not changed by this runbook.
4. **T10/storage:** resolve the provisional Hub ticket/data path without
   introducing a Tailscale dependency, upload/approve immutable ReVerse v1 and
   checksums, and prove the real read grant and adapter. No local `clients/`
   fallback. Wire real bounded backend and Approval Service readiness probes.
5. **Publication compatibility:** wire isolated catalogue and tracking/secret
   gates, and resolve production publisher retained-input/live-set composition.
   The existing `reverse-landing` production site is unmanaged until an
   operator-reviewed baseline/import is agreed; do not claim it is an empty
   project. First publication and Vercel baseline adoption require their own
   owner approval (T13), not a health-check side effect.
6. Verify the exact release's systemd units on Ubuntu, the kernel sandbox
   boundary, Caddy config/volume permissions, signature rejection and readiness
   on the real stand. Only then may the operator create root-owned mode 0644
   `/etc/landing-engine/production-approved` recording the approved release SHA
   and evidence. This file is an operational guard, not cryptographic approval.

## Owner actions and configuration inventory

The later deploy needs approval for the exact release SHA/window, public engine
hostname, shared Caddy change, and retained root-login risk; SSH by the existing
authorized operator; the DNS administrator's access (GoDaddy zone `gxg-labs.com`
is recorded but access is unverified); and the Hub widening approval above.
Confirm service/billing owner and resource budget. The future composition and
broker need engineering/security review before this deployment approval.

Choose the real FQDN, replace every `.example.invalid` and `REPLACE_WITH_` value
in an operator-private copy of the config, and point its A record to
`217.217.235.160`. Do not add AAAA until separately validated IPv6 routing,
firewall and proxy binding are approved. Check CAA permits the selected ACME
issuer and TLS-ALPN-01 reaches existing Caddy on 443. No port-80 challenge.

Provision each credential through the owner's secure channel directly to the
named file: regular file, engine-owned mode **0600**, no symlink, with parent
directories root-owned mode 0750 and group `landing-engine`. Never paste values
into Git, shell arguments, unit `Environment`, command output, logs or chat;
disable shell tracing. Check metadata only. Do not source secret files.

| Name / file beneath `/etc/landing-engine/secrets/` | Owner action / scope |
| --- | --- |
| `HUB_GATEWAY_TOKEN` | Match ContextForge upstream bearer; also used for `/readyz` monitoring |
| `HUB_SERVICE_PRIVATE_KEY` | Ed25519 private key for fresh short-lived service JWTs; register its public key/thumbprint with Hub |
| `HUB_AGENT_TOKEN` | ContextForge token for `agent:t-pilot:landing-engine` storage reads |
| `reverse/VERCEL_TOKEN` | Token scoped to the reviewed ReVerse Vercel team/project |
| `reverse/POSTHOG_PROJECT_KEY` | ReVerse EU public capture key; the only credential allowed in page output |
| `POSTHOG_READ_KEY` | PostHog personal API key, `query:read` only, scoped to the ReVerse EU project; read by `bundle.metrics.record` through `config.bundles.metrics.readKeyFile`; never in page output |

The architecture calls the Approval Service credential `HUB_SERVICE_TOKEN`;
the implemented `ApprovalServiceClient` instead receives a private key and mints
a fresh SEC-24 JWT. `HUB_SERVICE_PRIVATE_KEY` is the proposed deployment file
name for that key; do not save a long-lived bearer under `HUB_SERVICE_TOKEN`.
The future secret loader must pass all private loaded values to secret-output
gates, including new file-based names not covered by the legacy env-name list.

Non-secret values required by name: `HUB_JWKS_URL`, `EXECUTOR_JWKS_URL`,
Approval Service/ContextForge endpoints, signed bundle/signature and pinned
bundle public keys, plus ReVerse `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, existing
public base URL and PostHog host `https://eu.i.posthog.com`. Keep configuration
root-owned 0640, group `landing-engine`; only the trusted operator updates it.
Bundle/signature updates must be atomic and refreshed within the loader's
24-hour validity limit; preserve its durable high-water file across releases.

Resolve the ReVerse binding only after verified tenant + client authorization:
`t-pilot` / `reverse` / `landing-pilot`, RID
`landing:landing-pilot/client/reverse`, project name `reverse-landing`.
The config array is the future loader contract, not the publisher API: map
verified clients to `HubAccess` entries and provider bindings explicitly;
never accept project IDs, token paths or analytics keys from tool arguments.
`POSTHOG_READ_KEY` is required on the engine only when `config.bundles.metrics` is set; locally it stays the developer key of `npm run stats`.
`LEAD_WEBHOOK_URL` and `LEAD_WEBHOOK_TOKEN` belong in the ReVerse site's Vercel
environment, supplied by its owner for lead delivery; never give them to the
engine/build. Connecting that receiver and first publication are separate work.

## Provisioning sequence for the later approved deployment

These are operator instructions, not commands executed during preparation.
Stop on any failed gate; do not improvise a privilege or network exception.

1. Record the exact reviewed release SHA and previous release symlink, unit
   files, config metadata, proxy files, firewall/listener baseline, container
   IDs/start times, artifact checksums and Hermes health privately. No secret
   dump, `docker inspect` environment dump or `systemctl show Environment`.
   Verify backup/recovery space. Keep all Hermes/Tailscale services running.
2. On the host, create `landing-engine` as a system user and its own group,
   with no login shell, no SSH keys, no sudo or Docker access. Create a separate
   non-login system user and primary group `landing-build`; its UID must differ
   from the engine's. Add only `landing-engine` to that build group as a
   supplementary membership; neither account may have unrelated memberships.
   The unit explicitly sets `SupplementaryGroups=landing-build`. Verify both
   accounts with `id` and inspect `getent group landing-build` plus primary-GID
   membership in `getent passwd` (primary members need not appear in the group
   member list). No other account may share the build UID or GID.
   Reserve `/opt/landing-engine/releases/<full-SHA>` root-owned 0755,
   `/etc/landing-engine` root:landing-engine 0750, and
   `/var/lib/landing-engine` engine-owned 0700 on a local persistent filesystem.
   The engine must not own its executable, config, unit files or `current`
   symlink. Keep publisher state, replay nonces and bundle high-water outside
   build scratch and outside the release directory.
3. Export only committed source from the approved commit, verify its digest,
   and provision dependencies in a secret-free staging directory as a dedicated
   unprivileged installer (not root or the credential-holding engine). Do not
   run `npm install`, lifecycle scripts, or install during publication. Record
   the committed `package-lock.json` SHA-256 independently from the artifact.
   From the staging release, invoke the existing installer with absolute paths
   and the reviewed digest (replace the placeholders before execution):

   ```sh
   /usr/bin/node --input-type=module -e 'import { installDependencies } from "./src/build-runner/index.mjs"; await installDependencies({directory:process.argv[1],npmCli:process.argv[2],lockfileSha256:process.argv[3]});' /absolute/staging/release /absolute/npm/bin/npm-cli.js REVIEWED_LOCKFILE_SHA256
   ```

   This verifies the lock before/after `npm ci --ignore-scripts --no-audit
   --no-fund`. Promote the reviewed artifact to the root-owned release tree;
   make source/dependencies readable but not writable by engine or build UID.
   Run all checks on the same artifact before activation. Record Node/npm
   versions and artifact digest. Do not fetch code/packages at service start.
4. Provision the reviewed broker and sandbox separately. Require util-linux
   `/usr/bin/unshare`, `/usr/bin/setpriv`, network namespace support and
   the dedicated build identity from step 2. Set `config.build.uid` to its UID
   and `config.build.gid` to the shared build GID; keep the engine's private GID
   separate. Broker accepts only fixed reviewed commands/catalogue
   paths and validated per-build scratch, never arbitrary root commands, paths,
   environment or shell. It creates a network namespace, then uses
   `setpriv --reuid=BUILD_UID --regid=BUILD_GID --clear-groups --no-new-privs
   --bounding-set=-all --inh-caps=-all --ambient-caps=-all` before code execution.
   Substitute the verified numeric IDs for `BUILD_UID`/`BUILD_GID`.
   Before deployment, run `sysctl -n fs.protected_hardlinks` on the host: it must
   return `1`. Stop if it is absent or different; the hard-link protection
   assumption is a release gate, not an application-enforced guarantee.

   Provision `/var/lib/landing-engine-builds` as `landing-engine:landing-build`
   mode `2750`, separate from secrets/state; only the engine creates/removes
   its immediate child trees. The unit makes this path writable and sets
   `TMPDIR` to it: PR #26's catalogue uses the engine's temporary directory,
   not `config.build.scratchRoot` directly. Keep both paths aligned in the
   future composition and verify the external broker sees the same tree
   despite `PrivateTmp=yes`. Do not pass the engine environment to the worker.

   For every tree, PR #26's engine calls `prepareBuildDirectory` before launch:
   engine ownership is retained, group becomes `config.build.gid`, **all tree
   directories are `2770` and input files `0660`**. The engine's build-group
   membership permits the group change without root. The Astro worker sets
   **umask `0007`**; setgid inheritance keeps caches/output in the build group
   and readable by the engine, with no access for other users. Keep the engine
   unit's `UMask=0077` for private state and credentials. `RestrictSUIDSGID=no`
   is required because systemd otherwise denies even directory chmod to `2770`;
   `NoNewPrivileges=yes`, empty capabilities and read-only releases remain.
   The `node_modules` symlink/target is not chmod/chowned by preparation: verify
   shared dependencies are readable and non-writable by both accounts. Do not
   recursively chown the tree to the build UID or share engine secrets/state.
   Permission preparation errors must fail before launch, without a fallback
   or an optional storage permission hook. Give the engine only the broker
   protocol and its own scratch/output access, not root filesystem access.
   Bound CPU, memory, process count, disk and execution time in that broker.
5. Prove the boundary on the VPS with synthetic secrets: the documented
   `test/build-runner/linux-boundary.mjs` Linux job exercises namespace/UID,
   empty environment, 0600-file denial and main-thread/Worker socket probes.
   Run it in a disposable credential-free area, not with production secrets.
   Also run equivalent probes through the **actual hardened unit + broker**:
   the standalone sudo test does not prove that integration. Verify native
   subprocess network denial, no secret/state reads, no inherited groups/caps,
   timeout behavior, and no engine-UID fallback when the broker is unavailable.
   With separate engine/build/outsider accounts, verify nested input reads and
   output writes as the build UID, output reads as the engine, outsider denial,
   and unchanged read-only dependencies. Check metadata and effective groups
   through the actual unit; verify engine-owned directories `2770`, inputs
   `0660`, and worker umask `0007`. Record leftover-process checks below rather
   than claiming all descendant processes are automatically cleaned up.
6. Populate config and named files privately, wire real composition/probes and
   prepare the existing Vercel baseline without publishing. Install the unit
   templates root-owned 0644 under `/etc/systemd/system`. Verify Node and
   `/usr/lib/systemd/systemd-socket-proxyd` exist at those exact paths, then run
   `systemd-analyze verify` on all three units. Review `systemd-analyze security`
   as evidence, not as permission to weaken the sandbox. Create the approval
   marker only after the release gates pass. Run `systemctl daemon-reload`,
   start the engine, and check loopback readiness before enabling the proxy.
7. Start/enable `landing-engine-proxy.socket` before mounting its directory in
   Caddy. In `/srv/presentations`, save original Compose/Caddy files privately.
   Append the substituted site snippet to a copy of the current Caddyfile,
   retaining its globals and every existing site. Add the socket mount using
   `docker compose -f compose.yaml -f compose.engine.yaml config --quiet` and
   validate the **candidate** Caddyfile with the pinned existing image and both
   Compose files. Do not replace the whole Caddyfile with this snippet.
   For future boots, order the presentation stack after the socket (in its
   reviewed startup mechanism) so `/run` is populated before Docker binds it;
   reboot/stack recreation must be verified on the stand.
8. After approval of the shared proxy change, write the validated bytes into
   the existing bind-mounted Caddyfile (preserve the inode), then recreate only
   Caddy with both Compose files, `up -d --no-deps caddy`, to add the mount.
   Keep the existing digest, user, capabilities, network, 443 binding, TLS state
   and log policy. Do not add a firewall rule, publish 9080, restart Docker or
   run `compose down`. Recheck artifacts and Hermes immediately; roll back on
   regression. Enable the engine unit after the checks below pass.

## Accepted build isolation limits and operator checks

PR #26's security review accepted these residual risks; this preparation does
not remove them:

- All builds share one build UID/GID and are **not serialized**. The shared
  group excludes unrelated host accounts, but provides no isolation between
  concurrent builds: they can access each other's group-accessible trees.
- Hard-link protection relies on host `fs.protected_hardlinks=1`, checked in
  step 4 before deployment and again after host/kernel configuration changes.
  The application does not enforce that sysctl or reject every hard link.
- Leftover build processes are not automatically killed after a build returns.
  The runner's timeout process-group kill is not a guarantee that every escaped
  descendant is gone. After a build/timeout, and before scratch cleanup,
  restart or rollback, disable new effect requests and drain active builds;
  inspect `ps -u landing-build -o pid,ppid,etimes,comm` on the host. Use command
  names only, not arguments or environment. With no active builds, any listed
  process is unexpected; map its PID to the reviewed broker's cgroup/job and
  have the authorized operator terminate that job, then repeat the check.
  Do not delete scratch or re-enable effects while leftovers remain; a service
  restart alone does not prove an external broker's processes have stopped.

## Smoke checks and release evidence

Run once from the authorized operator and once from the ContextForge execution
environment, using the real HTTPS origin, certificate validation and bounded
timeouts. Never use `curl -k`, `-v`, tracing or authorization in command arguments.

- `GET /healthz` must return 200 and `{"healthy":true}` without credentials.
  It is the sole public exception, not readiness.
- **Authenticated `/readyz`:** ContextForge must send `Authorization: Bearer`
  using its configured `HUB_GATEWAY_TOKEN` and receive HTTP 200 with
  `{"ready":true}`. On the operator machine, a private 0600 curl config file
  can hold that header via the approved secret channel; do not print or commit
  it. `curl --config /private/path/engine-monitor.curl --fail --silent
  --show-error --connect-timeout 5 --max-time 15
  https://REAL_ENGINE_FQDN/readyz` is the operator check. A loopback result is
  not evidence of ContextForge egress or gateway forwarding. 503 is a failed
  release gate; do not substitute constant-true readiness probes.
- **Unsigned internet call:** from an internet client outside the VPS/tailnet,
  run the following with no cookie, gateway token or identity assertion. The
  HTTP result must be **401**, not merely a blocked port, TLS error or 404:

  ```sh
  curl --silent --show-error --connect-timeout 5 --max-time 15 \
    --output /dev/null --write-out '%{http_code}\n' \
    --header 'Content-Type: application/json' \
    --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
    https://REAL_ENGINE_FQDN/mcp
  ```

  Repeat unsigned requests to `/readyz` (GET), execute and reconcile (POST `{}`):
  all 401. Invalid gateway bearer must also return 401. With a valid gateway
  bearer but no `X-GxG-Identity`, `tools/call` must return 401 before handlers;
  exercise it from the secure stand without printing headers. Test valid signed
  read-only catalogue access and gateway-authenticated discovery; do not publish.
- Confirm only `127.0.0.1:9080` listens for engine HTTP via host `ss -ltnp`.
  Outside IPv4 TCP scan must match the baseline: only existing 22 and 443;
  explicitly probe 80, 9080 and Caddy admin 2019, and verify UDP 443 is closed.
  Check IPv6 bindings/rules too; absence of an AAAA record is not a firewall.
  Any inconclusive probe remains an open gate. Docker NAT can bypass UFW.
- Recheck every artifact privately against its recorded checksum, headers and
  path protections; no full artifact links in evidence. Check unknown SNI/Host,
  `/setup`, `/login`, old public Hermes names, and all four private Hermes URLs
  per its own runbook. Hermes/Tailscale container IDs and start times must match.
- Restart the engine and proxy separately and recheck readiness, nonce replay
  rejection, bundle high-water, publisher journal retention and Caddy recovery.
  A full reboot/restore drill requires a separately agreed maintenance window.

Record release/lock digests, UTC time, unit/config revision, metadata checks,
status codes, port-scan outcome and stand evidence, never secrets/raw headers.
After all checks, the owner may enable the Hub effect tool under the reviewed
policy; the first real ReVerse publication is T13 and separately approved.

## Rollback

Disable the engine's effect tool in Hub first and stop new requests. Drain or
reconcile in-flight intent IDs; never retry an `outcome_unknown` publication.
Stop only `landing-engine-proxy.socket`, `landing-engine-proxy.service` and
`landing-engine.service`. Preserve publisher fences/live sets, nonce replay
state and bundle high-water; never roll them back with application code.
Check for leftover build processes using the procedure above before cleanup
or restart; stopping the engine does not establish that broker jobs exited.
Take a consistent private state backup after stopping writers.

For a compatible application rollback, atomically restore the recorded previous
`current` symlink and reviewed unit/config versions, preserving credentials and
current durable state. Remove the approval marker until compatibility is
confirmed, run unit verification/daemon-reload, re-record approval, start engine
then proxy socket, and repeat all smoke checks before re-enabling Hub effects.
If state/schema is incompatible, remain stopped for an owner-approved recovery
plan; do not overwrite newer journal state or lower the signed-bundle watermark.

For first install or proxy regression, restore only the saved presentation
Caddyfile bytes and previous Compose configuration, validate and recreate only
Caddy without the added socket override. This removes the engine hostname while
preserving the pre-existing artifact service and its TLS state. Do not remove
the shared 443 firewall rule, take down presentations, restore historical public
Hermes configuration or restart Hermes/Tailscale. Remove the new DNS record only
with the DNS owner's approval; keep the engine stopped while DNS caches expire.
Repeat artifact/Hermes and outside-port checks. This rollback does not unpublish
Vercel landings; changes to a live client site need a separate approved action.

## Draft home registry entry

This is one proposed object to add to home `data/deployments.json`'s
`deployments` array after review, **not** a replacement document and not applied
by this PR. Keep the existing place and risks intact. Only the future owner
updates `pending_inventory` and changes state to `running` after live evidence.
The runbook path is relative to this entry's `repo`.

Compatibility note: the current home `data/deployments.schema.json` permits
`running`, `down`, `retired`, `unknown`, but not `planned`. The requested draft
deliberately keeps `state: planned`; the home owner must review/extend that enum
before inserting it. Do not relabel an undeployed service as running to pass
validation. No schema or registry changes are made here. Secret locations below
are proposed paths, not claims that files already exist.

```json
{
  "id": "landing-engine",
  "name": "Landing engine behind GxG Hub (ReVerse pilot)",
  "repo": "GxG-landings-engine",
  "place": "vps-hermes-eu-01",
  "addresses": [
    {
      "url": "https://landing-engine.example.invalid",
      "exposure": "public",
      "dns": "Planned: owner-selected A record to 217.217.235.160; no AAAA"
    }
  ],
  "state": "planned",
  "deploy": {
    "trigger": "manual",
    "runbook": "docs/runbooks/hermes-engine.md",
    "approval": "owner approval for exact release/window, DNS, public connector exception, shared Caddy change and Hub widening; T13 publication separately approved"
  },
  "manual": "https://github.com/dmitry-v-ko/GxG-landings-engine/blob/main/docs/runbooks/hermes-engine.md",
  "owner": null,
  "secrets": [
    {"name": "HUB_GATEWAY_TOKEN", "kept_in": "server-file:/etc/landing-engine/secrets/HUB_GATEWAY_TOKEN"},
    {"name": "HUB_SERVICE_PRIVATE_KEY", "kept_in": "server-file:/etc/landing-engine/secrets/HUB_SERVICE_PRIVATE_KEY"},
    {"name": "HUB_AGENT_TOKEN", "kept_in": "server-file:/etc/landing-engine/secrets/HUB_AGENT_TOKEN"},
    {"name": "ReVerse VERCEL_TOKEN", "kept_in": "server-file:/etc/landing-engine/secrets/reverse/VERCEL_TOKEN"},
    {"name": "ReVerse POSTHOG_PROJECT_KEY (public capture key)", "kept_in": "server-file:/etc/landing-engine/secrets/reverse/POSTHOG_PROJECT_KEY"},
    {"name": "TLS account and certificate keys", "kept_in": "server-file:/srv/presentations/data (shared existing Caddy)"}
  ],
  "known_risks": [
    "The host shares one root login across workloads; root can read engine and Hermes secrets, accepted by the owner on 2026-12-04 for now.",
    "The engine adds a public authenticated hostname to shared presentation Caddy; its existing exception covered presentation files only.",
    "Production composition and the least-privilege build broker are not implemented by the preparation PR; deployment is blocked until reviewed and verified."
  ],
  "evidence": {"checked_on": "2026-12-10", "how": "doc", "source": "Repository/manual review only; no SSH, secret values, deployment or live checks"},
  "unverified": {
    "owner": "confirm accountable service and host/billing owner",
    "addresses": "choose and approve hostname, verify DNS/TLS/IPv4/IPv6 and public 401",
    "secrets": "owner supplies named credentials; file metadata and service scope need verification",
    "deploy": "close composition/broker/T9/T10 gates, approve release and rehearse deployment/rollback",
    "readiness": "prove authenticated readyz from ContextForge and actual sandbox probes on host"
  }
}
```

## Preparation verification and references

Run locally from the isolated checkout:
`node --test 'test/**/*.test.mjs' && npm run check`. On Linux additionally run
`systemd-analyze verify deploy/landing-engine.service deploy/landing-engine-proxy.socket deploy/landing-engine-proxy.service`.
Missing target paths/users require verification again after staged provisioning.
No shell script is added by this preparation; shellcheck is not applicable to
config/Markdown. None of these checks establish VPS readiness.

Preparation results (2026-12-10, macOS, Node 26.3.0): 478 tests passed, zero
failed/skipped; `npm run check` passed (7 versions; expected missing PostHog key
warning in this credential-free checkout). `systemd-analyze` was unavailable
locally, so unit verification was **not run**. Shellcheck is installed; no added
shell scripts require it. JSON parsing and static loopback/empty-capability
assertions passed. Caddy validation and all host/stand checks remain unrun.
The registry snippet was checked against the home JSON schema: its only
incompatibility is the explicitly requested `planned` state described above.

Permission alignment verification (2026-12-11):
`npm ci --ignore-scripts && npm run check && npm test` passed, 478 tests with
zero failures/skips; the missing PostHog key warning is expected. JSON parsing
and `git diff --check` passed. Dedicated account/group membership, `2770`/`0660`
permissions, worker `0007` umask, host hard-link protection, leftover-process
checks and the updated unit still require Linux/host verification; no host was
accessed, and `systemd-analyze` is unavailable on this macOS machine.

Configuration references:
[systemd service hardening](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html),
[local socket relay](https://www.freedesktop.org/software/systemd/man/latest/systemd-socket-proxyd.html),
[Caddy Unix upstreams](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy).
Use the target Ubuntu/systemd and pinned Caddy versions for final validation.
