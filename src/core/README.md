# Landing tool core

`publish.mjs` validates requests, plans URLs and prepares Hub intent-create data.
`preparePublication(input, context)` is pure. `proposePublish(input, context)`
adds only `context.intentStore.create(intent)` and returns the intent ID, status,
landing ID, planned URLs and preview. The store owns atomic EFF-08 deduplication;
the core sends requester, idempotency key and the EFF-05 envelope hash, and lets
store errors propagate. It does not cache intents or publish pages.

The inbound adapter must authenticate and authorize **before** calling this
core or reading a profile. Context contains:

- `identity`: verified `{tenant_id, principal, assertion?}`; never agent arguments.
- `connectionId`: engine configuration; the core builds the client RID itself.
- `binding`: engine-owned per-client Vercel configuration `{clientId, baseUrl}`;
  the client must match `client_ref`, and this is the sole base for planned URLs.
- `profile`: resolved and schema/checksum-validated profile, including `client_id`,
  `version`, `locales` and `images`; profile publishing data is ignored entirely.
- `profileChecksum`: verified lowercase SHA-256 of the pinned profile folder.
- `catalogue`: the `Catalogue.list()` result described below.
- `intentStore`: only needed by `proposePublish`.

Profile loading, profile schema/checksum verification, grant enforcement and
transport signatures belong to later adapters. If `profile_version` is absent,
the caller resolves `latest.json` before passing the profile; the core pins that
resolved version, checksum and catalogue version. Explicit version mismatch is
`conflict`. `idempotency_key` and `analytics.ab` are required. The legacy mode
also requires `utm_campaign`; there are no implicit A/B or campaign defaults. Idempotency and business-task
metadata are outside canonical execution args.

## Persistent landing identity

The MCP/application path accepts `operation: "new"` with a fresh idempotency key
and no caller campaign or landing ID. It reserves a random persistent landing
ID and publication revision before creating the Hub intent. `operation:
"republish"` requires that landing's `landing_id` and a fresh key; it keeps the
campaign and variant-content mapping, while creating a new immutable route.
The exact same normalized request/key retries its stored pins and plan.
Changed input under the same key is `conflict`.

Optional `channel_context: {source?, medium?}` supplies only known channel
values. Missing fields stay absent in URLs. The same bounded character and
phone/date rules as the visitor sanitizer reject unsafe values. A republish
inherits its stored context when omitted and rejects a different supplied
context. In this mode caller `utm_campaign`/`utm_content` are rejected.

`preparePublication` remains pure: identity mode requires its trusted
`context.publication` reservation from the application port. The public input
cannot supply revision IDs, route keys, page codes or variant-content mappings. Canonical
arguments include those values, profile/checksum/catalogue pins and content.
Each page of a new publication gets its own public code (`page_codes`, six
`[a-z0-9]` characters with at least one digit, allocated and kept unique by the
identity ledger) and the route `/<code>/`. Records reserved before page codes
keep `/h/<landing_id>-<revision_id>/<variant>/`. Campaign is the landing
ID, with content tokens such as `v-a` and `v-b`. Reordering/removing/restoring
variant keys never changes their tokens. Generated IDs contain no digits and
survive the unchanged visitor sanitizer.

Calls without `operation` retain the original required caller campaign,
canonical arguments and `/h/<hypothesis>/<variant>/` routes. Legacy IDs/routes
are not imported into the identity ledger. Legacy Studio/CSV/CLI and catalogue
JSON interfaces remain supported; legacy mode does not provide D1 allocation.
See [the decision](../../docs/decisions/persistent-landing-utm.md).

## Catalogue validation contract

The list result uses `{catalogue_version, layouts, types}` from the tool design.
Each type provides `{type, content_schema, variants}`. Each variant provides:

- `id`, `shown_fields` (top-level content field names), `h1_count` (static count).
- `media_kinds` (profile media kinds accepted by that variant).
- `options` (closed JSON Schema for options, including an empty schema object
  with `type: "object", additionalProperties: false, properties: {}` when none).

`shown_fields` and `h1_count` make the design's manifest checks explicit for T2.
Missing metadata fails closed. The fixture in `test/fixtures/core/catalogue.json`
is the executable example, not a production catalogue. Layouts are descriptive;
input has an explicit section list, with one hero first, one lead last, and one h1.

`schema.mjs` supports the bounded vocabulary used here: primitive types (safe
integers, no floats), closed objects, required properties, arrays, item/length
bounds, unique items, enums/constants, patterns, numeric bounds, local `$defs`
references and typed `allOf` branches. It is **not** a general JSON Schema engine.
Unsupported keywords cause `internal_error`, not silently skipped checks. Every
catalogue string needs `maxLength` (or a finite enum/constant); every array needs
`maxItems`; every object is closed. Type schemas own text limits and nested
fields. Media anywhere in content uses `{media: {image: "profile-image-id"}}`;
IDs must exist in the profile and their kinds must match the variant.

All request strings reject U+0000–U+001F and U+007F–U+009F controls, including
tabs/newlines, nested catalogue content/options, idempotency and business-task IDs.
Other text remains literal text, including `<` and quotes; the renderer must escape it.
This core never interprets it as HTML, CSS, a URL or an executable template.
Catalogue schemas must not introduce raw HTML/script or agent-supplied URL fields.
The existing `safeAsset` helper retains legacy URL behavior and is **not** used
for new tool media validation.

Default bounds: slugs 40 characters, hypothesis/SEO description 2000, SEO title
120, 1–4 variants, 2–20 sections, and 20000 characters of canonical JSON per
variant so the complete page fits a Hub preview field. Options default to `{}`
for validation only; schema defaults never mutate or silently supply content.

## Canonical JSON boundary

Use `parseCanonicalJSON(rawText)` before a general JSON parser at the future MCP
boundary, or pass raw JSON to the publish functions. It rejects float spellings
such as `1.0` and `1e0`, unsafe integers, duplicate keys and malformed Unicode.
After another parser has converted `1.0` to JavaScript `1`, that spelling cannot
be recovered. Object inputs still reject fractions, unsafe numbers, non-JSON
values and NFC key collisions. Raw JSON is capped at 1 MiB; normalization has a
64-level/100000-node complexity limit.

`canonicalize` returns NFC-normalized integer-only JCS text; `canonicalHash`
hashes its UTF-8 bytes. The intent hash includes tool/version, tenant, connection,
resource and canonical args, as Hub EFF-05 requires. `helpers.mjs` holds unchanged
legacy escaping, asset validation, byte hashing and the PostHog EU constant;
`engine.mjs` re-exports them for existing callers.

`publicationPlan` reconstructs the preview, envelope and URL maps from already
validated canonical arguments and request metadata. Both initial preparation and
durable identity validation use it, so returned UTM links cannot diverge from the
canonical attribution and receipt-verified paths. It is an internal helper, not
an alternative public-input validation entry point.
