# Isolated catalogue builds

`BuildRunner` implements the process boundary behind the Catalogue port. Every
child starts with `env: {}`, separate stdio, no shell, and discarded stdout/stderr.
The entrypoint clears environment variables again before loading catalogue code
(macOS can inject a CoreFoundation variable during exec). Results use a dedicated
pipe; the parent checks returned bytes for configured secret values and the five
known secret environment values. Exceptions/logs never cross the boundary.

Configure `new BuildRunner({sandbox, timeoutMs?, secretValues?})`; there is no
unisolated default. The default timeout is 120 seconds and result-pipe limit is
64 MiB. Errors are sanitized `build_failed`, nonretryable, with outcome
`failed_before_effect`.

Two trusted engine-configured build forms are supported:

- `build({module, exportName: "build", input, cwd})` invokes the named module
  export in a separate Node process. `build({build: async input => files, input,
  cwd})` also accepts a closure-free function, useful for fake catalogues.
  Inputs preserve Buffer/Uint8Array assets. Output is a path-to-string/bytes map.
  This in-process function/module mode forbids subprocess creation.
- `run({command, args, cwd, outputDirectory})` runs an absolute command, then
  reads its output directory, refusing symlinks and special files. Use this form
  for the Astro CLI, which needs its native esbuild subprocess. The output
  directory must not exist before the build. With `command: process.execPath`, the Node network
  tripwire is preloaded automatically. Native subprocess isolation is enforced
  by the Linux backend.

Only trusted catalogue code/configuration may select a module, command or source
function. Agent text remains input data. Do not pass credentials in inputs, CLI
arguments or paths. Do not invoke the real Astro build in the engine process.
T8 should wrap the configured build entrypoint/command as `Catalogue.build` and
pass that port to `VercelPublisher.deploy` with the retained pinned inputs.

## Production backend (T11)

`LinuxSandbox({uid, gid, unshare?, setpriv?})` wraps the command with
`/usr/bin/unshare --net` and `/usr/bin/setpriv`, drops to a distinct non-root build
UID/GID, clears supplementary groups/capabilities and sets no-new-privileges.
Provision a read-only catalogue/dependency directory readable by that account,
and engine credentials/private publisher state readable only by the engine
account. The build account must not
be a member of engine groups. Set up the privileged namespace launcher in T11;
the adapter never falls back to the engine account or a network-enabled process.
Non-Linux platforms are explicitly refused before launching a command.

The production engine prepares every Astro scratch tree itself before launching
the sandbox: the engine keeps ownership, `config.build.gid` gets group access,
directories are `2770` and input files are `0660`. Provision that dedicated group
with only the engine and build accounts as members; the engine needs membership
to change the scratch files' group and read the worker's output. Setgid directories
and the Astro worker's `0007` umask keep new caches and `dist` files in that group
with no access for other users. The `node_modules` link is left untouched, so its
target must remain readable and non-writable by the build account. Permission
setup errors fail the build before launch; no storage transport hook is needed.

The Node network tripwire terminates on TCP, UDP, DNS or fetch attempts, including
ones the catalogue catches. It is defense in depth, **not** an OS sandbox.
Workers and native commands can bypass that tripwire. Portable unit tests exercise
it, but the AC-33 security proof is `test/build-runner/linux-boundary.mjs`, executed
explicitly by `.github/workflows/sandbox.yml`. That credential-free Linux job uses
sudo only to create the namespace and drop to UID/GID 65534. The same main-thread
and Worker socket probes reach a local server in the positive control, then both
fail inside the real sandbox and the build fails. It also checks the separate
UID, empty environment, different namespace and unreadable synthetic 0600 engine
file. A second Linux test prepares inputs as an unprivileged engine, builds under
a distinct UID/GID, reads `dist` as the engine and denies a third account access.
Run `node --test test/build-runner/linux-boundary.mjs` on macOS to exercise
the network test's fail-closed branch; the account-switching test is Linux-only.
T11 must still provision and verify namespace permissions and account access
on `hermes-eu-01`.

## Pinned dependency installation

At release provisioning, call `installDependencies({directory, npmCli,
lockfileSha256})` with the absolute path to the installed npm CLI and the SHA-256
of the reviewed, committed lockfile. It verifies the digest before and after
`npm ci --ignore-scripts --no-audit --no-fund`. A changed/missing lock fails closed.
Installation also has an empty environment and no inherited logs, but may fetch
the pinned packages from the registry. `offline: true` supports a warmed local
cache; tests use a dependency-free fixture with this option and make no registry
requests. Dependencies are installed once, not during each publication.

T2 owns the real root `package-lock.json`; T11 owns the deploy runbook/script
calling this installer. This task does not edit either owner's paths.

## Container builder (no privileges)

For an engine that runs in a container (the Hub rollout), `config.build.runner:
"container"` replaces the Linux sandbox. The engine never runs catalogue code and
needs no capability: it prepares the page tree as before, then
`ContainerBuilder` (`container.mjs`) hands it to a separate builder container.

```json
"build": { "runner": "container", "jobsDirectory": "/var/lib/landing-build/jobs",
           "resultsDirectory": "/var/lib/landing-build/results", "timeoutMs": 120000 }
```

Protocol, one job at a time (the engine queues its builds):

1. The engine clears both directories (only one engine uses them), copies the
   tree without `node_modules` into `jobs/.<uuid>`, refusing symlinks, special
   files and more than 64 MiB, and renames it to `jobs/<uuid>`.
2. The builder (`builder.mjs`, the container's command) picks the job, copies it
   into its tmpfs work directory, links its own read-only `node_modules` and
   runs the Astro worker with an empty environment, the network tripwire and
   Node's permission model: file writes only inside the work directory, no
   subprocesses or workers (Astro 7 needs native addons only). It kills the
   build's process group at `timeoutMs`.
3. The builder writes `results/<uuid>.json` atomically: `{id, ok: true, files:
   {path: base64}}` or `{id, ok: false}`, then **exits**. The container restarts
   with a fresh tmpfs, so no file or process from one build reaches the next.
4. The engine waits up to `waitMs` (30 s, for the restart) plus `timeoutMs`,
   then accepts only an exact result: the same id, `ok: true`, at least one
   file, safe relative paths, canonical base64, 64 MiB at most. Anything else,
   or no answer, is `build_failed` and writes nothing. Accepted files become
   `dist/` and pass the catalogue's usual secret and HTML checks.

The container is the OS boundary: `network_mode: none`, its own uid with no
passwd entry needed, read-only root, a tmpfs work directory, `cap_drop: ALL`,
`no-new-privileges`, CPU/memory/pid limits, the jobs directory read-only and no
engine secret mounted. Shared directories: `jobs` owned by the engine uid with
the build group, mode `2750`; `results` mode `2770`; the engine joins the build
group to read results. Native addons run outside Node's permission model, so a
build could still write into `results/`; it can only spoil its own answer, which
the engine validates like any other.

`deploy/builder/rehearse.sh` rehearses this with local Docker: one real
catalogue build through the builder container, then probes of its confinement.
