# Design: the landing engine as a publishing tool behind GxG Hub

> Architecture decision from December 10, 2026. For the active Compose deployment, profile directory and current human approval policy, see the [running setup](../runbooks/hermes-engine.md#running-setup). The [MCP adapter](../../src/mcp/README.md) and `gxg-manifest.yaml` document the implemented tool contract.

Status: **architecture agreed by the owner on 2026-12-10** with the changes in section 0. Docs only: no code, no file moves, no deployments.
Date: 2026-12-10. Base: engine `main` at `1d8e76f`; GxG Hub `origin/main` at `b788365`.
Intent: [`docs/intent.md`](../intent.md). Criteria: [`intent/landing-tool/criteria.md`](../../intent/landing-tool/criteria.md). Profile schema: [`docs/schemas/client-profile.v1.schema.json`](../schemas/client-profile.v1.schema.json). Block catalogue plan: [`docs/CATALOG-MIGRATION-PLAN.md`](../CATALOG-MIGRATION-PLAN.md) (committed here unchanged from the local copy of 2026-12-04).

Supersedes: [client-profiles-and-bundles.md](client-profiles-and-bundles.md) sections 2.1, 2.2, 2.4, 2.5, 3 and 6, and [meta-ad-creatives-design.md](meta-ad-creatives-design.md) as a plan for this repository.

## 0. Owner decisions (2026-12-10)

Agreed by voice with the architect on 2026-12-10 and confirmed to the coordinator.

| # | Decision | Where it changes this design |
| --- | --- | --- |
| D1 | GxG Hub is only access storage and routing. The engine is a separate module connected through Hub via MCP. | §2 |
| D2 | The client profile is **not** in the KB. It is one folder per client in the shared file storage ("S3"), defined by a written schema kept in this repo. Each version is a new immutable folder; fonts, logos and images sit next to `profile.json`. The engine reads it through Hub. Access for now: one check for the whole storage; per-folder access when a second client appears. | §2, §5, §9 |
| D3 | The block catalogue is built architecturally right, not by cutting the ReVerse template: our own block contract, sections taken through the intake procedure of `CATALOG-MIGRATION-PLAN.md` from fulldotdev/ui, Kairo and the other open-source sources discussed there. ReVerse is only a token set. Blocks are built with **Astro** (replaces the earlier recommendation of HTML partials). | §6, §8, §11 |
| D4 | The engine runs on the VPS `hermes-eu-01` (home repo `data/deployments.json`, place `vps-hermes-eu-01`), not on Railway. No Tailscale for now: pure MCP; the engine accepts only calls signed by Hub and rejects all others. | §2, §10, §11, AC-25 |
| D5 | Accepted as recommended: clients are resources in tenant `t-pilot` (Q2); publication is auto-approved with rate limits for granted clients, human approval for others (Q3); no PostHog Experiment object in v1, variant as an event property only (Q4); the local studio, CSV and CLI are deleted after the done check (Q5); the existing Vercel domain is used for the done check (Q7). | §2, §7, §11 |

## 1. What the engine is

The engine is a **tool**. An agent calls it through GxG Hub with a hypothesis, the texts it wants on the page and a reference to the current client. The engine assembles the page from pre-built blocks and layouts, applies the client's design tokens, embeds PostHog tracking with A/B labels, and publishes it. Its job ends when the landing is live and its events reach PostHog.

Out of scope: the agents, the ad campaign launch (a human manager does it), results analysis, ad creatives (a sibling service sharing profile and hypothesis), storing client profiles.

## 2. Place in GxG Hub

Hub sources (read at `b788365`): `intent.md`, `target-platform-v1`, `mcp-connector-contract-v1` (MCC), `effects-and-approval-v1` (EFF), `approval-policy-v1` (AP), `approval-service-v1` (AS), `resource-grants-v1` (GR), `security-v1` (SEC), `file-storage-v1` (proposal), ADR-0007, `docs/decisions/2026-12-09-system-direction-and-mvp1.md`.

**Layer (D1).** Hub holds identities, grants, policy and routing, and nothing else. The engine is a separate module: a connector-service in the sense of ADR-0007, with its own hexagon and an MCP inbound adapter that follows MCC v1 (manifest, typed tools, identity, grants, internal `execute`/`reconcile`). It is not an MCC-12 "upstream MCP" because publication needs exactly-once execution and reconcile, which MCC-12 does not give. It owns no hypothesis state and no outcome. On its outbound side it is also a **Hub client** with its own principal `agent:t-pilot:landing-engine`, to read client profiles from the file storage.

```text
agent ──MCP──> ContextForge (Railway) ──HTTPS + X-GxG-Identity JWS──> engine on hermes-eu-01
                                         landing.catalog.list (read), landing.page.propose_publish
engine ──POST /v1/intents (service JWT)──> Approval Service: auto_approve rule ──> Executor
Executor ──execute + execution token (EFF-17/18)──> engine ──> Astro build ──> Vercel deploy ──> PostHog EU
engine ──MCP as agent:t-pilot:landing-engine──> ContextForge ──> file storage: clients/<id>/v<N>/ (read)
agent ──effects.status(intent_id)──> Approval Service: succeeded (links = planned_urls from propose_publish)
```

**Publishing in the effect model.** Putting a page on the public internet is `external_effect` (EFF table). The agent-facing tool is only `landing.page.propose_publish` (MCC-07, EFF-02); `landing.page.execute` and `landing.page.reconcile` are internal and never registered in ContextForge. Per D5/Q3, `t-pilot`'s approval policy carries an `auto_approve` rule for this tool, limited to named requester agents and named client resources, with `max_per_hour`/`max_per_day`; a client without such a rule goes to a human (AP-01 default for `external_effect`). `auto_approve` exists today and runs in production for Hermes (`policies/pilot/approval/t-pilot.yaml`, rule `tg-propose-hermes-auto`). Adding the rule is a widening: the owner's `widening-approved` label.

**Authenticated and signed calls only (D4).** The engine has a public HTTPS endpoint on `hermes-eu-01` and no Tailscale. Every request except `GET /healthz` must carry a Hub credential checked by the engine itself; a request without one, or with an invalid one, gets 401 `unauthenticated` before any handler, profile read, credential load or provider call (AC-25). Per request kind (Hub SEC-03, SEC-04, SEC-24, AS "Контракт коннектора для Executor'а"):

| Request | Sent by | Credential the engine requires | Notes |
| --- | --- | --- | --- |
| MCP `initialize`, `notifications/initialized`, `ping`, `tools/list` | ContextForge gateway | **Gateway credential**: `Authorization: Bearer <HUB_GATEWAY_TOKEN>`, configured as the upstream gateway's auth in ContextForge, compared in constant time | Hub's identity plugin runs only on `tool_pre_invoke`, so these carry no `X-GxG-Identity` (SEC-03). They return only the static tool list; no data, no profile, no effect. (VERIFY on the stand: ContextForge sends the configured gateway auth on every upstream request) |
| MCP `tools/call` | ContextForge gateway | Gateway credential **and** a valid `X-GxG-Identity` JWS: EdDSA with known `kid` from Hub JWKS, `iss`, `aud` = `landing` (was `landing-engine` until 2026-12-19; Hub connector ids cannot contain hyphens), `tool` = `params.name`, `iat`/`exp` (`exp − iat ≤ 60 s`, 5 s skew), `ahs` = hash of the call's arguments, `sub` within `tenant_id`, `jti` not seen before (SEC-03) | Tenant and principal come only from this JWS (MCC-02) |
| MCP `resources/read`, `prompts/get`, any other method | — | Rejected | They never carry identity (SEC-03); the engine exposes neither |
| `POST /internal/v1/execute/landing.page.execute` | Executor | Executor service JWT (`Authorization: Bearer`, `typ: gxg-svc+jwt`, EdDSA, `aud` = `landing`, `exp ≤ 60 s`, SEC-24) **and** a valid `execution_token` in the [execute-request](https://github.com/dmitry-v-ko/GxG-hub/blob/main/schemas/execute-request.schema.json) body (EFF-18) | Returns [effect-result](https://github.com/dmitry-v-ko/GxG-hub/blob/main/schemas/effect-result.schema.json) |
| `POST /internal/v1/reconcile/landing.page.execute` | Executor | Executor service JWT only; body `{intent_id, execution_id, idempotency_key, provider_operation_id?}` (Hub sends no execution token on reconcile) | Returns [reconcile-result](https://github.com/dmitry-v-ko/GxG-hub/blob/main/schemas/reconcile-result.schema.json) |

All data access and every effect therefore need an Ed25519 signature made by Hub (identity JWS, service JWT, execution token); discovery needs the gateway credential. `execute`/`reconcile` are Hub-signed HTTPS calls, not MCP calls, because Hub's exactly-once path (dispatch CAS, provider idempotency, reconcile) is defined on them; the lead kept this path (Q9, §12) because it fits D4 "only Hub-signed calls".

**What Hub must provide, and whether it exists today:**

| # | Hub provides | Exists today? |
| --- | --- | --- |
| H1 | `auto_approve` policy rule with limits | Yes (AP-01, in production for Hermes) |
| H2 | Register a new MCC service: manifest, `platform.services[].tools` in the bundle (AS-26), ContextForge gateway, effect tools registered disabled until enabled (MCC-10, SEC-21) | Procedure exists (Telegram service) |
| H3 | `dispatch_timeout_s: 180` for `landing.page.propose_publish` (Astro build + Vercel deploy; AS-13 default is 60 s) | Field exists; value to set in the bundle |
| H4 | Connection `landing-pilot`, RID `landing:landing-pilot/client/<client_id>`, grants, engine principal in `policies/pilot/tenants/t-pilot.yaml` | Format exists (GR-01); entries are new |
| H5 | **Connector at a public URL outside Railway's private network.** This departs from Hub ADR-0003 and SEC-13 (nothing published to the internet; connectors only inside the internal network) and from Hub acceptance check AC-M14-04 (external port scan finds no open ports). The departure is accepted by owner decision D4 and must be recorded on the Hub side as an exception for this one service, with egress from ContextForge and the Executor to the engine's hostname allowed (SEC-15) and the gateway's upstream auth configured | **No**; a documented Hub exception and a stand check are needed |
| H6 | **Read access to client profiles in the shared file storage through Hub** (D2): read tools such as `files.objects.search` / `files.objects.get` of the file-storage proposal, with one grant for the engine principal on the whole storage space now | **No.** `file-storage-v1` is a proposal (owner chose its option 1 on 2026-12-10); it is not implemented. Its byte path uses a short-lived ticket over the tailnet, which D4 avoids for the engine: the engine and the storage share `hermes-eu-01`, so the data path must be defined for that host (VERIFY in T10) |

**Identity and tenant (D5/Q2).** Clients are resources inside `t-pilot`, not Hub tenants. The engine takes tenant and principal only from the verified identity (MCC-02). `client_ref` in the arguments is a lookup key, never authority (GR-01): the engine resolves it in its client registry for the verified tenant, builds the RID itself and checks the grant before reading the profile or any credential (MCC-03); an unknown or unauthorised client returns `not_found` (GR-17). Vercel and PostHog credentials are chosen by verified tenant + client from the engine's configuration, never from arguments (TEN-02).

## 3. Options considered

| Option | Cost | Risk |
| --- | --- | --- |
| **A. MCC connector-service with propose → auto-approve → execute (chosen)** | MCP adapter on the official TS SDK, intent client, signed `execute`/`reconcile` endpoints | Auto-approved public publication by a possibly prompt-injected agent; bounded by grants, limits, kill switch, escaping and allowlists (§10) |
| B. `write_reversible` direct tool (no intent) | No Executor path | Contradicts EFF ("публикация" is `external_effect`); no exactly-once, no kill switch |

## 4. Hexagon: core and ports

```text
inbound                                core (src/core)                    outbound
MCP adapter (src/mcp)          ──>  validate, plan, canonicalise,  ──>  ProfileSource  ── HubStorageProfileSource | FixtureProfileSource (tests)
  signature + identity check         render via Catalogue, assert    ──>  Catalogue      ── AstroCatalogue (catalogue/ in this repo)
  grants, intents client                                             ──>  Publisher      ── VercelPublisher | FakePublisher (tests)
  execute/reconcile (signed)                                         ──>  Analytics      ── PostHogTracking (embeds config, no API calls in v1)
                                                                     ──>  IntentStore    ── ApprovalServiceClient | FakeIntentStore (tests)
```

| Port | Methods | Errors it may raise |
| --- | --- | --- |
| `ProfileSource` | `latest({tenant, clientId}) → version`; `get({tenant, clientId, version}) → {profile, checksum, files(path) → bytes}` | `not_found`, `invalid_input` (schema), `conflict` (checksum differs from pinned), `temporarily_unavailable` |
| `Catalogue` | `list() → {version, layouts[], blocks[]}`; `build({page, tokens, assets}) → files` | `invalid_input` (page fails a catalogue check) |
| `Publisher` | `liveSet({clientId})`; `deploy({clientId, files, intentId}) → {deploymentId, urls}`; `findByIntent(intentId)`; `verify(urls)` | `temporarily_unavailable`, `rate_limited`, `outcome_unknown` |
| `Analytics` | `trackingConfig({clientId}) → {host, projectKey}` | `effect_disabled` if not configured |
| `IntentStore` | `create(intentCreate) → {intent_id, status}`; `dispatch(executionId)` (AS-12…14) | Hub codes as received |

## 5. Client profile in the shared file storage (D2)

**Layout** (one space for all clients; paths relative to it):

```text
clients/<client_id>/
  latest.json                 {"version": N}   the only mutable object; written by whoever publishes a new version
  v1/                         immutable once written
    profile.json              validates against docs/schemas/client-profile.v1.schema.json
    CHECKSUMS.sha256          SHA-256 of every file in the folder except itself
    fonts/<family>/*.woff2    only files the profile names; licence file next to them
    logo/*.svg
    images/*                  media referenced by profile.images[]
  v2/ …                       a change is always a new folder
```

**Rules.** A version folder is never modified; a change is a new `v<N+1>`. Paths in `profile.json` are relative to the version folder and cannot escape it (schema pattern). No secrets in a profile: the schema has `additionalProperties: false` and no credential fields; the Vercel project binding and PostHog key are engine configuration. The engine validates `profile.json` against the schema, every file against `CHECKSUMS.sha256`, and every SVG against the SVG rule in §10 before use. The profile holds no publishing target: the base URL and Vercel project are engine configuration.

**Read path.** At propose the engine resolves `latest.json` (unless the call pins a version), reads the folder through Hub (H6), validates it and pins `{profile_version, profile_checksum}` into the canonical args. `execute` re-reads exactly that version and refuses with `conflict` if the checksum differs, so the published page always matches the approved intent.

**Access (D2).** Now: one grant for `agent:t-pilot:landing-engine` to read the whole storage space that holds `clients/`. When a second client appears: per-folder grants `…/clients/<client_id>/` (a Hub change, not an engine change; the engine already checks the client grant on its own RID). Who writes profiles (the owner, or an agent via the storage's `propose` tools) is outside the engine.

**T10 contract gap (2026-12-10).** Hub `file-storage-v1` at `b788365` is still a proposal: Hub must define the exact input/output schemas of `files.objects.list`, `files.objects.search` and `files.objects.get`, the ticket HTTP request/response shape, and resolve §4.1's mandatory tailnet path (even on a shared host) versus owner decision D4. These remain open **Hub-side** items for the owner; this adapter does not grant a network exception. The engine-side adapter uses a [documented provisional normalization boundary](../../src/adapters/profile/README.md#hub-storage-boundary-provisional), an injected MCP client and ticket-byte reader, and a local fake; it introduces no production HTTP path or local-file fallback. AC-31 still needs the real stand after those items are settled.

## 6. Block catalogue (D3)

The catalogue follows [`CATALOG-MIGRATION-PLAN.md`](../CATALOG-MIGRATION-PLAN.md) and replaces the ReVerse template entirely.

- **Model:** page = theme + list of sections; section = type (what we say, one content schema per type) + variant (how it looks) + content + options. Theme = **tokens only**; ReVerse is one token set produced from its profile (`tokens` in the schema), never a template.
- **Our block contract:** primitives (`Section`, `Title`, `Cta`, `Media`, `Device`, `Card`, `Form`) read only token roles; a variant is a composition of primitives with a `manifest.json` (accepted media kinds, shown fields, options, source card); a type has `schema.ts`. Closed vocabulary: values outside tokens fail the check; no script inside a variant; output is static HTML with no React.
- **Sources:** every section enters through the intake procedure (card → breakdown → rebuild on our primitives → checks → owner review in the gallery) from fulldotdev/ui, Kairo and the other sources discussed in the plan (React/Vue components, DESIGN.md sets, shadcn themes). Licence status `allowed` / `rebuilt` / `unclear`; `unclear` never reaches production.
- **Build tool:** Astro (static output), run by the engine in `execute`. It is the first build-time dependency; controls in §10.
- **What the agent sees:** `landing.catalog.list` returns types, variants, accepted media kinds and content schemas generated from the same manifests that drive the checks.

## 7. MCP tool contract

Domain `landing`, names per MCC. Manifest `gxg-manifest.yaml`, `contract: gxg-mcp-connector/v1`.

| Tool | Class | Action | Resource | Published to agents |
| --- | --- | --- | --- | --- |
| `landing.catalog.list` | `read` | `read` | `landing:landing-pilot/client/<client_id>` | Yes |
| `landing.page.propose_publish` | `external_effect` | `propose` | `landing:landing-pilot/client/<client_id>` (`from_arg: client_ref`, `resolve: backend`) | Yes |
| `landing.page.execute` | internal | — | — | **No** (EFF-02) |
| `landing.page.reconcile` | internal | — | — | **No** |

Published tools have `limits.timeout_s ≤ 20` (MCC-08). `propose_publish` validates, checks the page against the catalogue manifests and creates the intent; it does not run Astro or call Vercel.

**`landing.catalog.list`** input `{client_ref}`; output `{catalogue_version, layouts[{id, sections_required, sections_optional}], types[{type, content_schema, variants[{id, media_kinds, options}]}]}`.

**`landing.page.propose_publish`** input:

```json
{
  "client_ref": "reverse",
  "profile_version": 1,
  "hypothesis": { "key": "ex-spend", "statement": "A finance assistant that tells you how much you spent on your ex" },
  "variants": [
    { "key": "a", "locale": "ru", "seo": { "title": "…", "description": "…" },
      "sections": [ { "type": "hero", "variant": "center", "content": { "title": "…", "description": "…", "buttons": [ { "label": "…", "action": "lead" } ], "media": { "image": "hero-phone" } } },
                    { "type": "lead", "variant": "form", "content": { "title": "…", "button": "…" } } ] },
    { "key": "b", "locale": "ru", "seo": { "…": "…" }, "sections": [ "…" ] }
  ],
  "analytics": { "ab": true },
  "utm_campaign": "ex-spend",
  "idempotency_key": "hyp:ex-spend:v1",
  "business_task_id": "optional"
}
```

Rules (`invalid_input`, nothing stored): slugs `^[a-z0-9]+(-[a-z0-9]+)*$` ≤ 40; 1–4 variants with unique keys; `analytics.ab = true` needs ≥ 2 variants; every type/variant exists and `content` validates against the type schema and the variant manifest (fields the variant does not show are an error, media kind must match, hero first, lead last, one `h1`); text is plain text within the schema's `maxLength`; media are profile image ids, not URLs; `locale` is well formed (`en`, `en-US`) and, when the profile sets `locales`, one of them (reverse sets none, owner decision 2026-12-23); `profile_version` optional (default: `latest.json`); no unknown fields. `client_ref`, `tenant_id`, `agent_id`, `approved` grant nothing.

**Canonical args and idempotency.** The engine pins `{profile_version, profile_checksum, catalogue_version}` into the args, canonicalises (JCS, NFC, Hub EFF-05 test vectors) and creates the intent with `idempotency_key` (EFF-08: same requester + key + hash → same intent; same key + different hash → `conflict`). Execute rebuilds deterministically from these pinned versions.

**Output:** `{intent_id, status: approved|pending_approval, landing_id: "reverse/ex-spend", planned_urls: {a: "<base_url>/h/ex-spend/a/", b: "<base_url>/h/ex-spend/b/"}, preview: {title, fields}}`. `planned_urls` are deterministic (base URL from the engine's Vercel binding + `/h/<hypothesis_key>/<variant_key>/`) and are exactly the URLs `execute` publishes; the engine refuses to deploy if they would differ. The agent keeps them from this response and treats them as live once `effects.status(intent_id)` reports `succeeded` (or `reconciled_succeeded`). Hub's effect result carries no URLs: `execute` returns `{operation_id: intent_id, status, effect_ref: <build_id>, reconciliation_required, provider_receipt_ref: <Vercel deployment id>}`.

**Errors:** MCC-05 only, as MCP tool errors `{code, message, retryable, details?}`: `unauthenticated` (no or invalid Hub signature), `invalid_input`, `not_found` (unknown or unauthorised client), `resource_forbidden` (read grant without propose), `conflict` (idempotency mismatch; profile checksum mismatch; hypothesis key live with different content), `effect_disabled` (kill switch, tool not enabled, Vercel/PostHog not configured for the client), `rate_limited` (`retry_after_s`), `temporarily_unavailable`, `outcome_unknown` (never retried, only reconcile), `internal_error`.

**Execute and reconcile.** `execute` follows EFF-18: verify the execution token and service JWT → recompute args hash vs `ahs` → check tool/connection/resource/tenant and the live `propose` grant → own limits (429 before dispatch) → `dispatch` CAS → read the pinned profile version → Astro build in a secret-free process (§10) → build gates → one Vercel deployment with `meta.gxg_intent_id = intent_id` → wait READY → verify every new and previously live URL answers 200 with tracking → effect-result `succeeded`. Errors before `dispatch` use AS-12 statuses (401 token, 409 dispatch refused, 422 hash mismatch, 423 kill switch, 429 own limit); any failure after `dispatch` is `outcome_unknown` with `reconciliation_required: true`. `reconcile` (service JWT only) looks up the deployment by `meta.gxg_intent_id` and returns reconcile-result `{intent_id, execution_id, finding, provider_operation_id}`: deployment READY and promoted → `executed`; no deployment for the intent → `not_executed`; otherwise (building, error state, API unreachable) → `unknown`, which Hub retries with backoff (T17) (VERIFY: Vercel `meta` filtering; fallback lists recent deployments).

## 8. Publication and the A/B model

**URLs.** One static site per client on its existing Vercel project and domain (D5/Q7; for ReVerse, the current `reverse-landing` project). The base URL comes only from the engine's per-client Vercel binding (org id, project id, production domain), never from the profile or the agent, so a profile cannot redirect publication. Each variant has its own path `/h/<hypothesis_key>/<variant_key>/`, so two variants of one hypothesis always have different URLs. The ad campaign splits traffic, not the page.

**Live set.** Vercel deploys whole sites. The live set (every live landing with `intent_id`, `build_id`, pinned versions) is kept **privately** in the engine's state directory on `hermes-eu-01`, never in the deployed site; the deployment carries only `meta.gxg_intent_id` and `meta.gxg_build_id`. `execute` merges the new landing, rebuilds the full site from the kept build inputs and deploys. Publishes for one client are serialised by a per-client lock; before deploying, the engine checks that production's `meta.gxg_build_id` equals the build it last recorded, otherwise it stops with `outcome` `failed_before_effect` and an alert (someone deployed outside the engine). Unpublishing is a later tool (`landing.page.propose_unpublish`).

**A/B and analytics (D5/Q4).** Variant as an event property on distinct URLs. `landing_view`, `cta_click`, `lead_submitted` carry `client_id`, `hypothesis_key`, `variant`, `landing_id`, `build_id`, `intent_id`, `ab`, the theme and section variants (catalogue plan rule "experiment is signed"), and UTM fields; PostHog EU host. No PostHog Experiment or feature flag in v1. Consent gating and the PII rules of [POSTHOG-ANALYTICS-PLAN.md](../POSTHOG-ANALYTICS-PLAN.md) stay (no email in events, UTM sanitising).

**Leads.** The form posts to the site's existing `/api/subscribe`, which forwards to `LEAD_WEBHOOK_URL` and never fakes success.

## 9. Today's code: keep, replace, delete

| Code | Decision |
| --- | --- |
| `src/engine.mjs` `escapeHTML`, `safeAsset`, `hash`, `EU_HOST` | Keep, move to `src/core/` (escaping also enforced inside Astro components by its default escaping) |
| `src/engine.mjs` `render`, CSV (`parseCSV`, `toCSV`, `FIELDS`, `validateRows`, `selectRows`), `src/build.mjs` | Replace: rendering by the Astro catalogue, input by the tool schema |
| `src/analytics.mjs`, `public/landing.js` | Keep, extend properties; build gate refuses untracked pages |
| `src/deploy.mjs`, `src/setup-vercel.mjs` | Keep → `VercelPublisher` (+ `meta`, live set, lock, verify) |
| `src/leads.mjs`, `src/subscribe.mjs` | Keep |
| `src/stats.mjs` | Keep as a developer check for the done check; not an agent tool |
| `clients/`, `src/profiles.mjs`, `clients/reverse/landings/styles/design-c-1/` | Delete after migration: profile moves to the storage (§5); the template is replaced by the catalogue, its values become the ReVerse token set |
| `src/server.mjs`, `studio/`, `src/cli.mjs`, `data/versions` CSV path | Delete after the done check (D5/Q5) |
| PR #8 (ad creatives), PR #12 (profiles T1) | Not continued here: creatives belong to the sibling service; profiles to the storage |

## 10. Threats (critical parts: publishing, secrets, trust boundary)

| Asset | Entry point | Abuse case | Control |
| --- | --- | --- | --- |
| Publication path | public endpoint on `hermes-eu-01` | Anyone on the internet calls the engine | Every request needs a Hub signature (identity JWS or execution token + service JWT); otherwise 401 before any work (AC-25); no unauthenticated route except `/healthz` |
| Publication path | direct `execute` call | Agent bypasses policy | `execute` not in ContextForge; PDP denies `*.execute`; execution token required (EFF-02, EFF-18) |
| Publication path | retries | Double deploy | Dispatch CAS; Vercel `meta.gxg_intent_id`; `outcome_unknown` only reconciled |
| Client's site | texts, SEO fields | Script injection | Plain text only; Astro escaping; schema `additionalProperties: false`; XSS test |
| Client's site | media | Tracking pixel, SSRF | Media only by profile image id from the pinned folder; no agent URLs |
| Client's site | SVG logo or image in the externally written profile folder | Stored XSS or external fetch through SVG | `ProfileSource` rejects any SVG containing `<script>`, `<foreignObject>`, any `on*` attribute, or any `href`, `xlink:href` or `url()` that is not a local `#fragment` (whole profile version refused, `invalid_input`); pages use SVG only through `<img>`, never inline (AC-32) |
| Public reputation | prompt-injected or wrong agent under `auto_approve` | Harmful or misleading text published without a human | Grants only for named agents and clients; `auto_approve` `max_per_hour`/`max_per_day` and propose quotas (AP-03, AP-05); Hub kill switch for the tool (SEC-21, EFF-18); audit by `intent_id`; removal via the later `landing.page.propose_unpublish` tool, until then by the owner on Vercel |
| Client's site | catalogue sources | Copied code with a bad licence or a script | Intake card with licence; `unclear` blocked from production; check rejects scripts and foreign imports |
| Another client | `client_ref` | Publish into a client without a grant | RID built by the engine; grant checked first; `not_found` |
| Other live landings | full-site deploy | Pages silently dropped | Live-set merge, lock, `build_id` precondition, post-deploy 200 check |
| Profile integrity | storage | Profile changed after approval | Immutable version folders; checksums; pinned checksum re-checked at execute |
| Secrets | Astro build, npm packages | Build-time code reads `VERCEL_TOKEN` or calls out | Dependencies installed once at deploy with `npm ci --ignore-scripts` from the committed lockfile (AC-34); each build runs as a separate OS user with an empty environment and no network (`unshare -n` or equivalent; VERIFY on the VPS kernel) and fails if it tries to connect (AC-33); only the deploy step holds the Vercel token (AC-30) |
| Secrets | output, tool results, logs | Token leaks | Build gate fails if any secret value appears; MCC-04/SEC-17 redaction; only the public PostHog capture key is embedded |
| Secrets on the host | `hermes-eu-01` root login | Anything running as root (Hermes, artifacts) reads the engine's tokens | Known risk accepted by the owner on 2026-12-04 for this host; engine runs as its own OS user with `0600` secret files; a restricted account is a later task |
| Visitor PII | events | Email in analytics | Existing rules: no email in events, UTM sanitising, consent gate |

**Secrets and configuration, names only.** `VERCEL_TOKEN`; `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` per client (configuration); `POSTHOG_PROJECT_KEY` (public capture key, per client); `POSTHOG_READ_KEY` (developer `stats` only); `LEAD_WEBHOOK_URL`, `LEAD_WEBHOOK_TOKEN` (Vercel env of the client site); `HUB_SERVICE_TOKEN` (engine → Approval Service, SEC-24); `HUB_AGENT_TOKEN` (ContextForge token of `agent:t-pilot:landing-engine`, SEC-02); `HUB_JWKS_URL`, `EXECUTOR_JWKS_URL` (public keys, configuration).

**Owner-provided accounts, keys and deploys.** Vercel token and the existing `reverse-landing` project (exists); PostHog EU project capture key (exists) and read key (not created); `LEAD_WEBHOOK_URL` receiver (not connected); SSH to `hermes-eu-01` (owner's key); a DNS name and TLS certificate for the engine's endpoint (zone `gxg-labs.com` at GoDaddy, access unverified); the shared file storage with the ReVerse profile (not built). **Production deploys:** the engine on `hermes-eu-01` (T11) and the first public publication on the existing Vercel domain (T13) each need the owner's yes.

## 11. Implementation tasks (ordered)

Each task is one pull request in this repository unless stated. "Owner" marks tasks that need owner-provided accounts, keys or a deploy.

| # | Scope | Allowed paths | Depends on | Done when |
| --- | --- | --- | --- | --- |
| T1 | Core: tool input schema, validation, URL plan, JCS canonicalisation + hash with Hub EFF-05 vectors, pure helpers moved from `engine.mjs` | `src/core/**`, `schemas/landing-publish.input.json`, `test/core/**`, `test/fixtures/**` | — | AC-4…AC-8 green |
| T2 | Catalogue core (plan stage 1): Astro project, token contract matching the profile schema, primitives, types `hero`, `faq`, `lead`, type schemas, variant manifests, theme/variant/page checks, `AstroCatalogue` port | `catalogue/**`, `src/adapters/catalogue/**`, `package.json`, `package-lock.json`, `test/catalogue/**` | T1 | AC-9, AC-26 green; every check has a failing-case test |
| T3 | Intake and gallery (plan stage 3): intake instruction and card format, browser checks (375/768/1280, axe, overflow), three sources through one procedure: a fulldotdev/ui block, Kairo, a React component | `catalogue/**`, `intake/**`, `docs/catalogue/**`, `test/catalogue/**` | T2 | AC-28 green; manual effort per source recorded; **stop point**: if a source forces primitive or type-schema rewrites, fix the model before T4 |
| T4 | Catalogue fill (plan stage 4): types for today's eight blocks, two strong variants each for `hero`, `features`, `lead`; ReVerse token set from its profile plus a second theme | `catalogue/**`, `intake/**`, `test/**` | T3 | AC-10, AC-27 green; **owner** accepts the gallery |
| T5 | Profile: `ProfileSource` port, schema validation with `docs/schemas/client-profile.v1.schema.json`, checksum and immutability checks, SVG sanitisation rule (§10), `FixtureProfileSource`; ReVerse profile v1 folder built from `clients/reverse` and design-c-1 values as a fixture and as an upload-ready folder | `src/adapters/profile/**`, `test/**`, `test/fixtures/profiles/**`, `docs/schemas/**` | T1 | AC-11, AC-29, AC-32 green |
| T6 | Analytics: event properties (hypothesis, variant, intent, build, theme, section variants), extended `assertTracking`, secret-value gate | `src/analytics.mjs`, `src/adapters/posthog/**`, `public/landing.js`, `test/**` | T2 | AC-12, AC-13, AC-19 green |
| T7 | Publisher: `VercelPublisher` (live set, lock, `meta.gxg_intent_id`, `findByIntent`, post-deploy verify), `FakePublisher`; secret-free build runner | `src/adapters/vercel/**`, `src/deploy.mjs`, `src/build-runner/**`, `test/**` | T1, T2 | AC-14…AC-16, AC-30, AC-33, AC-34 green with fake and recorded HTTP |
| T8 | MCP surface: official MCP TS SDK (Streamable HTTP), gateway credential and Hub signature verification on every route (§2 table), grants check, `catalog.list`, `propose_publish` → intent, signed `execute`/`reconcile`, `gxg-manifest.yaml`, `/healthz` `/readyz` | `src/mcp/**`, `gxg-manifest.yaml`, `schemas/**`, `package.json`, `package-lock.json`, `test/**` | T1–T7 | AC-1…AC-3, AC-17, AC-18, AC-20, AC-25 green; Hub `gxg-connector-check` passes |
| T9 | **Hub side (GxG-hub, Hub's own task):** register the service, bundle `dispatch_timeout_s: 180`, connection and RID, grants and engine principal in `t-pilot`, `auto_approve` rule with limits, public-URL connector exception and egress allowlist (H5) | GxG-hub only | T8 | Hub checks green; `gxg-policy diff` carries the **owner's** `widening-approved` label |
| T10 | **Storage (Hub/file-storage task + this repo):** file storage space with `clients/`, engine read grant on the whole space, data path on `hermes-eu-01` defined (H6); upload ReVerse v1; `HubStorageProfileSource` | this repo: `src/adapters/profile/**`, `test/**`; storage: its own repo | T5, T9, file storage built | AC-31 green on the stand; **owner** uploads or approves the ReVerse folder |
| T11 | Deploy the engine on `hermes-eu-01`: own OS user, systemd unit, TLS on a DNS name, secrets as `0600` files by name, Vercel and PostHog configuration for ReVerse | deploy docs and config in this repo (`deploy/**`, `docs/runbooks/**`); home repo `data/deployments.json` updated in the same task | T8, T9 | `/readyz` OK from ContextForge; an unsigned request from the internet gets 401; **owner** yes, SSH, DNS and keys |
| T12 | Migration cleanup before the done check: production code stops reading `clients/` | `src/**`, `test/**` | T10 | AC-21 (first half) clean; `npm test` green |
| T13 | Done check end to end on ReVerse: agent passes hypothesis + texts + `client_ref`, no human; first production publication on the existing Vercel domain | run + report in `docs/` | T4, T6, T10, T11, T12 | AC-22…AC-24 pass and are recorded; **owner** yes for the production publication |
| T14 | Delete studio, CSV, CLI, `clients/`, `src/profiles.mjs`, design-c-1 template (D5/Q5) | `src/**`, `studio/**`, `clients/**`, `data/**`, `test/**`, `README.md`, `package.json` | T13 | AC-21 (second half) clean; `npm test` green |

## 12. Questions for the owner

Q1, Q6 and Q8 were replaced by D2, D3 and D4; Q2, Q3, Q4, Q5 and Q7 were accepted (D5).

**Lead decisions (2026-12-10), recorded for the owner's review:**

- **Q9 → keep the Hub-signed `execute`/`reconcile` path** from the Executor rather than a pure-MCP upstream path (MCC-12). It fits D4 "only Hub-signed calls" and is the only path with exactly-once publication and reconcile.
- **Q10 → the engine only reads client profiles.** Writing new versions is outside the engine (the owner, or an agent through the storage's own approved tools).

No open owner questions remain in this design; Hub-side gaps are H5 and H6.

## 13. Remaining ambiguity

- H5 and H6 are changes on the Hub side; this design names them but does not design them.
- "S3 storage" in D2 is mapped to Hub's shared file storage proposal (`file-storage-v1`), whose bytes live on the `hermes-eu-01` disk behind a `BlobStore` port that can later be S3-compatible. If the owner meant a separate S3 bucket, only `HubStorageProfileSource` and H6 change; the folder layout and schema stay.
- Vercel `meta` filtering for reconcile is VERIFY.
- The local catalogue spike folders named in the plan's risks may be gone; T2 starts from the plan, not from them.
