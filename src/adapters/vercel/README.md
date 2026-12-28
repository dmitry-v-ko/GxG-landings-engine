# Publisher adapter

Import `VercelPublisher`, `FakePublisher`, `executePublication` and
`reconcilePublication` from `index.mjs`. Both publishers use the same private
filesystem journal and locks. FakePublisher replaces only the provider and
exposes `provider.deployments`, `brokenUrls`, `loseCreateResponse` and
`unavailable` for deterministic adapter/inbound tests.

Configure a publisher with an absolute `stateDirectory` outside all build
directories and engine-owned `bindings` keyed by client id. Each binding is
`{projectId, orgId, baseUrl}`; baseUrl is an HTTPS origin without a trailing slash.
Clients cannot share a project. VercelPublisher additionally needs `token`
(a string or asynchronous engine-owned credential loader receiving the binding).
The token is never passed to the Catalogue port or public URL verification.

## Port

- `liveSet({clientId})` returns `{buildId, deploymentId, files, landings}`.
  Files are a relative-path to Buffer map. Each landing retains its original
  `{intentId, buildId, inputs, urls}`. This result is private engine state.
- `deploy({clientId, intentId, inputs, catalogue, plannedUrls?})` rebuilds every
  retained input through `catalogue.build(inputs)` while holding the client
  lock, checks deterministic bytes, builds the new landing, merges the full
  site, deploys once, and verifies all old and new URLs. `inputs` must be the
  JSON-compatible pinned inputs needed to reproduce that landing; the Catalogue
  adapter resolves the pinned profile/assets before invoking BuildRunner.
- For callers that already built and gated the new landing,
  `deploy({clientId, intentId, files, inputs?, plannedUrls?})` accepts a map of
  file paths to strings/Buffers. It preserves the retained artifacts byte for
  byte. MCP execute currently uses this byte-preservation mode; identity-mode
  calls also retain the exact canonical inputs for receipt-to-revision mapping.
  This does not add full retained-input Catalogue rebuilding to MCP execute.
- `deploy` returns `{deploymentId, buildId, urls}`; urls contain the new landing's
  routes. `<code>/index.html` and `h/<route>/<variant>/index.html` map to
  trailing-slash URLs (`/<code>/`, `/h/<route>/<variant>/`).
  `plannedUrls`, when supplied, must exactly match the new pages.
- `findByIntent(intentId)` returns null or `{id, readyState, promoted, meta}`.
  Pending local state is committed only after READY, promotion, matching build
  metadata and successful checks of the entire candidate live set.
- `verify(urls)` requests every URL without credentials, refuses redirects and
  requires HTTP 200 and tracking. It still checks the remaining URLs if one fails.
- `confirmedPublication({clientId, intentId, inputs, plannedUrls})` checks a
  successful durable receipt, retained inputs, exact URLs and current production
  baseline, then verifies those routes. False/error must not be presented as live.

`executePublication(publisher, input)` and `reconcilePublication(publisher,
{intent_id, execution_id})` produce Hub result envelopes, not HTTP endpoints.
T8 must authenticate, authorize, check pins/build gates and perform dispatch CAS
before calling execute; reconcile requires the Executor service JWT, never an
execution token. Do not register these helpers as agent-facing MCP tools.

## Failure and recovery

The journal is atomic and fsynced, mode 0600 in a 0700 directory. A client lock
serializes the complete read/build/deploy/check/write operation across engine
processes. An additional intent lock prevents a single intent racing between
clients. Locks record a private PID and creation timestamp, wait up to five
seconds, then return `rate_limited`. An exited owner's lock is recovered after
`buildTimeoutMs` (default 120 seconds) plus a 30-second margin. Configure the
publisher's `buildTimeoutMs` to match the build runner. A live owner is never
displaced, even after that age: it may still be inside a provider request. Unique
ownership markers and atomic directory acquisition keep concurrent recovery
exclusive. T11 must provide a local persistent filesystem; PID reuse or an
unreadable owner fails closed and requires operator inspection.

Catalogue `BuildError` returns `failed_before_effect` without reconciliation or a
deployment. The durable fence has not been written at that stage.

The durable intent fence is written before any provider mutation. A missing
response, polling timeout, failed verification or uncertain journal write returns
nonretryable `outcome_unknown`. Calling deploy again never sends another request
for that intent. An unresolved fence also blocks subsequent publications for the
client. Reconcile may finish a confirmed deployment, but does not clear an absent
deployment's fence automatically: an operator must resolve that uncertainty.

Different bytes cannot overwrite a live path. Use content-addressed asset names.
The one exception is `api/`: the waitlist function (`/api/subscribe`) and its
client config serve every landing of the client, so the newest publication
replaces them. `api/_lib/pages.json` is merged instead: earlier entries are kept
and an entry can never change.
Unpublishing and overwriting an existing route are deliberately unsupported.
Identity-mode republication uses a fresh immutable revision route while retaining
the landing's UTM; every older route and byte remains in the live set.
The production deployment id AND `meta.gxg_build_id` must match the private
baseline. An existing unmanaged production deployment is refused; initial
takeover/migration of the old site requires an explicit operator-reviewed
baseline, not an implicit empty site.

Vercel requests use project/team scoping, `meta-gxg_intent_id`, exact metadata
matching, pagination and a list fallback on HTTP 400. Incomplete/ambiguous
searches are unknown. READY alone is insufficient: the deployment must have
`readySubstate: PROMOTED`, or successful alias assignment and be the project's
current production target. No provider error body or raw exception is returned.

Vercel metadata behavior is documented and covered by the local fake HTTP server;
no live Vercel deployment was performed. Confirm this behavior on the stand in
T11/T13. Full tracking semantics and secret-value gates remain T6's responsibility;
this adapter additionally checks basic tracking presence and the Vercel token.

`LandingIdentityStore` reuses `PrivateState` locks and fsynced atomic writes.
Composition places its `landing-identities.json` in a separate private
`publisher/identities/` directory so it cannot collide with client journal names.
One short allocation lock covers every client/requester; it is released before
network, Hub or build work. Records and variant mappings are never recycled.
Back up this directory together with publisher journals. Missing state for an
approved identity-mode execution fails closed; unreadable/corrupt state is not
treated as empty. The local filesystem/PID locking assumptions above still apply.
