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

1. **Earlier jobs gone, also across engine restarts.** Before issuing, the engine
   renames every claimable `jobs/<uuid>` to `jobs/.done-<uuid>` (the builder
   claims only uuid names), then opens each job's `alive` FIFO and waits until
   none has a writer. Nothing is kept in memory, so a restarted engine finds a
   job its predecessor left running. Only then does it clear both directories.
2. **Job.** The engine copies the tree without `node_modules` into
   `jobs/.<uuid>` (regular files only, at most 2000 entries and 64 MiB), adds
   the FIFO `alive` (mode 0620) and opens its read end, creates the job's own
   answer directory `results/<uuid>/` (2770; the results root is 2710, so the
   builder can neither create, list nor replace entries there), and renames the
   job to `jobs/<uuid>`.
3. **Build.** The builder (`builder.mjs`, the container's command) claims the job
   with an exclusive `results/<uuid>/taken` marker, opens the FIFO's write end
   and keeps it until it exits, then copies the job into its tmpfs work
   directory and runs the Astro worker with an empty environment, the network
   tripwire and Node's permission model (writes only inside the work directory,
   no subprocesses or workers; Astro 7 needs native addons only). It kills the
   build's process group at `timeoutMs`, writes `results/<uuid>/result.json`
   (`{id, ok: true, files: {path: base64}}` or `{id, ok: false}`) and **exits**.
4. **Stop confirmed.** PID 1's exit ends the container's PID namespace, so
   every process of the job is gone, and the FIFO has no writer left. The
   engine accepts nothing before that: it then retires the job, checks once more
   that no writer appeared, and only then reads the result. A build can open the
   FIFO too, which only keeps the job "alive": the job fails at its deadline and
   the next one waits. The container restarts with a fresh tmpfs.
5. **Result.** The engine opens `result.json` once (no symlink, no FIFO), reads
   that one descriptor up to its limit and accepts only an exact answer: the same
   id, `ok: true`, 1 to 2000 files, safe relative paths, canonical base64, 64 MiB
   at most. Anything else is `build_failed` and writes nothing. Accepted files
   become `dist/`.

One deadline covers the whole publication: `AstroCatalogue` gets `budgetMs`
(`waitMs` 30 s + `timeoutMs`) from the engine, starts it when a publication's
first build begins and passes it through every step: the catalogue snapshot
(at most 500 files, 16 MiB, sizes checked before reading, each file read through
one descriptor), preparing the tree,
the queue, waiting for earlier jobs, copying the job (sizes checked before
reading, through one descriptor each), `mkfifo` (killed at the remaining
budget), pickup, the build, reading the result and writing `dist/`. Each poll
reads at most 64 bytes from a FIFO. A request whose budget ends while it waits
in the queue leaves at its deadline and is never issued. The deadline is checked
last, right before the catalogue and then publication accept a result; anything
that finishes later is refused. When the budget runs out the job fails;
cleanup then runs on its own, and a job not seen to stop stays retired with its
FIFO for the next drain.

The catalogue then accepts from any build (Linux sandbox or container) only
`index.html` and Astro's hashed `_astro/*.css`; every other file must be one the
engine itself placed in `public/` (profile assets, theme, tracking script),
byte for byte. Publication accepts only `index.html` and `_astro/`, `_assets/`
or `_tracking/` paths from a build, so platform files at the project root
(`vercel.json`, `api/`) are the engine's alone.

The container is the OS boundary: `network_mode: none`, its own uid with no
passwd entry needed, read-only root, a tmpfs work directory, `cap_drop: ALL`,
`no-new-privileges`, CPU/memory/pid limits, the jobs directory read-only, no
engine secret mounted, and both shared directories on tmpfs volumes with byte
and inode quotas. Native addons run outside Node's permission model, so a
hostile build could still write into its own `results/<uuid>/`; it cannot reach
another job's location, and the engine validates its answer like any other.

Catalogue authors supply Astro templates under `catalogue/src/`, its
`astro.config.mjs` and data (`tokens/`, `themes/`); that code runs only inside
the isolated build. The checks that judge it (`src/adapters/catalogue/checks/`,
`media.mjs`) are engine code; the production scan fails if any engine module
imports from `catalogue/`.

`deploy/builder/rehearse.sh` rehearses this with local Docker: one real
catalogue build, a builder that answers but keeps a process alive (refused, the
next job waits, then succeeds after it is stopped), the engine killed during a
build and restarted (the new process issues nothing until the old builder is
stopped), and probes of the confinement. Keep `init: false` on the builder so
the builder is the container's PID 1.
