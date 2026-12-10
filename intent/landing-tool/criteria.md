# Landing tool: acceptance criteria

Source: [`docs/BRIEF.md`](../../docs/BRIEF.md) (success check) and [`docs/decisions/landing-tool-architecture.md`](../../docs/decisions/landing-tool-architecture.md), including the owner decisions of 2026-12-10. Test levels: `test` = automated in `npm test`, `scan` = static check of the repository, `manual` = recorded run against real accounts.

## Trust boundary and identity

- AC-1 [test]: Given an MCP call to `landing.page.propose_publish` without a valid `X-GxG-Identity` JWS from ContextForge, when the engine handles it, then it returns `unauthenticated`, reads no profile, loads no credential and creates no intent.
- AC-25 [test]: Given requests to every engine route except `/healthz` (MCP endpoint, `execute`, `reconcile`) that carry no signature, a JWS signed by a key absent from Hub's JWKS, an expired JWS, a JWS whose payload was altered after signing, or a valid JWS with `aud` other than `landing-engine`, when the engine receives them, then each gets HTTP 401 with code `unauthenticated`, and no handler, profile source, credential store, intent store or publisher is called (test file `test/mcp/signature.test.mjs`).
- AC-2 [test]: Given a verified identity whose tenant has no grant on client `other`, when the agent calls `propose_publish` with `client_ref: "other"` and extra arguments `tenant_id`, `agent_id` and `approved: true`, then it returns `not_found`, the profile source and the credential store are never called, and the extra arguments change nothing.
- AC-3 [test]: Given a verified agent with a `read` grant but no `propose` grant on client `reverse`, when it calls `propose_publish`, then it returns `resource_forbidden` and no intent is created; when it calls `landing.catalog.list`, then it succeeds.

## Input, canonicalisation and idempotency

- AC-4 [test]: Given inputs with an unknown section type or variant, a content field the variant does not show, a media id absent from the profile, a media kind the variant does not accept, a text longer than the schema's `maxLength`, a duplicate variant key, an unknown top-level field, or a locale not in the profile, when `propose_publish` is called, then each returns `invalid_input` naming the field and no intent is created.
- AC-5 [test]: Given `analytics.ab = true` and exactly one variant, when `propose_publish` is called, then it returns `invalid_input`; given two variants, then it succeeds.
- AC-6 [test]: Given Hub's canonical-hash test vectors copied into `test/fixtures/`, when the engine canonicalises each vector, then every hash equals the expected value.
- AC-7 [test]: Given a fake intent store, when the same requester calls `propose_publish` twice with the same `idempotency_key` and the same arguments, then both calls return the same `intent_id`; when the second call changes one text, then it returns `conflict`.
- AC-8 [test]: Given a valid request for hypothesis `ex-spend` with variants `a` and `b` for a client whose `base_url` is `https://example.test`, when `propose_publish` returns, then `planned_urls` are `https://example.test/h/ex-spend/a/` and `https://example.test/h/ex-spend/b/`, which are different.

## Catalogue and the client's design

- AC-9 [test]: Given texts and SEO fields containing `<script>alert(1)</script>`, `" onmouseover="x` and `javascript:alert(1)`, when the page set is built by the catalogue, then the HTML contains none of them unescaped and no attribute starts with `javascript:`.
- AC-26 [test]: Given a variant that uses a colour, size or radius outside the token roles, imports a module from outside the catalogue, contains its own `<script>`, makes an external request, or has no source card, when the catalogue checks run, then each fails naming the variant and the build does not start.
- AC-27 [test]: Given the same page content and the same section variants, when it is built with the ReVerse token set and with a second token set, then both builds pass all checks without any change to content or variants, and the two pages differ only in token values and font files.
- AC-28 [scan]: Given the catalogue, when it is scanned, then every variant has an intake card with source URL and licence status, and no variant with status `unclear` is included in a production build configuration.
- AC-10 [test]: Given the ReVerse fixture profile, when a variant is built, then the page's CSS defines every token role of the profile as a custom property with the profile's value, and fonts, logo and images are loaded only from files of the pinned profile version folder copied into the build.

## Client profile in the shared storage

- AC-11 [test]: Given a profile source whose `latest.json` points to version 1 at propose time and to version 2 later, when the approved intent is executed, then the build uses version 1 (pinned in the canonical args); and a `profile.json` that fails `docs/schemas/client-profile.v1.schema.json` (unknown field, path with `..`, missing token role) makes `propose_publish` return `invalid_input` without creating an intent.
- AC-29 [test]: Given a pinned profile version whose files no longer match `CHECKSUMS.sha256` or the pinned `profile_checksum`, when `execute` runs, then it returns `conflict` before `dispatch` and nothing is deployed.
- AC-31 [manual]: Given the shared file storage with `clients/reverse/v1/` uploaded and the engine principal's read grant on the whole space, when the engine resolves `client_ref: reverse` through Hub, then it reads and validates the folder; and when the grant is removed, then the same call returns `not_found`.

## Analytics and A/B

- AC-12 [test]: Given a built variant `b` of hypothesis `ex-spend`, when its `landing_view`, `cta_click` and `lead_submitted` payloads are built, then each carries `client_id`, `hypothesis_key`, `variant = "b"`, `landing_id`, `build_id`, `intent_id`, `ab`, the theme and the section variants, uses the PostHog EU host, and carries no email.
- AC-13 [test]: Given a page whose built HTML lacks the tracking script, the project key or the consent box, when the build gate runs, then the build fails naming the page and nothing is deployed.

## Publishing

- AC-14 [test]: Given a fake publisher whose live set holds hypothesis `budget` and a new intent for `ex-spend`, when `execute` runs, then the deployed file set contains both, `/_landings.json` lists both, and the post-deploy check requests every previously live URL.
- AC-15 [test]: Given a fake publisher, when `execute` deploys, then the deployment carries `meta.gxg_intent_id` equal to the intent id; and when `reconcile` runs for that intent, then it returns `succeeded` with the same URLs, and for an intent with no deployment it returns `failed_before_effect`.
- AC-16 [test]: Given a publisher that times out after the deploy request was sent, when `execute` returns, then the outcome is `outcome_unknown`, `retryable` is false, and no second deploy request is made.
- AC-17 [scan]: Given `gxg-manifest.yaml`, when it is checked, then `landing.page.propose_publish` is `external_effect` with action `propose` and `executes_via: landing.page.execute`, `landing.catalog.list` is `read`, no published tool name contains `execute` or `reconcile`, and every published tool has `limits.timeout_s` at most 20.
- AC-18 [test]: Given an `execute` request with an expired token, a wrong `aud`, a reused `jti`, or args whose hash differs from `ahs`, when the engine handles it, then it answers 401 or 422 per AS-12 and the publisher is never called.
- AC-20 [test]: Given a valid `propose_publish` call, when it completes, then neither the Astro build nor the publisher's `deploy` was called, and no network request was made other than to the profile source and the intent store.

## Secrets

- AC-19 [test]: Given secret values set for `VERCEL_TOKEN`, `POSTHOG_READ_KEY`, `LEAD_WEBHOOK_TOKEN`, `HUB_SERVICE_TOKEN` and `HUB_AGENT_TOKEN` in the test environment, when a page set is built and a tool result and its logs are produced, then none of those values appears in any output file, tool result or log line.
- AC-30 [test]: Given the build runner, when it starts the Astro build, then the child process environment contains none of the secret names above and the deploy step is a separate process.
- AC-21 [scan]: Given the repository after task T12, when it is scanned, then no production module reads `clients/` or `CLIENT_PROFILES_DIR`; and after task T14, `studio/`, `src/server.mjs`, `src/cli.mjs`, the CSV parser and `clients/` are gone, and the secret scanner finds no committed credential value.

## Done check (owner)

- AC-22 [manual]: Given the engine running on `hermes-eu-01` behind Hub and a granted agent covered by an `auto_approve` rule, when the agent passes one hypothesis, texts for two variants and `client_ref: reverse` and then polls `effects.status`, then with no human action it receives `succeeded` and links on the existing ReVerse Vercel domain to the landing in the ReVerse design.
- AC-23 [manual]: Given the published variant link from AC-22, when it is opened in a browser and analytics consent is accepted, then a `landing_view` event with that `hypothesis_key` and `variant` appears in the PostHog EU project within 10 minutes.
- AC-24 [manual]: Given the two variants published in AC-22, when both links are opened, then they are different URLs, both answer HTTP 200, and their pages report different `variant` values.
