# Product intake (M1.1): brief

Source: M1.1, §3.1–§3.3, A1 (intake part), A2, A8 (request/pins/restart part) and A10 in the unmerged PR34 sources at `75faff33` (`docs/intent.md`, `docs/requirements.md`, `docs/implementation-plan.md`). Those files are read, not copied. Base: `main` at `9b787970`. Criteria: [`criteria.md`](criteria.md).

## Goal

An application use case `prepareProductRequest` accepts a product-only request for one client, authorizes it before any protected read, reads the pinned product card through a new `ProductSource` port, and returns either an immutable pinned snapshot or a structured `needs_data` / validation failure, proven with a fake read adapter and synthetic fixtures only.

## Out of scope

- Content generation, section choice, rendering, design assessment, publish intent, Hub effects, UTM links (M2–M3).
- Full A1 and M5 acceptance, production readiness, the ten-minute live-publication claim.
- D1 allocation/encoding, D2 CTA catalogue and schema migration, D3 theme framework or pilot.
- Real Hub/storage/CRM/Telegram/email/PostHog/model adapters, real data or credentials, any production `ProductSource` transport.
- Durable production request storage. Only an in-memory `RequestStore` and its fake substitution are built (see defaults).
- New MCP tool, new Hub grant action or composition wiring in `src/app/engine.mjs` (see defaults).
- Changes to catalogue, renderer, Design C, closed client-profile schemas, `intake/` (catalogue block intake, unrelated despite the name), map, previews, thumbnails, PR34 docs, rules, CI, deploy.

## Critical parts

- **Cross-client authorization:** denied or unknown client is rejected before `ProductSource` is called.
- **Data isolation and non-disclosure:** a product that exists for another client, and a product that does not exist, return the same `not_found` code and message; no other client's IDs, versions or facts appear in any result or error.
- **Request-key isolation:** the idempotency scope is tenant + principal + client + key; the same key from another principal or client neither returns nor reveals the first record.
- **Immutable source binding:** the snapshot pins client, product, source version and checksum; a later upstream change never alters a stored snapshot; bytes changed under a pinned version are `conflict`.

## Existing implementation to reuse (do not duplicate)

| Seam | Where | Reuse |
| --- | --- | --- |
| Authorization | `src/adapters/hub/access.mjs` `HubAccess.resolve(identity, clientRef, action)` | Same deny semantics (`not_found` / `resource_forbidden`). The use case depends on an injected `authorize(identity, clientRef)` port shaped like it; tests use a fake. |
| Versioned source contract | `src/adapters/profile/profile-source.mjs` (`latest`/`get`, `pinnedChecksum`, error codes `not_found`, `conflict`, `invalid_input`, `temporarily_unavailable`) | `ProductSource` mirrors this contract: `latest({tenant, clientId, productId})`, `get({..., version, pinnedChecksum?})` returning `{card, version, checksum}`. |
| Canonical hashing | `src/core/canonical.mjs` `canonicalHash` | Request fingerprint and fake card checksums. |
| Errors | `src/core/errors.mjs` `CoreError` | Same codes; no new error class. |
| Fixture-adapter pattern | `test/profile/fixture-profile-source.mjs`, `fake-hub-storage.mjs` | Fake `ProductSource` lives under `test/`, records calls, is not importable by production. |
| Dependency scan | `test/support/production-scan.mjs` (acorn, roots include `src/core`, `src/app`) | Extend coverage with a new test for the new modules' imports. |

## Gaps (what is new)

1. No `ProductSource` port, product card shape, or product/client binding check anywhere in `src/`.
2. No application layer: `src/app/engine.mjs` is composition; orchestration sits in `src/mcp/publication.mjs`. M1.1 adds the first application use case beside it, without moving existing code.
3. No product-request state. Existing state (`FileReplayStore`, Vercel `PrivateState`, Hub `ApprovalServiceClient`) is single-purpose and not reusable as a request store without changing it; none is changed.
4. No required-facts or offer-consistency validation, no `needs_data` result shape.
5. No import-direction test for an application module.

## Proposed paths (builder ownership)

- `src/core/product-intake.mjs` — pure domain: request validation, binding check, required facts, offer consistency, fingerprint, snapshot freezing.
- `src/app/product-intake.mjs` — use case `prepareProductRequest(request, {identity, authorize, productSource, requestStore, clock})`, plus `createMemoryRequestStore()`.
- `test/product-intake/*.test.mjs`, `test/product-intake/fake-product-source.mjs`, `test/fixtures/product-intake/*.json` (synthetic clients `client-a`, `client-b`).

No other file changes are needed. If the builder finds one is, it asks the lead first.

## Defaults chosen and why

- **Request (minimal):** `{client_ref, product_ref, task, hypothesis: {key, statement}, offer: {summary, price?: {amount, currency}}, test_description, locale, idempotency_key, product_version?, product_checksum?}`. `product_checksum` requires `product_version` and is passed as the source port's `pinnedChecksum`. CTA/action selection is omitted because its catalogue is D2/M3; this is recorded, not invented. Free-text task/offer fields remain caller intent, never authoritative card facts; this stage cross-checks structured price and does not claim semantic validation of free-text offers.
- **Fake card (synthetic, not a storage schema):** `{client_id, product_id, version, name, locales[], description, capabilities[], offer_terms?: {price: {amount, currency}}}`. Required facts: `name`, `description`, at least one `capabilities` entry, `locales` containing the request locale, and `offer_terms.price` only when the request offer states a price. The real read contract is for Hub/storage owners (§3.2).
- **Results:** `{status: "ready", request_id, snapshot}` or `{status: "needs_data", request_id, needs_data: [{field, reason, source_ref, blocking}]}`; an offer price or currency that contradicts the card is a `needs_data` entry with `reason: "contradicts_source"` and `blocking: true` (one result shape for A2). A malformed request throws `CoreError invalid_input` before any read. None of these creates an intent or calls anything but the injected ports.
- **Pins:** snapshot = frozen `{tenant, client_id, product_id, product_version, product_checksum, card, request_fingerprint, prepared_at}`. Absent `product_version` resolves `latest` once and pins it.
- **Idempotency:** scope tenant + principal + client_ref + idempotency_key; fingerprint = `canonicalHash` of the request minus `idempotency_key`. Same scope + fingerprint returns the stored result without any `ProductSource` call; different fingerprint is `conflict`. A new key is a new revision.
- **Concurrency:** synchronous in-memory reservation shares one preparation across simultaneous identical requests; conflicting fingerprints fail without a second source read. Failed preparation releases the reservation so an authorized retry can proceed. Exact interfaces and threat controls are in [`product-intake.md`](../../docs/decisions/product-intake.md).
- **Authorization port, not `HubAccess` directly:** the action name for "prepare" needs Hub agreement (M0, §3.3). The use case calls `authorize(identity, client_ref)` and the fake decides; real wiring waits for that agreement. This keeps the use case free of Hub bundle formats (A10).
- **No MCP or composition change:** tool names and grants for `landing.request.prepare` are not agreed (§3.3); not needed to prove the criteria.
- **Durability:** in-memory store only. Restart coverage is limited to "a new use-case instance over the same store instance returns the same snapshot"; process restart, crash consistency and multi-host durability are explicitly **not** covered and are not claimed.
- **Errors:** denied, unknown client, unknown product and other-client product all surface as `not_found` with one fixed message, except a granted client lacking the action (`resource_forbidden`), matching `HubAccess`.

## Open for the lead (non-blocking)

- Whether the "prepare" grant reuses the existing `propose` action or needs a new Hub action. Default above avoids the choice.
