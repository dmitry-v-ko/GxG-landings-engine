# Design: the landing engine as a publishing tool behind GxG Hub

Status: **proposal for the owner's architecture discussion**, not approved. Docs only: no code, no file moves, no deployments.
Date: 2026-12-10. Base: engine `main` at `1d8e76f`; GxG Hub `origin/main` at `b788365`.
Intent: [`docs/BRIEF.md`](../BRIEF.md). Criteria: [`intent/landing-tool/criteria.md`](../../intent/landing-tool/criteria.md).

Supersedes: [client-profiles-and-bundles.md](client-profiles-and-bundles.md) sections 2.1, 2.2, 2.4, 2.5, 3 and 6 (profiles and bundles now live outside the engine), and [meta-ad-creatives-design.md](meta-ad-creatives-design.md) as a plan for this repository (creatives become a sibling service).

## 1. What the engine is

The engine is a **tool**. An agent calls it through GxG Hub with a hypothesis, the texts it wants on the page and a reference to the current client. The engine assembles the page from pre-built blocks and layouts, applies the client's design tokens, embeds PostHog tracking with A/B labels, and publishes it. Its job ends when the landing is live and its events reach PostHog.

Owner decisions this design rests on (confirmed 2026-12-10):

1. The client profile (design tokens, tone of voice, audience) lives in a shared single source of truth outside the engine. The engine only reads it.
2. Meta ad creatives are a separate sibling service that shares the profile and the hypothesis. Not in this engine.
3. The engine's job ends at publication. Collecting results and judging the hypothesis are out of scope.
4. Agents call the engine through Hub as an MCP tool. The engine is hexagonal.

Out of scope: the agents, the ad campaign launch (a human manager does it), results analysis, ad creatives.

## 2. Place in GxG Hub

Hub sources (read at `b788365`): `intent.md`, `target-platform-v1`, `mcp-connector-contract-v1` (MCC), `effects-and-approval-v1` (EFF), `approval-policy-v1` (AP), `approval-service-v1` (AS), `resource-grants-v1` (GR), `security-v1` (SEC), `service-integration-v1`, ADR-0007, `docs/decisions/2026-12-09-system-direction-and-mvp1.md`.

**Layer.** The engine is a **connector-service** in the sense of ADR-0007: its own hexagon, with an MCP inbound adapter that follows MCC v1 in full (manifest, typed tools, identity, grants, internal `execute`/`reconcile`). It is not an MCC-12 "upstream MCP" because publication needs exactly-once execution and reconcile, which MCC-12 explicitly does not give. It is not a business service/orchestrator like Signals: it owns no long process, no outcome, no hypothesis state (Hub decision 2026-12-09 §4: "Движок лендингов — инструмент, который вызывают по запросу"). On its outbound side it is also a **Hub client** (like Signals) with its own principal, to read the client profile.

```text
agent ──MCP──> ContextForge ──(X-GxG-Identity, SEC-03)──> landing engine: landing.catalog.list (read)
                                                                         landing.page.propose_publish
                                                         engine ──POST /v1/intents──> Approval Service
                                                         Approval Service: policy rule auto_approve ──> Executor
Executor ──execute + execution token (EFF-17/18)──> engine ──> Vercel (deploy), static page ──> PostHog EU
engine ──MCP as agent:<tenant>:landing-engine──> ContextForge ──> KB service: client profile (read)
agent ──effects.status(intent_id)──> Approval Service: succeeded + {urls}
```

**Publishing in the effect model.** Putting a page on the public internet is `external_effect` (EFF table: "публикация"). So the agent-facing tool is only `landing.page.propose_publish` (MCC-07, EFF-02); `landing.page.execute` and `landing.page.reconcile` are internal and never registered in ContextForge. The done check needs no human, so Hub's tenant policy carries an `auto_approve` rule for this tool, limited to named requester agents and named client resources, with `max_per_hour`/`max_per_day` (AP-01 step 5; decision recorded as `policy:<rule_id>@<bundle_version>`, EFF-03). **This exists today:** `auto_approve` is implemented and in production for Hermes (`policies/pilot/approval/t-pilot.yaml`, rule `tg-propose-hermes-auto`; implementation plan, "Изменения от 2026-12-02"). Adding the rule is a widening and needs the owner's `widening-approved` label (AP lint, `gxg-policy diff`).

**What Hub must provide, and whether it exists today:**

| # | Hub provides | Exists today? |
| --- | --- | --- |
| H1 | `auto_approve` policy rule with limits | Yes (AP-01, in production for Hermes) |
| H2 | Register a new MCC service: manifest, `platform.services[].tools` in the bundle (AS-26), ContextForge gateway, effect tools registered disabled until enabled (MCC-10, SEC-21) | Yes, the procedure exists (Telegram service) |
| H3 | `dispatch_timeout_s` per tool larger than the 60 s default for a Vercel build+deploy (AS-13, AS-26) | Field exists; value 180 s must be set in the bundle |
| H4 | Grants for a new domain `landing` with RID `landing:<connection>/client/<client_id>` | Format exists (GR-01); the tenant file needs new connection, grants, engine principal |
| H5 | A principal `agent:<tenant>:landing-engine` that may read client profiles through the KB tool | Principal model exists (TEN-06); the KB read tool for profiles does **not** (H6) |
| H6 | **A documented read contract for a client profile** (design tokens, tone, audience, versioned) | **No.** Hub specs name no KB tool for it. The vendored KB schema has `kb.profiles` + `kb.profile_versions`, but with one active profile per workspace and a Markdown body: that is the company profile, not N client profiles with tokens. Owner question Q1 |
| H7 | Network placement: engine as a Railway service in the Hub project, private network only, reachable by ContextForge and Executor; no public domain for the engine itself (target-platform "Развёртывание") | Pattern exists; this service does not |

**Client profile: where it lives and how the engine reads it.** Following Hub decision 2026-12-09 §7 ("контекст компании" holds knowledge, hypotheses, offers; Hub holds no business data), the profile lives in the **KB** (company context), versioned, read through Hub. Recommended contract (to be added on the KB side, not here): read tool `kb.client_profile.get` (`read`, resource `kb:<connection>/collection/client-profiles`), input `{client_id, version?}`, output `{client_id, version, checksum, profile}` where `profile` validates against `client-profile.schema.json`, owned by the KB contract (the engine keeps a copy to validate what it reads). Until H6 exists, the engine runs against a `FixtureProfileSource` in tests only; production never reads profiles from this repository.

**Identity and tenant.** The engine accepts MCP calls only from ContextForge (SEC-04) and takes tenant and principal only from the verified `X-GxG-Identity` JWS (SEC-03, MCC-02). `client_ref` in the arguments is a lookup key, never authority (GR-01): the engine resolves it in its per-tenant client registry, builds the RID itself and checks the grant before reading the profile or any credential (MCC-03); an unknown or unauthorised client returns `not_found` (GR-17). Vercel and PostHog credentials are chosen by verified tenant + client from the engine's secret store (TEN-02), never from arguments. Recommendation on tenancy (Q2): clients are **resources** inside the operator's tenant (`t-pilot` today), not one Hub tenant per client.

## 3. Options considered

| Option | Cost | Risk |
| --- | --- | --- |
| **A. MCC connector-service with propose → auto-approve → execute (chosen)** | One MCP adapter on the official TS SDK, intent client, `execute`/`reconcile` endpoints | Auto-approved public publication by a possibly prompt-injected agent; bounded by grants, limits, kill switch, escaping and allowlists (section 9) |
| B. `write_reversible` direct tool (no intent) | Smaller: no Executor path | Contradicts EFF ("публикация" is `external_effect`); no exactly-once, no kill switch; Hub would reject the class at review |

A is chosen because it is the path Hub already runs in production for an auto-approved external effect, and the done check (no human) is met by policy, not by weakening the class.

## 4. Hexagon: core and ports

```text
                 inbound                                     outbound
MCP adapter (src/mcp) ──> core (src/core) ──> ProfileSource      ── HubKbProfileSource | FixtureProfileSource (tests)
  identity, grants         validate, plan,   ──> Catalogue        ── FileCatalogue (catalogue/ in this repo)
  intents client           canonicalise,     ──> Publisher        ── VercelPublisher | FakePublisher (tests)
  execute/reconcile        render, assert    ──> Analytics        ── PostHogTracking (embed config, no API calls in v1)
                                             ──> IntentStore      ── ApprovalServiceClient | FakeIntentStore (tests)
```

Core is pure and synchronous except through ports; it has no knowledge of MCP, Vercel or PostHog. Ports (JS interfaces, documented with JSDoc):

| Port | Methods | Errors it may raise |
| --- | --- | --- |
| `ProfileSource` | `get({tenant, clientId, version?}) → {clientId, version, checksum, profile}` | `not_found`, `temporarily_unavailable` |
| `Catalogue` | `list() → {version, layouts[], blocks[]}`; `block(type, variant)`, `layout(id)` | — (trusted local code) |
| `Publisher` | `liveSet({tenant, clientId})`; `deploy({tenant, clientId, files, intentId}) → {deploymentId, urls}`; `findByIntent(intentId) → deployment|null`; `verify(urls)` | `temporarily_unavailable`, `rate_limited`, `outcome_unknown` |
| `Analytics` | `trackingConfig({tenant, clientId}) → {host, projectKey}` | `effect_disabled` if not configured |
| `IntentStore` | `create(intentCreate) → {intent_id, status}`; `dispatch(executionId)` (AS-12…14) | Hub codes as received |

## 5. MCP tool contract

Domain `landing`, names per MCC `<domain>.<object>.<verb>`. Manifest `gxg-manifest.yaml`, `contract: gxg-mcp-connector/v1`.

| Tool | Class | Action | Resource | Published to agents |
| --- | --- | --- | --- | --- |
| `landing.catalog.list` | `read` | `read` | `landing:<conn>/client/<client_id>` | Yes |
| `landing.page.propose_publish` | `external_effect` | `propose` | `landing:<conn>/client/<client_id>` (`from_arg: client_ref`, `resolve: backend`) | Yes |
| `landing.page.execute` | internal | — | — | **No** (EFF-02) |
| `landing.page.reconcile` | internal | — | — | **No** |

Every published tool: `limits.timeout_s ≤ 20` (MCC-08). `propose_publish` only validates, renders in memory and creates the intent, so it fits; the deploy happens in `execute` with `dispatch_timeout_s: 180` (H3).

### 5.1 `landing.catalog.list` input / output

Input: `{ "client_ref": string }`. Output (`structuredContent`): `{ "catalogue_version": "1.0.0", "layouts": [{ "id", "blocks_required": [], "blocks_optional": [] }], "blocks": [{ "type", "variants": [], "content_schema": {JSON Schema} }] }`. Lets an agent know which texts each block takes.

### 5.2 `landing.page.propose_publish` input

```json
{
  "client_ref": "reverse",
  "hypothesis": { "key": "ex-spend", "statement": "A finance assistant that tells you how much you spent on your ex" },
  "variants": [
    { "key": "a", "layout": "classic-1", "locale": "ru",
      "seo": { "title": "…", "description": "…" },
      "blocks": [ { "type": "hero", "variant": "center", "content": { "title": "…", "lead": "…", "cta": "…" } },
                  { "type": "lead", "variant": "form", "content": { "title": "…", "button": "…" } } ] },
    { "key": "b", "layout": "classic-1", "locale": "ru", "seo": { … }, "blocks": [ … ] }
  ],
  "analytics": { "ab": true },
  "utm_campaign": "ex-spend",
  "idempotency_key": "hyp:ex-spend:v1",
  "business_task_id": "optional string"
}
```

Rules (all `invalid_input` on failure, nothing stored): `hypothesis.key` and `variants[].key` match `^[a-z0-9]+(-[a-z0-9]+)*$`, ≤ 40 chars; 1–4 variants, keys unique; `analytics.ab = true` requires ≥ 2 variants; every block type/variant/layout exists in the catalogue and `content` validates against the block's schema; text fields are plain text (no HTML), each ≤ the block's `maxLength`; media URLs are `https:` on the profile's allowlisted hosts (SEC-15); `locale` is one of the profile's locales; no unknown fields (`additionalProperties: false`). `client_ref`, `tenant_id`, `agent_id`, `approved` grant nothing (MCC-02).

### 5.3 Canonical args, idempotency, output

At propose the engine reads the profile, pins `{profile_version, profile_checksum, catalogue_version}` into the canonical args, canonicalises (JCS, NFC, EFF-05 test vectors) and creates the intent with `idempotency_key` (EFF-08: same requester + same key + same hash → same intent; same key + different hash → `conflict`). The page set at execute is rebuilt from exactly these pinned versions, so the build is deterministic and the intent hash covers what is published.

Output (`structuredContent`):

```json
{ "intent_id": "…", "status": "approved | pending_approval",
  "landing_id": "reverse/ex-spend",
  "planned_urls": { "a": "https://<client site>/h/ex-spend/a/", "b": "https://<client site>/h/ex-spend/b/" },
  "preview": { "title": "Publish 2 landing variants for re:verse", "fields": { "hypothesis": "…", "urls": "…", "profile_version": 3 } } }
```

`effects.status(intent_id)` (Hub) returns the execution result per [effect-result.schema.json](https://github.com/dmitry-v-ko/GxG-hub/blob/main/schemas/effect-result.schema.json): `outcome: succeeded`, `receipt: { deployment_id, urls: {a, b}, build_id }`.

### 5.4 Errors

MCC-05 vocabulary only, as MCP tool errors with `{code, message, retryable, details?}`: `invalid_input` (schema, catalogue, length, URL host, ab with one variant), `not_found` (unknown or unauthorised client), `resource_forbidden` (read grant without propose), `conflict` (idempotency key reused with different args; hypothesis key already live with different content and no `replace`), `effect_disabled` (kill switch, tool not enabled, PostHog or Vercel not configured for this client), `rate_limited` (Hub quotas, Vercel limits; `retry_after_s`), `temporarily_unavailable` (profile source or Vercel down before any request), `outcome_unknown` (deploy request sent, result unknown: never retried, only `reconcile`), `internal_error`.

### 5.5 Execute and reconcile

`execute` follows EFF-18 in order: verify token (`kid`, `iss = gxg-executor`, `aud = landing-engine`, `exp`, `jti` cache) → recompute args hash vs `ahs` → check tool/connection/resource/tenant and the live `propose` grant → own limits (429 before dispatch, AS-12a) → `dispatch` CAS → one Vercel deployment with `meta.gxg_intent_id = intent_id` (provider idempotency key = `intent_id`, EFF-18.5) → wait READY → verify every URL answers 200 and carries the tracking attributes → result. `reconcile` looks up a deployment by `meta.gxg_intent_id`: found and READY → `succeeded`; none → `failed_before_effect`; otherwise `outcome_unknown` stays. (VERIFY: Vercel's deployment list filter by `meta`; fallback is listing the project's recent deployments and matching `meta`.)

## 6. Publication and the A/B model

**URLs.** One static site per client, at the client's landing domain from the profile (`publishing.base_url`). Each variant gets its own path `/h/<hypothesis_key>/<variant_key>/`; two variants of one hypothesis therefore always have distinct URLs. The human manager points each ad at one URL; the split between variants is done by the ad campaign, not by the page.

**Live set.** Vercel deploys whole sites, and today's deploy replaces the whole set. The engine therefore keeps the live set: `liveSet()` reads `/_landings.json` (manifest of every live landing with `intent_id`, `build_id`, versions) from the current production deployment; `execute` merges the new landing into it, builds the full site and deploys. Publishes for one client are serialised by a per-client lock in the single engine instance; before promoting, the engine checks that production still has the `build_id` it merged from, else it rebuilds (no lost update). After deploy every previously live URL must still answer 200 (no silent removal). Unpublishing is a later tool (`landing.page.propose_unpublish`), not in v1.

**A/B and analytics.** Option chosen: **variant as an event property** on distinct URLs. Every event (`landing_view`, `cta_click`, `lead_submitted`) carries `client_id`, `hypothesis_key`, `variant`, `landing_id`, `build_id`, `intent_id`, UTM fields, and `ab: true|false`; PostHog EU host. Rejected: a PostHog feature flag/experiment that splits one URL client-side, because it needs one shared URL (contradicts the done check), adds flicker and JavaScript before first paint, and its exposure event is not under our control. Creating a PostHog Experiment object is not needed to record events and is left out (Q4). Consent gating and the PII rules of [POSTHOG-ANALYTICS-PLAN.md](../POSTHOG-ANALYTICS-PLAN.md) stay unchanged (no email in events, UTM sanitising, EU host).

**Leads.** The lead form posts to the site's existing `/api/subscribe` function, which forwards to `LEAD_WEBHOOK_URL` and never fakes success; unchanged from today.

## 7. Today's code: keep, replace, delete

| Code | Decision | Why |
| --- | --- | --- |
| `src/engine.mjs` `escapeHTML`, `safeAsset`, `render`, `hash`, `EU_HOST` | **Keep**, move into `src/core/` | Escaping and URL rules are the XSS controls |
| `src/engine.mjs` CSV (`parseCSV`, `toCSV`, `FIELDS`, `validateRows`, `selectRows`) | **Replace** by the tool input schema | Agents send JSON, not a table |
| `src/analytics.mjs` (`inspectTracking`, `assertTracking`, key resolution) | **Keep**, extend with hypothesis/variant properties | It is the build gate that refuses untracked pages |
| `public/landing.js` | **Keep**, extend properties | Same events, consent and PII rules |
| `src/deploy.mjs`, `src/setup-vercel.mjs` | **Keep → `VercelPublisher`**, add `meta`, live set, lock, verify | Org/project pinning and wait-for-ready already work |
| `src/build.mjs` | **Replace** by core `plan` + `render` + publisher packaging | Built around CSV and one global template |
| `src/leads.mjs`, `src/subscribe.mjs` | **Keep** | Lead path on the published site |
| `src/stats.mjs` | **Keep as a developer check** (used by the done check to see `landing_view`); not an agent tool | Results analysis is out of scope for the tool |
| `src/profiles.mjs`, `clients/` | **Delete** after migration (task T8) | Profiles live outside the engine (decision 1) |
| `clients/reverse/landings/styles/design-c-1/` template + CSS + assets | **Replace** by the catalogue: split into blocks + one layout; colours/fonts become tokens | Pre-built blocks and layouts, per intent |
| `src/server.mjs`, `studio/`, `src/cli.mjs` | **Delete** after the MCP tool passes the done check (Q5) | A local human editor is not the product; agents are the callers |
| PR #8 (ad creatives) | Not merged here; belongs to the sibling creatives service | Decision 2 |

The catalogue model follows the untracked `docs/CATALOG-MIGRATION-PLAN.md` (theme = tokens only; section = type + variant + content schema), but **without** Astro or any page-time framework: blocks are HTML partials rendered by the existing zero-dependency renderer (Q6). The only new runtime dependency is the official MCP TypeScript SDK (`@modelcontextprotocol/sdk`), forced by MCC's Streamable HTTP transport and named by Hub's `mcp-toolkit-v1` for TS/JS services.

## 8. Migration from `clients/` in this repository

1. Write `schemas/client-profile.schema.json` from `clients/_template/` and `clients/reverse/profile.json` (fields: `client_id`, `display_name`, `locales`, `tone_of_voice`, `audience`, `tokens` {colour roles, font families + HTTPS font URLs + licence id, radius, spacing}, `logo` URLs, `asset_hosts`, `publishing` {`base_url`}, `analytics` {`posthog_project`: name only}; no secrets, no credential values).
2. Produce the ReVerse profile instance from `clients/reverse/` and the design-c-1 CSS values; fonts and images go to HTTPS URLs on an allowlisted host (the existing public Vercel site serves them today).
3. Load it into the KB once the KB contract exists (H6, a KB/Hub task, not this repo).
4. Switch production `ProfileSource` to `HubKbProfileSource`; keep `FixtureProfileSource` with a copy under `test/fixtures/` only.
5. Delete `clients/`, `src/profiles.mjs`, `CLIENT_PROFILES_DIR`. `scan` criterion: no production code path reads `clients/`.

## 9. Threats (critical parts: publishing, secrets, trust boundary)

| Asset | Entry point | Abuse case | Control |
| --- | --- | --- | --- |
| Client's public site | `propose_publish` texts | Script injection via texts or SEO fields | All agent text escaped; blocks are trusted code; no HTML input; schema `additionalProperties: false`; test with XSS payloads |
| Client's public site | media URLs | Tracking pixel / SSRF / `javascript:` | `https:` only, profile `asset_hosts` allowlist, no private addresses (SEC-15) |
| Another client's site | `client_ref` | Agent publishes into a client it has no grant for | RID built by engine, grant checked before profile/credentials, `not_found` (GR-01, GR-17) |
| Other live landings | `execute` | Full-site deploy drops pages | Live-set merge, per-client lock, build_id precondition, post-deploy 200 check |
| Publication path | direct call to `execute` | Agent bypasses policy | `execute` not in ContextForge; PDP denies `*.execute`; execution token required (EFF-02, EFF-18) |
| Publication path | retries | Double deploy | Hub dispatch CAS; Vercel `meta.gxg_intent_id`; `outcome_unknown` never retried, only reconcile |
| Public reputation | prompt-injected agent | Misleading claims published without a human | Grant limited to named agents and clients; `auto_approve` `max_per_hour`/`max_per_day`; Hub kill switch; audit; Q3 |
| Secrets | build output, tool results, logs | Token leaks into HTML or responses | Secrets only by name from the secret store; build gate fails if any secret value appears in output; MCC-04/SEC-17 redaction; only the public PostHog capture key is embedded |
| Engine credentials | tenant crossing | Wrong Vercel project used | Credentials chosen by verified tenant + client config; `VERCEL_ORG_ID`/`VERCEL_PROJECT_ID` pinning kept |
| Visitor PII | events | Email or PII in analytics | Existing rules: no email in events, UTM sanitising, consent gate |

**Secrets and configuration, names only.** `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` (per client, via the engine's client config), `POSTHOG_PROJECT_KEY` (public capture key, per client), `POSTHOG_READ_KEY` (developer `stats` only), `LEAD_WEBHOOK_URL`, `LEAD_WEBHOOK_TOKEN` (Vercel project env of the client site), the engine's Hub service credential for `POST /v1/intents` and dispatch (SEC-24), the engine's ContextForge agent token for `agent:<tenant>:landing-engine` (SEC-02), the Hub identity and executor JWKS URLs (public keys, config).

**Owner-provided accounts and keys:** Vercel team + one project per client and its token (exists for ReVerse: `reverse-landing`); PostHog EU project and capture key (exists: project "Default project", Reverse org; read key not created yet); `LEAD_WEBHOOK_URL` receiver (not connected); the engine's Railway service in the Hub project. **Production deploy to a public domain** happens in T10 (first real publication) and needs the owner's yes and the client's domain if not `*.vercel.app`.

## 10. Implementation tasks (ordered)

Each task is one pull request in this repository unless stated. "Allowed paths" are the builder's limits.

| # | Scope | Allowed paths | Depends on | Done when |
| --- | --- | --- | --- | --- |
| T1 | Core: input schema, validation, URL plan, JCS canonicalisation + hash (Hub EFF-05 vectors as fixture), pure functions moved from `engine.mjs` | `src/core/**`, `schemas/landing-publish.input.json`, `test/core/**`, `test/fixtures/**` | — | AC-4, AC-5, AC-6, AC-7, AC-8 green |
| T2 | Catalogue: split design-c-1 into blocks + layout `classic-1`; tokens as CSS variables; `Catalogue` port + `FileCatalogue`; render with tokens | `catalogue/**`, `src/core/render*.mjs`, `src/adapters/catalogue/**`, `test/**` | T1 | AC-9, AC-10 green; byte-identity of ReVerse page within the documented diff |
| T3 | Profile: `schemas/client-profile.schema.json`, `ProfileSource` port, `FixtureProfileSource` (tests), ReVerse instance as fixture | `schemas/**`, `src/adapters/profile/**`, `test/**` | T1 | AC-11 green |
| T4 | Analytics: event properties (hypothesis, variant, intent, build), `assertTracking` extended, secret-value gate | `src/adapters/posthog/**`, `src/analytics.mjs`, `public/landing.js`, `test/**` | T2 | AC-12, AC-13, AC-19 green |
| T5 | Publisher: `VercelPublisher` with live set, lock, `meta.gxg_intent_id`, `findByIntent`, post-deploy verify; `FakePublisher` | `src/adapters/vercel/**`, `src/deploy.mjs`, `test/**` | T1 | AC-14, AC-15, AC-16 green (fake + recorded HTTP) |
| T6 | MCP surface: official TS SDK over Streamable HTTP, identity verification, grants check, `catalog.list`, `propose_publish` → intent, `execute`/`reconcile` endpoints, `gxg-manifest.yaml`, health | `src/mcp/**`, `gxg-manifest.yaml`, `schemas/**`, `package.json`, `test/**` | T1–T5 | AC-1, AC-2, AC-3, AC-17, AC-18, AC-20 green; Hub `gxg-connector-check` passes |
| T7 | **Hub side (GxG-hub repo, Hub's own task)**: service registry entry, bundle `dispatch_timeout_s: 180`, connection `landing-*`, grants, engine principal, `auto_approve` rule with limits, KB profile read contract (H6) | GxG-hub only | T6, Q1–Q3 answered | Hub CI + `gxg-policy diff` with owner `widening-approved` |
| T8 | Migration: ReVerse profile into KB; `HubKbProfileSource`; delete `clients/`, `src/profiles.mjs`; delete studio/CLI/CSV after Q5 | `src/**`, `clients/**` (delete), `studio/**` (delete), `test/**`, `README.md` | T3, T7 | AC-21 scan clean; `npm test` green |
| T9 | Deploy engine service to Railway in the Hub project, private network, secrets by name | deploy config only; **owner yes required** | T6, T7 | `/readyz` OK from ContextForge; tool visible only to granted agents |
| T10 | Done check end to end on ReVerse: agent passes hypothesis + texts + client ref, no human; **first production publication to a public domain, owner yes required** | none (run + report in `docs/`) | T8, T9 | AC-22, AC-23, AC-24 pass and are recorded |

## 11. Questions for the owner

| # | Question | Recommended | Why |
| --- | --- | --- | --- |
| Q1 | Where exactly does the client profile live? | **KB, as a versioned collection `client-profiles` read by a new KB tool `kb.client_profile.get`** | Hub decision 2026-12-09 §7 puts company context in the KB; the KB already has grants by collection and versioned profiles; a new store would duplicate it. Alternative: a small profile service, only if the KB team declines |
| Q2 | Is each client a Hub tenant, or a resource inside your tenant? | **Resource inside `t-pilot`** (`landing:<conn>/client/<id>`) | Clients do not log into Hub; one approver (you) for all; per-client grants and limits already give isolation. Move a client to its own tenant only when it gets its own people or credentials |
| Q3 | Auto-approve every publication, or a human for the first publication of each new client? | **Auto-approve with limits (e.g. 10/hour, 30/day per agent) for clients you have granted; human approval for any client without a rule** | Meets the done check, keeps the default (human) for new clients, uses Hub's existing mechanism |
| Q4 | Create a PostHog Experiment object per hypothesis? | **No, property-based variants only in v1** | Distinct URLs are split by the ad campaign; events already carry `hypothesis_key` and `variant`; analysis is out of scope |
| Q5 | Delete the local studio, CSV and CLI once the tool works? | **Yes, after the done check passes** | Agents are the callers; two input paths double the code to secure |
| Q6 | Blocks as HTML partials with the current zero-dependency renderer, or Astro as in the catalogue plan? | **HTML partials, no Astro** | No new build toolchain on the server; output stays plain static HTML; Astro can come later if blocks need components |
| Q7 | Public domain for ReVerse landings | **Keep the existing Vercel project's domain for the done check; add a custom domain later** | No DNS work blocks the first result |
| Q8 | Where does the engine run? | **Railway service in the Hub project, private network only** | Same network as ContextForge and Executor, no public endpoint (SEC-13) |

## 12. Remaining ambiguity

- H6 (KB profile contract) is not designed here; T3 and T8 depend on its final field names. The engine's copy of the schema follows whatever the KB contract defines.
- Vercel `meta` filtering for reconcile is marked VERIFY.
- PR #12 (brief and criteria for client profiles T1) is open and is superseded by this design; closing it is the owner's call.
