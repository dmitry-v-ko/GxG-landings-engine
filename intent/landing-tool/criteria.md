# Landing tool: acceptance criteria

Source: [`docs/BRIEF.md`](../../docs/BRIEF.md) (success check) and [`docs/decisions/landing-tool-architecture.md`](../../docs/decisions/landing-tool-architecture.md). Test levels: `test` = automated in `npm test`, `scan` = static check of the repository, `manual` = recorded run against real accounts.

## Trust boundary and identity

- AC-1 [test]: Given an MCP call to `landing.page.propose_publish` without a valid `X-GxG-Identity` JWS from ContextForge, when the engine handles it, then it returns `unauthenticated`, reads no profile, loads no credential and creates no intent.
- AC-2 [test]: Given a verified identity whose tenant has no grant on client `other`, when the agent calls `propose_publish` with `client_ref: "other"` and extra arguments `tenant_id`, `agent_id` and `approved: true`, then it returns `not_found`, the profile source and the credential store are never called, and the extra arguments change nothing.
- AC-3 [test]: Given a verified agent with a `read` grant but no `propose` grant on client `reverse`, when it calls `propose_publish`, then it returns `resource_forbidden` and no intent is created; when it calls `landing.catalog.list`, then it succeeds.

## Input, canonicalisation and idempotency

- AC-4 [test]: Given inputs with an unknown block type, a layout missing a required block, a text longer than the block's `maxLength`, an `http:` or non-allowlisted media URL, a duplicate variant key, an unknown top-level field, or a locale not in the profile, when `propose_publish` is called, then each returns `invalid_input` naming the field and no intent is created.
- AC-5 [test]: Given `analytics.ab = true` and exactly one variant, when `propose_publish` is called, then it returns `invalid_input`; given two variants, then it succeeds.
- AC-6 [test]: Given Hub's canonical-hash test vectors copied into `test/fixtures/`, when the engine canonicalises each vector, then every hash equals the expected value.
- AC-7 [test]: Given a fake intent store, when the same requester calls `propose_publish` twice with the same `idempotency_key` and the same arguments, then both calls return the same `intent_id`; when the second call changes one text, then it returns `conflict`.
- AC-8 [test]: Given a valid request for hypothesis `ex-spend` with variants `a` and `b` for a client whose `base_url` is `https://example.test`, when `propose_publish` returns, then `planned_urls` are `https://example.test/h/ex-spend/a/` and `https://example.test/h/ex-spend/b/`, which are different.

## Rendering and the client's design

- AC-9 [test]: Given texts and SEO fields containing `<script>alert(1)</script>`, `" onmouseover="x`, and `javascript:alert(1)` as a CTA target, when the page set is rendered, then the HTML contains none of them unescaped and no attribute starts with `javascript:`.
- AC-10 [test]: Given the ReVerse fixture profile with colour, font and radius tokens, when a variant is rendered, then the page's CSS defines each token as a CSS custom property with the profile's value, and the page loads fonts only from the profile's URLs.
- AC-11 [test]: Given a profile source that returns version 3 at propose time and version 4 later, when the approved intent is executed, then the build uses version 3 (pinned in the canonical args), and a profile that fails `client-profile.schema.json` makes `propose_publish` return `invalid_input` without creating an intent.

## Analytics and A/B

- AC-12 [test]: Given a rendered variant `b` of hypothesis `ex-spend`, when its `landing_view`, `cta_click` and `lead_submitted` payloads are built, then each carries `client_id`, `hypothesis_key`, `variant = "b"`, `landing_id`, `build_id`, `intent_id` and `ab`, uses the PostHog EU host, and carries no email.
- AC-13 [test]: Given a page whose rendered HTML lacks the tracking script, the project key or the consent box, when the build gate runs, then the build fails naming the page and nothing is deployed.

## Publishing

- AC-14 [test]: Given a fake publisher whose live set holds hypothesis `budget` and a new intent for `ex-spend`, when `execute` runs, then the deployed file set contains both, `/_landings.json` lists both, and the post-deploy check requests every previously live URL.
- AC-15 [test]: Given a fake publisher, when `execute` deploys, then the deployment carries `meta.gxg_intent_id` equal to the intent id; and when `reconcile` runs for that intent, then it returns `succeeded` with the same URLs, and for an intent with no deployment it returns `failed_before_effect`.
- AC-16 [test]: Given a publisher that times out after the deploy request was sent, when `execute` returns, then the outcome is `outcome_unknown`, `retryable` is false, and no second deploy request is made.
- AC-17 [scan]: Given `gxg-manifest.yaml`, when it is checked, then `landing.page.propose_publish` is `external_effect` with action `propose` and `executes_via: landing.page.execute`, `landing.catalog.list` is `read`, no published tool name contains `execute` or `reconcile`, and every published tool has `limits.timeout_s` at most 20.
- AC-18 [test]: Given an `execute` request with an expired token, a wrong `aud`, a reused `jti`, or args whose hash differs from `ahs`, when the engine handles it, then it answers 401 or 422 per AS-12 and the publisher is never called.
- AC-20 [test]: Given a valid `propose_publish` call, when it completes, then the publisher's `deploy` was not called and the call finished without any network request other than the profile source and the intent store.

## Secrets

- AC-19 [test]: Given secret values set for `VERCEL_TOKEN`, `POSTHOG_READ_KEY` and `LEAD_WEBHOOK_TOKEN` in the test environment, when a page set is built and a tool result and its logs are produced, then none of those values appears in any output file, tool result or log line.
- AC-21 [scan]: Given the repository after task T8, when it is scanned, then no production module reads `clients/` or `CLIENT_PROFILES_DIR`, and the secret scanner finds no committed credential value.

## Done check (owner)

- AC-22 [manual]: Given the engine deployed behind Hub and a granted agent with an `auto_approve` rule, when the agent passes one hypothesis, texts for two variants and `client_ref: reverse` and then polls `effects.status`, then with no human action it receives `succeeded` and links to the published landing in the ReVerse design.
- AC-23 [manual]: Given the published variant link from AC-22, when it is opened in a browser and analytics consent is accepted, then a `landing_view` event with that `hypothesis_key` and `variant` appears in the PostHog EU project within 10 minutes.
- AC-24 [manual]: Given the two variants published in AC-22, when both links are opened, then they are different URLs, both answer HTTP 200, and their pages report different `variant` values.
