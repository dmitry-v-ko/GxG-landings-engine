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
  `landing`, the Hub connector id (changed from `landing-engine` on
  2026-12-19 because Hub's manifest schema forbids hyphens). Only EdDSA/Ed25519 is accepted, with a 60-second maximum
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

The Hub registration mismatch noted for T9 is resolved: the connector id, the
JWT audience and the issuer of the engine's service JWTs to the Approval
Service (intent create and dispatch) are all `landing`, the Hub registry id
(2026-12-19). The principal `agent:t-pilot:landing-engine` is unchanged.

# Bundle tools

Published only when the composition supplies `bundles: {store}`; without it
the server lists the two landing tools and the bundle execute paths return
401. Core logic is in `src/bundles.mjs`; `src/mcp/bundles.mjs` only
validates, builds intents and runs approved effects.

Creatives are not rendered here. Since 2026-12-19 (owner decision) the ad
creative generator is the separate service GxG-creatives-engine with its own
Hub connector `creative` and tool `creative.image.render`, so new creative
formats never depend on landings. The only contract between the two is the
file shape a pair accepts (below).

| Tool | Class | Does | Executes via |
| --- | --- | --- | --- |
| `bundle.pairs.list` | `read` | Pairs of the client with the latest row of each run, newest first (`limit` ≤ 100, response ≤ 120 kB, `truncated` flag) | — |
| `bundle.pair.create` | `write_reversible` | Validates one landing version and one creative version for a hypothesis recorded for the same client (otherwise `not_found` on `hypothesis`, at propose and before dispatch), returns `pair_id` and the ad `link` with `utm_source=meta`, `utm_medium=paid`, `utm_campaign=<hypothesis>`, `utm_content=<pair_id>`. The landing must be on the client's configured site | `bundle.pair.execute` → `createPair` |
| `bundle.run.add` | `write_reversible` | Records one ad launch of a pair, or corrects one (`run`), with free-form `results`, `report_ref` and period; returns `run_id`, derived from the idempotency key | `bundle.run.execute` → `addRun` |
| `bundle.metrics.record` | `write_reversible` | Records landing views, CTA clicks and saved leads of one pair over `from`..`to` (whole UTC days, `to` not after today, at most 92 days), optionally for one existing `run` of that pair. Only the pair, period and run come from the agent; the engine reads the numbers from PostHog itself at execution | `bundle.metrics.execute` → `planMetrics` |
| `bundle.hypotheses.list` | `read` | Hypotheses journal of the client: current record of each hypothesis (status, statement, target metric, expected change), who created it and when, and the `pair_ids` that test it, newest first (`status` filter, `limit` ≤ 100, `truncated` flag) | — |
| `bundle.hypothesis.create` | `write_reversible` | Records a new hypothesis as `draft`: `hypothesis` (the key pairs use as `utm_campaign`), `statement`, `target_metric`, `expected_change`; `recorded_by` is the requesting principal. An existing key is a `conflict` | `bundle.hypothesis.execute` → `createHypothesis` |
| `bundle.hypothesis.update_status` | `write_reversible` | Moves a hypothesis forward: `draft` → `running` or `rejected`, `running` → `confirmed` or `rejected`; `confirmed` and `rejected` are final. Any other move is a `conflict`, at propose and again before dispatch | `bundle.hypothesis_status.execute` → `updateHypothesisStatus` |

Policy is `not_required` for the pair and run effects, so Hub's Executor calls the
execute path right after the intent is created. The propose response already
holds the final ids (pair id and run id are deterministic); the agent checks
`effects.status` before relying on the write. The executed result carries the
same id in `effect_ref`.

Execution rechecks the grant and the bound target and validates **before**
dispatch. Any failure after dispatch is `outcome_unknown`. Rows carry no
intent id, so reconcile answers `unknown` and a human resolves it; both writes
are idempotent (pair by content, run by key), so repeating the proposal with
the same key is safe.

The pair id covers the landing and creative only. If that pair is already
stored, `bundle.pair.create` returns the stored link when hypothesis, landing,
creative and link match, and `conflict` otherwise, both at propose and before
dispatch. Creative file paths must be `<client>/<creative_id>/<sha256>.png` of
the same client and creative, as `creative.image.render` of the creatives
engine returns them.

## Hypotheses journal

A hypothesis is a row of kind `hypothesis` in the same append-only table
`landing_creative_bundles`. A status change is a new full row. The database
numbers the rows of one hypothesis (`hypothesis_seq`) under a per-hypothesis
lock, and the highest number is the current record; earlier rows are its
history. `recorded_at` and `id` are assigned before that lock, so they never
pick the current record.
Statuses only move forward, so the database keeps at most one row per status of
a hypothesis and at most one final row. Pairs keep the hypothesis key they
already carry. Every new pair, from these tools or the CLI
(`bundle hypothesis`, then `bundle pair`), goes through `createPair`, which
refuses a key without a record for the same client and company; pairs imported
from the old git ledger (`bundle import-ledger`) skip that check.

The table needs a migration before these rows can be written:
`supabase/migrations/20261219160000_landing_creative_bundles_hypotheses.sql` in
dmitry-v-ko/gxg_agents_v2 ([PR #403](https://github.com/dmitry-v-ko/gxg_agents_v2/pull/403), not applied). Until it is
applied, `bundle.hypothesis.create` fails at the store, and `bundle.pair.create`
refuses every hypothesis, because none is recorded. Apply the migration before
deploying this engine version.

## Metrics entries

Owner decision 2026-12-19: an agent may record ad metrics into the journal,
taken from PostHog with a source link; an agent never types numbers.
`bundle.run.add` (agent-supplied results) stays denied for the marketer by Hub
policy.

- A metrics entry is a row of kind `metrics` in `landing_creative_bundles`:
  `pair_id`, optional `run_id` (an existing run of the pair), `platform`
  `posthog`, `period_from`/`period_to`, `recorded_by` (the requesting
  principal), `idempotency_key` (the operation key below), `report_ref` (the
  PostHog link) and `results`: `landing_views`, `cta_clicks`, `leads_saved`,
  `hypothesis` and `landing_version` (copied from the pair row, so the entry
  names what it measured without a join), `by_version` (at most 20 rows, each
  with the page's `version` and the pair's `landing_version`),
  `by_version_truncated`, `posthog_project`, `query` (the exact totals HogQL),
  `breakdown_query` and `read_at`. The table's `hypothesis` column stays empty
  for metrics rows (constraint `landing_creative_bundles_metrics_shape`).
- The input schema has no field for numbers, a query or a link. At propose the
  engine checks the pair, the run and the period and shows the query and the
  PostHog project in the preview; it reads nothing. At execution, after the
  grant and target recheck, it validates every value the table constrains, then
  queries PostHog (`https://eu.posthog.com/api/projects/<id>/query/`, HogQL),
  and only then dispatches and inserts. A PostHog failure refuses the execution
  with `internal_error` (401/403), `rate_limited` (429) or
  `temporarily_unavailable` (others, network, wrong columns, a totals answer
  that is not exactly one row, negative or non-integer counts); no response
  text or key reaches the caller, and nothing partial is stored.
- **Client isolation.** Each client has its own PostHog project: a
  configuration where two clients share `posthogProjectId` refuses to start.
  The queries also drop events whose `client_id` names another client; pages
  built before `client_id` existed send none, and in a project of one client
  those events are that client's.
- **Exact totals.** Two queries: the totals query counts every matching event
  without grouping or a limit (exactly one row, plus the number of versions);
  the breakdown query returns at most 20 versions by views and is display only.
  `by_version_truncated` is true when more versions exist.
- The totals query counts `landing_view`, `cta_click` and `lead_saved` events
  with `properties.pair_id = <pair_id>` (the page copies it from
  `utm_content`), `environment = production`, excluding `utm_source=qa`, from
  `from` 00:00 UTC up to the day after `to`; versions are `version`
  (catalogue pages: `landing_id`). Every inlined value matches a closed pattern
  first. Version values come from page events anyone can send, so a value
  outside `[A-Za-z0-9@._:/-]{1,120}` is reported as `other`.
- **Replay and idempotency.** Hub keeps idempotency keys per requester, so the
  stored key is `metrics:` + SHA-256 of tool, tenant, requester, client,
  company and the agent's key. It always fits the table format (any agent key
  of 8-256 characters is accepted). An entry under that key is returned as a
  replay only if requester, pair, period and run match; otherwise the
  execution is a `conflict` before any read or dispatch. Another requester's
  entry never matches.
- The hypothesis tools use the same scheme: `bundle.hypothesis.create` stores
  `hypothesis:<sha256>` and `bundle.hypothesis.update_status` stores
  `hypothesis_status:<sha256>` (tool, tenant, requester, client, company and
  the agent's key). A row under that key is a replay only for the same
  requester and content (create: key, statement, target metric, expected
  change; status: hypothesis and status); anything else is a `conflict` before
  dispatch. The same agent key from different requesters never collides. The
  unique key index spans every row kind, so the check before dispatch looks at
  rows of every kind: a derived key held by a row of another kind is a
  `conflict` too. Raw keys (`bundle.run.add` and the CLI) may not start with
  the engine prefixes `hypothesis:`, `hypothesis_status:` or `metrics:`; they
  are refused before an intent.
- Every execute path refuses a requester id longer than the table's 120
  characters before dispatch. `bundle.run.add` still stores the agent's key as
  is, so the run and hypothesis input schemas accept only the table format
  (`[A-Za-z0-9:_-]{8,120}`).
- The source link is `https://eu.posthog.com/project/<id>/sql?open_query=<query>`,
  so a person opens the same totals query in PostHog.
- `bundle.pairs.list` shows the latest metrics entry of each pair (by
  `recorded_at`, then `id`) as `metrics`.
- The hypothesis verdict stays a separate step (`bundle.hypothesis.update_status`).

Configuration: `config.bundles.metrics.readKeyFile` is the path of a PostHog
personal API key with `query:read` only (regular file, not a symlink, no group
or other permission bits; the engine refuses to start otherwise), and each
client's `posthogProjectId` is its PostHog project. A client without a project,
or an engine without `bundles.metrics`, answers `effect_disabled`.

The table needs
`supabase/migrations/20261219230000_landing_creative_bundles_metrics.sql` in
dmitry-v-ko/gxg_agents_v2 ([PR #404](https://github.com/dmitry-v-ko/gxg_agents_v2/pull/404), not applied) before the first entry can be written.

## Published landing links

`landing.published.search` reads the client's confirmed production index in the
engine. Call it with `client_ref` and `limit: 1` to get the latest public page, or
add `query` to filter by title, hypothesis, variant, campaign or URL. The call
returns public URLs and descriptive fields. Hub authorizes the tool call.
The engine uploads the generated HTML and assets directly to Vercel with its own
deployment credential. Requests for the published page and its assets go to
the client's site.

## Copying the manifest to the Hub

The Hub keeps a copy of this connector's manifest and schemas in GxG-hub at
`deploy/railway/manifests/landing/`. After a change is merged, copy
`gxg-manifest.yaml` there unchanged and copy every file it names into
`deploy/railway/manifests/landing/schemas/` byte for byte;
`test/mcp/contracts.test.mjs` validates this manifest against the Hub schema.
Grants and the approval policy of each new execute path are part of the same
Hub change and need the owner's approval (`widening-approved`).

Supabase table requests that carry the key refuse redirects.

Inputs: `client_ref` selects the client; the table's `company` is
`bundleCompany` from the client registry, or the client id. Integers only in
`results` (the transport rejects floats, EFF-05): pass decimals as strings.

Ports: the optional PostHog reader (`project`, `read`) is `posthogPairMetrics`
(`src/adapters/posthog/pair-metrics.mjs`); the store (`list`, `findPair`, `findHypothesis`, `insert`) is `supabaseBundleStore` (`src/adapters/bundles/supabase.mjs`)
or `MemoryBundleStore`. In `createEngine` set
`config.bundles = {supabaseUrl, serviceKeyName}`; the service key is read by
name and added to the redacted secret values.

# Persistent UTM requests

`landing.page.propose_publish@1.0.0` adds opt-in `operation: new|republish`,
`landing_id` (republish only) and optional `channel_context: {source?, medium?}`.
It still accepts the existing JSON hypothesis/variants/analytics contract.
No product field or new access policy is introduced. See the
[core contract](../core/README.md#persistent-landing-identity).

Composition supplies a `LandingIdentityStore` under the private publisher
directory's `identities/` subdirectory. Embedded servers without that port
continue to support legacy calls; identity-mode calls fail closed. Grants are
checked before lookup; records bind tenant, client, connection, requester and
configured base URL. A landing ID alone grants no access. Execution checks
the stored canonical args against the approved args before reading pins or
building, then retains the existing grant recheck, dispatch CAS and publisher
fence. Stored plans contain no identity assertion; each retry supplies the
fresh verified assertion to Hub. If Hub accepted a request but its response
was lost, the same key and exact stored args recover the same intent.

Identity-mode proposals add `revision_id` and `planned_utm_urls`; query-free
`planned_urls` remain the exact publisher path contract. These are plans.
Repeating the proposal after success additionally returns `live_utm_urls`
only when the publisher has a matching durable successful receipt, matching
retained inputs, the current production baseline and verified routes. Pending,
unknown, drifted or unverifiable publications have no live URLs. Hub's existing
execute/reconcile schemas are unchanged; poll effects status as before and
repeat the original proposal with the same key to retrieve confirmed links.
