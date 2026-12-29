# Decision: M1.1 product intake boundary (ProductSource)

Status: the M1.1 [use case](../../src/app/product-intake.mjs), validation and tests are in the repository. The use case still has injected ports and an in-memory store. The running [MCP server](../../src/mcp/README.md) exposes publication of prepared variants. It has no product-intake tool.

Original decision, 2026-12-14. Base `main` at `9b787970`. Inputs: [`intent/product-intake/brief.md`](../../intent/product-intake/brief.md), [`criteria.md`](../../intent/product-intake/criteria.md), PR34 `75faff33` (M1.1, A2, A10; read only).

## Choice

| Option | Cost | Risk |
| --- | --- | --- |
| **A. Pure core + one use case with injected ports and an in-memory store with synchronous reservation (chosen)** | 2 source files, no new dependency, no wiring | Not durable across process restart (stated, not claimed) |
| B. Reuse a Hub state seam (`FileReplayStore`, `ApprovalServiceClient`) or wire MCP now | Changes single-purpose adapters and composition | Pulls `node:fs`/HTTP into the application layer (breaks AC-24) and needs the undecided Hub "prepare" action |

A wins: the criteria need no transport, and neither existing store fits without being changed. Reused as is: `canonicalHash`/`normalize` (`src/core/canonical.mjs`), `CoreError` (`src/core/errors.mjs`), `HubAccess.resolve` deny semantics (via an injected `authorize` port), the `ProfileSource` `latest`/`get`/`pinnedChecksum` contract shape, the acorn scan pattern.

## Interfaces

`prepareProductRequest(request, { identity, authorize, productSource, requestStore, clock })` in `src/app/product-intake.mjs`; `createMemoryRequestStore()` in the same file.

- **identity** `{tenant_id, principal}` (HubAccess shape). **authorize** `(identity, clientRef) => Promise<void>`, throws `CoreError` `not_found` / `resource_forbidden` / `temporarily_unavailable`. Real binding later is `(i, c) => hubAccess.resolve(i, c, ACTION)`; ACTION stays deferred (no new grant, not a blocker).
- **ProductSource** (JSDoc typedef in the app file): `latest({tenant, clientId, productId}) => Promise<number>`; `get({tenant, clientId, productId, version, pinnedChecksum?}) => Promise<{card, version, checksum}>`. Errors carry `code` in `not_found | conflict | invalid_input | temporarily_unavailable`.
- **Request** (closed object; unknown field anywhere = `invalid_input`): `client_ref`, `product_ref` (slug `^[a-z0-9]+(?:-[a-z0-9]+)*$`, ≤64); `idempotency_key` `^[A-Za-z0-9._:-]{1,128}$`; `locale` `^[a-z]{2}(-[A-Z]{2})?$`; `task`, `test_description`, `hypothesis.statement`, `offer.summary` strings 1–2000; `hypothesis.key` slug; `offer.price?` `{amount: safe integer ≥0 in minor units, currency: ^[A-Z]{3}$}`; `product_version?` safe integer ≥1; **`product_checksum?`** 64 lowercase hex, allowed only with `product_version`. Control characters U+0000–U+001F and U+007F are rejected in every string except `\n` in the four free-text fields.
- **Caller intent is not a product claim.** `task`, `hypothesis`, `offer.summary`, `test_description` are pinned only through `request_fingerprint` and the stored record; they are never parsed for meaning, never merged into `card`, and never validated against it. The only cross-check is the structured `offer.price` against `card.offer_terms.price`.
- **Card** (synthetic; closed): `client_id`, `product_id` (slug), `version` (int ≥1), `name` (string ≤200), `description` (string ≤5000), `capabilities` (≤50 strings ≤300), `locales` (≤20 locale strings), `offer_terms?: {price?: {amount, currency}}` as above; whole card ≤64 KiB canonical.
- **Checksum.** `product_checksum = canonicalHash(card)` over the whole card as returned. The engine always recomputes it; the source's reported `checksum` and, if given, the request `product_checksum` must both equal the recomputed value. The request field is passed to the port as `pinnedChecksum`.
- **Results.** `{status: "ready", request_id, snapshot}` with `snapshot = {tenant, client_id, product_id, product_version, product_checksum, card, request_fingerprint, prepared_at}`; or `{status: "needs_data", request_id, needs_data: [{field, reason: "missing"|"contradicts_source", source_ref: {client_id, product_id, product_version}, blocking: true}]}`. `request_id` = `randomUUID()` from `node:crypto`; `prepared_at` = `clock()` ISO string. Results are deep-frozen; `card` is the detached object tree produced by `normalize(card)`, so no reference into the source survives.
- **Fingerprint** = `canonicalHash(normalized request without idempotency_key)`. **Scope** = `canonicalHash([tenant_id, principal, client_ref, idempotency_key])` (array, so no delimiter injection).
- **RequestStore** `reserve(scope, fingerprint)` is synchronous and returns either `{owner: true, commit(result), release()}` or `{owner: false, fingerprint, settled: Promise<result>}`. One `Map` entry per scope, written in the same tick as the lookup.

## Order of operations (failure modes)

1. Validate identity and request → `invalid_input` (no port called).
2. `authorize` → passes through `not_found`/`resource_forbidden`/`temporarily_unavailable` with fixed messages; any other error → `temporarily_unavailable`. Runs on every call, **before the store is read** (AC-20).
3. `reserve`. Existing entry: different fingerprint → `conflict`; same → `await settled` (concurrent identical calls share one source read and one result; if it throws, waiters get the same code). Owner continues.
4. `latest` (only without `product_version`), then `get`. Port `not_found` and any `client_id`/`product_id`/`version` binding mismatch → `CoreError not_found` "Resource not found", no details. Port `conflict` → `conflict`; `temporarily_unavailable` → retryable; any other port error, including `invalid_input` → `temporarily_unavailable`. Source messages are never forwarded.
5. Card shape check (non-object, wrong type, unknown field, float, over-size) → `conflict` "Product source returned an unusable card". Binding is checked first, so a wrong-client card is always `not_found`.
6. Recompute checksum; mismatch with reported or requested checksum → `conflict`.
7. Required facts: empty `name`/`description`, empty `capabilities`, request locale not in `locales`, and stated price without `offer_terms.price` → `missing`; price amount or currency differs → `contradicts_source`. Any entry → `needs_data`, else `ready`.
8. `commit(result)` for `ready`/`needs_data`; on any throw in 4–6 → `release()` and nothing is stored (AC-14, AC-15). A new key re-reads `latest` and can pin a later revision; a stored record is never rewritten.

## Threats (critical parts)

| Asset | Entry | Abuse | Control |
| --- | --- | --- | --- |
| Other client's product data | `client_ref` | Read a client without grant, incl. from cache | `authorize` before store and source; fakes assert empty source log (AC-11/12/20) |
| Existence of other clients' products | `product_ref`, source response | Probe IDs; source returns wrong-client card | Uniform `not_found` + fixed message, binding check before shape/checksum, source messages dropped (AC-13/14) |
| Stored results | `idempotency_key` | Replay another principal's/client's key | Scope hash includes tenant, principal, client (AC-19) |
| Pinned snapshot | upstream change, caller mutation | Silent drift or tampering | Detached `normalize` copy, deep freeze, recomputed checksum, `pinnedChecksum` conflict (AC-2/15/16/21) |
| Store consistency | concurrent calls | Two reads / two results for one key | Synchronous `reserve`, shared `settled` promise, release on failure |
| Dependency direction | imports | Transport/secrets in app layer | AC-24 scan; ports injected |

## Builder ownership (allowed paths)

`src/core/product-intake.mjs` (validation, binding, facts, fingerprint/scope, deep freeze; imports only `./canonical.mjs`, `./errors.mjs`), `src/app/product-intake.mjs` (use case, port typedefs, memory store; imports `../core/*`, `node:crypto`), `test/product-intake/*.test.mjs`, `test/product-intake/fake-product-source.mjs` (two implementations: Map-backed and array-backed, both logging calls), `test/fixtures/product-intake/*.json`. Nothing else; `intent/` and this file stay with lead/architect.

Check commands (run `npm ci` first: this worktree has no `node_modules`; base run here showed `checks`/`intake` catalogue suites fail only on missing `css-tree`):
`node --test test/product-intake/*.test.mjs` and the regression set `node --test test/core/*.test.mjs test/profile/*.test.mjs test/mcp/*.test.mjs test/catalogue/map.test.mjs test/catalogue/checks.test.mjs test/catalogue/intake.test.mjs test/engine.test.mjs` (core/profile/mcp/map/thumbnail/engine passed on base: 255 pass, 1 skip).

## Test level per criterion

All `unit` = `node:test` on the use case with fakes, in `test/product-intake/`. AC-1–AC-23: unit (AC-4: assert fake call logs and port method sets; AC-16–AC-23 use one store instance; add one unit test with two concurrent identical calls → one `get`, equal results, and one concurrent different-fingerprint call → `conflict`). AC-24: scan unit test with acorn over the two modules' import graph and identifiers `fetch`/`process`. AC-25: unit, parameterised over both fakes. AC-26: `git diff --name-only 9b787970` check by reviewer. AC-27: regression command above. AC-28: manual.

## Criteria corrections (for lead/analyst)

1. **AC-21:** name the request field: "a new key requests `product_version: 2` with `product_checksum` equal to the stored checksum" (passed to the port as `pinnedChecksum`); add `product_checksum?` to the brief's request shape.
2. **AC-26:** add `docs/decisions/product-intake.md` to the allowed paths.
3. **AC-27:** replace "when `npm test` runs" with the bounded regression command above after `npm ci`; the full suite includes unrelated build/deploy/e2e tests.
4. **Optional new AC:** a malformed card (wrong field type or unknown field) → `conflict`, nothing stored, message contains no card field; and the concurrency case above.
5. **Brief "Durability":** unchanged; in-memory only, no restart, crash or multi-host claim.
