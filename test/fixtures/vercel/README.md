# Publisher contract fixtures

The two JSON Schemas are unmodified copies of `schemas/effect-result.schema.json`
and `schemas/reconcile-result.schema.json` from `dmitry-v-ko/GxG-hub`, commit
`83e508644875e18fc44715eca165f32ef144da5b`. The bounded test validator fails if a
future fixture introduces an unsupported schema keyword.

`test/vercel/http.test.mjs` runs Vercel-shaped responses through a local HTTP
server; it never contacts Vercel or a public landing. Responses are synthetic,
not recordings of a real customer's deployment. API shapes and metadata query
semantics were checked against the official Vercel SDK documentation:

- https://github.com/vercel/sdk/blob/main/docs/sdks/deployments/README.md
- https://github.com/vercel/sdk/blob/main/docs/models/getdeploymentresponsebody.md
- https://github.com/vercel/sdk/blob/main/docs/models/deployments.md

The production stand still needs to confirm metadata filtering and the Linux
sandbox on `hermes-eu-01`; the API implementation has a paginated list fallback
for HTTP 400 metadata-filter rejection and fails closed on incomplete searches.
