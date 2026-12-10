# Landing MCP adapter

`createLandingServer` in `server.mjs` returns an unbound Node HTTP server. The
deployment composition owns listening, TLS, secret files and concrete ports;
this module does not load `.env` or start the legacy studio. The transport uses
the official MCP TypeScript SDK, with a fresh server and stateless Streamable
HTTP transport per request. Only `POST /mcp` is supported.

The credential table in `docs/decisions/landing-tool-architecture.md` is enforced
before business ports. Discovery takes the gateway bearer; a tool call also
takes a fresh, call-bound identity assertion. All other MCP methods, unknown
paths, query aliases and batches return 401. `GET /healthz` is public;
`GET /readyz` takes the gateway bearer (the monitoring default). Readiness checks
the bundle, backend, Approval Service and JWKS without returning configuration.

## Composition

Supply these dependencies to `createLandingServer`:

- `credentials`: `HubCredentials` from `src/adapters/hub/credentials.mjs`.
  Configure `gatewayToken`, the fixed HTTPS `hubJwksUrl` and `executorJwksUrl`,
  `serviceRegistry: async () => (await bundle.current())?.platform`, and
  `replayStore`. Identity issuer is `gxg-identity-adapter`, execution-token
  issuer is `gxg-executor`; service JWT issuer is the registry's `executor`
  with kind `executor`. Service keys and their RFC 7638 thumbprints come from
  that registry, not the execution-token JWKS (AS-06/AS-06a). Audience is
  `landing-engine`. Only EdDSA/Ed25519 is accepted, with a 60-second maximum
  lifetime and five-second clock skew. Remote keys cache for ten minutes;
  redirects and token-supplied key URLs are never followed.
- `access`: `new HubAccess({clients, bundle})`. Registry entries are
  `{tenant, clientId, connectionId, baseUrl}` from engine configuration.
  `client_ref` is only a lookup key. The RID is constructed here; grants are
  checked before profile/catalogue access, including on execution and again
  after building. Missing/hidden resources return identical `not_found`.
- `profileSource`: the T5 `ProfileSource` port (`latest`, `get`), with
  `pinnedChecksum` on execution. Execution never resolves `latest`.
- `catalogue`: the `Catalogue` port: `list()` returns `{version, layouts,
  blocks}`; `build({page, tokens, assets})` returns file bytes. The adapter maps
  metadata to the public `{catalogue_version, layouts, types}` shape and
  gathers only pinned profile assets for building. Supply the production
  catalogue through T7's isolated build runner and T6's tracking gate in the
  deployment composition; this adapter never starts a shell or bypasses those
  implementations. Tests use in-memory ports, not the in-progress adapters.
- `intentStore`: `ApprovalServiceClient({baseUrl, privateKey})`, or a port
  implementing `create(intent, {signal})` and
  `dispatch(executionId, executionToken)`. The client mints a fresh 60-second
  service JWT for each request, sends the original verified requester
  assertion, never retries, refuses redirects and bounds request/response
  size/time. Its signing key is supplied as an Ed25519 key object by the
  deployment's secret loader; it is never passed to profile/build/publisher.
- `publisher`: the T7 `Publisher` port. `deploy` receives approved `clientId`,
  generated `files`, `intentId` and `plannedUrls`; it owns the private live set,
  client lock, Vercel metadata and post-deploy verification. No provider access
  precedes successful dispatch. Any exception after dispatch is conservatively
  `outcome_unknown`, without automatic retry. `findByIntent(intentId)` returns
  null or a deployment with `readyState` and `promoted`; reconcile never deploys.
- `readiness`: required async boolean probes `{backend, approval}`. Wire real
  bounded probes in the deployment, not constant `true` values.

`SignedBundle` takes `bundlePath`, `signaturePath`, `highWaterPath` and a
`trustedKeys` map of pinned Ed25519 public key objects. It verifies exact file
bytes and the Hub schema, rejects bundles older than 24 hours or more than five
seconds in the future, and persists the greatest accepted `built_at` before
exposing a bundle. Updates are checked at least once per minute during use;
`reload()` also supports an explicit deployment refresh. Invalid updates clear
the usable snapshot. Keep the high-water file across restarts and use one
loader per file. The source schema copies under `schemas/hub` are unmodified
from Hub commit `b788365420aa32a9244206fea61735e7c0acf967`.

For the single VPS, use `FileReplayStore(privateStateDirectory)` from
`src/adapters/hub/replay-store.mjs`. It atomically consumes nonces across local
processes and persists them across process restarts. A crash while holding its
lock fails closed; remove a stale `replay.lock` only after confirming the owner
process is stopped. For replicas on separate hosts, supply a shared store with
atomic `consume(key, expiresAtMs) -> boolean`; never use separate local stores.
`MemoryReplayStore` is for tests and disposable single-process runs only.

Public tools have a 19-second adapter deadline, below the manifest's 20 seconds
and Hub's 25 seconds. Before each subsequent propose step, cancellation is
checked; the real intent client also receives the abort signal. The caller's
idempotency key handles a lost intent response. Internal execution is bounded
by Hub's configured 180-second dispatch timeout and the concrete build/provider
ports. The manifest uses JSON syntax, which is valid YAML 1.2.

## Verification

`test/mcp` uses generated keys, fake JWKS responses and loopback HTTP only. It
tests the official SDK client, the credential matrix, grants, nonce races,
signed bundle rollback, secret-free errors and actual envelopes against Hub
schemas. `test/fixtures/mcp/*.schema.json` are unmodified copies from the same
Hub commit. The SEC-03 Unicode hash vector was computed independently using
Python `json.dumps(sort_keys=True, separators=(',', ':'), ensure_ascii=False)`.

Hub's `check-connectors --connector <dir>` currently requires a Python
`pyproject.toml` and an ASGI harness; it exits 2 for this Node connector before
running checks. The Node contract tests validate its manifest and wire schemas;
they are not a claim that the Python conformance runner passed. T9/T11 still
need the ContextForge stand check (gateway bearer on every upstream request),
effect tools initially disabled, public-URL exception, production port wiring,
and real readiness probes. No production service was contacted by these tests.

There is also a Hub registration mismatch to resolve in T9: this design fixes
JWT audience/service identity to `landing-engine`, while Hub's manifest schema
allows only `[a-z][a-z0-9_]*` for `connector`. The schema-valid manifest here
uses `landing`; Hub's policy compiler joins manifests to registry services by
that field. Registering it unchanged under `landing-engine` therefore will not
attach its tools. T9 must reconcile the Hub manifest identifier rule with the
approved audience before registration; this PR does not silently change the
design's audience or Hub's schema copies.
