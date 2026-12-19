# Product intake (M1.1): acceptance criteria

Source: [`brief.md`](brief.md). `test` = automated in `npm test` with the fake `ProductSource`, fake `authorize` and in-memory `RequestStore`; `scan` = static check in `npm test`. Fixtures: synthetic `client-a` with product `prod-a1` (versions 1 and 2) and `client-b` with product `prod-b1`. Every fake records its calls.

## Complete request

- AC-1 [test]: Given principal `agent-1` authorized for `client-a` and a complete request for `prod-a1` without `product_version`, when `prepareProductRequest` runs, then it returns `status: "ready"` with a snapshot whose `client_id` is `client-a`, `product_id` is `prod-a1`, `product_version` is 2, `product_checksum` equals the fake's checksum for version 2, and `request_fingerprint` is a 64-character lowercase hex string.
- AC-2 [test]: Given the AC-1 result, when a test tries to assign a field of the snapshot or of its nested `card`, then the assignment throws in strict mode and the stored snapshot is unchanged.
- AC-3 [test]: Given a complete request with `product_version: 1`, when it is prepared, then the snapshot pins version 1 and its checksum, and the fake log shows no `latest` call.
- AC-4 [test]: Given any prepare call in AC-1 to AC-17, when it finishes, then the fakes log only `authorize`, `ProductSource.latest/get` and `RequestStore` calls, and no intent, publish, generation or write method exists on any port passed in.

## Missing and invalid data

- AC-5 [test]: Given card version where `description` is empty and `capabilities` is `[]`, when a request for it is prepared, then the result is `status: "needs_data"` with exactly two entries, each `{field, reason: "missing", source_ref, blocking: true}`, for `description` and `capabilities`, and no snapshot is returned.
- AC-6 [test]: Given a request with locale `de` and a card whose `locales` is `["en", "ru"]`, when it is prepared, then the result is `needs_data` with one blocking entry for `locales`.
- AC-7 [test]: Given a request whose offer states price 49 EUR and a card with no `offer_terms.price`, when it is prepared, then the result is `needs_data` with a blocking `missing` entry for `offer_terms.price`; given the same card and an offer with no price, then the result is `ready`.
- AC-8 [test]: Given a card whose offer price is 49 EUR and a request offer of 39 EUR (and separately 49 USD), when each is prepared, then each result is `needs_data` with one blocking entry `reason: "contradicts_source"` for `offer_terms.price`, and the snapshot text contains no 39 or USD claim.
- AC-9 [test]: Given requests that miss `product_ref`, miss `idempotency_key`, contain an unknown top-level field, or contain a U+0007 control character, when each is prepared, then each throws `CoreError` with code `invalid_input`, and the fake log shows no `authorize` and no `ProductSource` call.
- AC-10 [test]: Given `needs_data` entries from AC-5 to AC-8, when they are serialized, then each `source_ref` names only `client-a`, `prod-a1` and the pinned version, and no entry contains another client's ID, any secret-like field name or the card's full text.

## Wrong client, source mismatch and non-disclosure

- AC-11 [test]: Given `authorize` denies `agent-1` for `client-b`, when a request with `client_ref: "client-b"` is prepared, then it throws `not_found` and the `ProductSource` call log is empty.
- AC-12 [test]: Given `authorize` returns `resource_forbidden` for a granted client without the action, when a request is prepared, then it throws `resource_forbidden` and the `ProductSource` call log is empty.
- AC-13 [test]: Given `agent-1` authorized for `client-a`, when it requests `product_ref: "prod-b1"` (exists only under `client-b`) and separately `product_ref: "prod-zz"` (exists nowhere), then both throw `not_found` with identical code, message and details, and neither error nor any stored record contains `client-b`, `prod-b1`'s version or checksum.
- AC-14 [test]: Given the fake `ProductSource` returns, for a `client-a` query, a card whose `client_id` is `client-b` or whose `product_id` differs from the request, when it is prepared, then it throws `not_found` with the AC-13 message, nothing is stored, and the error contains no field of that card.
- AC-15 [test]: Given the fake returns a card whose recomputed checksum differs from the checksum it reports for that version, when it is prepared, then it throws `conflict` and nothing is stored.

## Idempotency, retries and immutable pins

- AC-16 [test]: Given a `ready` result for key `k1`, when the fake's version 2 card is then changed upstream (new `latest` 3 and different bytes) and the identical request with `k1` is prepared again, then the result deep-equals the first, including `product_version: 2` and its checksum, and the second call logs zero `ProductSource` calls.
- AC-17 [test]: Given a stored result for key `k1`, when a request with `k1` and a different `offer.summary` is prepared, then it throws `conflict` and the stored result is unchanged.
- AC-18 [test]: Given a stored result for `k1` pinned to version 2, when a new request with key `k2` is prepared after upstream version 3 appears, then the new snapshot pins version 3 and the `k1` record still deep-equals its original snapshot.
- AC-19 [test]: Given `agent-1` stored a result for `client-a` with key `k1`, when `agent-2` (authorized for `client-a`) and, separately, `agent-1` for an authorized `client-c` send key `k1` with the same body otherwise, then each gets its own fresh preparation with its own `request_id`, no `conflict`, and neither result references the first record's `request_id`.
- AC-20 [test]: Given a stored result for `k1`, when `authorize` is later changed to deny `agent-1` for `client-a` and the same request is retried, then it throws `not_found` and returns nothing from the store.
- AC-21 [test]: Given a pinned request with `product_version: 2` and the stored checksum, when the fake changes version 2's bytes and a new key requests `product_version: 2` with `product_checksum` equal to that stored checksum (passed as the source port's `pinnedChecksum`), then it throws `conflict`.
- AC-22 [test]: Given a `needs_data` result for key `k1`, when the card is fixed upstream as a new version and the same request with `k1` is retried, then the original `needs_data` result is returned; and with a new key `k2` the result is `ready` pinned to the new version.
- AC-23 [test]: Given one in-memory `RequestStore` instance, when a first `prepareProductRequest` instance stores a result and a second, newly constructed use-case instance over the same store receives the same request, then it returns the identical snapshot with zero `ProductSource` calls.

## Architecture and regression

- AC-24 [scan]: Given `src/core/product-intake.mjs` and `src/app/product-intake.mjs`, when their static import graph is scanned with acorn, then it contains only `src/core/*` modules and `node:crypto`, and no `@modelcontextprotocol/*`, `jose`, `node:fs*`, `node:http*`, `node:net`, `fetch`, `process.env`, `src/adapters/*`, `src/mcp/*` or `test/*` reference.
- AC-25 [test]: Given the AC-1, AC-5, AC-11 and AC-13 scenarios, when each runs once with the fake `ProductSource` and once with a second fake implementation of the same port (different internal storage), then each pair returns the same status, error code and pinned fields.
- AC-26 [scan]: Given the change, when `git diff --name-only 9b787970` is listed, then every path is under `src/core/product-intake.mjs`, `src/app/product-intake.mjs`, `test/product-intake/`, `test/fixtures/product-intake/`, `intent/product-intake/` or is `docs/decisions/product-intake.md`, and none is under `catalogue/`, `clients/`, `schemas/`, `intake/`, `src/mcp/`, `src/adapters/`, `deploy/` or `.github/`.
- AC-27 [scan]: Given the change and dependencies installed from the existing lockfile, when `node --test test/core/*.test.mjs test/profile/*.test.mjs test/mcp/*.test.mjs test/catalogue/map.test.mjs test/catalogue/checks.test.mjs test/catalogue/intake.test.mjs test/engine.test.mjs` runs, then it has zero failures and no newly skipped tests, retaining coverage for map, thumbnail, catalogue, profile isolation and MCP contracts.
- AC-28 [manual]: Given `intent/product-intake/brief.md`, when the reviewer reads it, then it states that only in-memory request state is covered, that process restart and production durability are not covered, and makes no claim of complete A1, M5, production readiness or ten-minute publication.

## Source integrity and concurrent retries

- AC-29 [test]: Given an identity-matching source card with a wrong field type or unknown field, when intake validates it, then it throws a fixed `conflict` error without source field values and commits no result.
- AC-30 [test]: Given a delayed source read and two simultaneously authorized requests with the same scope and fingerprint, when both complete, then both receive the same immutable result and the source log contains one `get`; a concurrent request with a different fingerprint throws `conflict` without another source read.
- AC-31 [test]: Given concurrent identical requests whose shared source read fails, when both reject and an authorized retry follows with the source repaired, then no rejected reservation remains and the retry can return a valid snapshot.
