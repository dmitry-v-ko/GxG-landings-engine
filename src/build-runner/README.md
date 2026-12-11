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
