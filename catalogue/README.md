# Astro catalogue core

The [ReVerse original-site reproduction](../docs/catalogue/reverse-original.md) is at
`/reverse-original/`. The assembled [Design C / ReVerse example](../docs/catalogue/design-c.md) is
available at `/reverse/` after the gallery build. Shared scene styling is
checked separately from the unchanged variant CSS contract; the note records
the approved boundary, media provenance and local review commands.

Stage 1 of [the catalogue plan](../docs/CATALOG-MIGRATION-PLAN.md), exposed by
[`AstroCatalogue`](../src/adapters/catalogue/astro-catalogue.mjs). This is the
static rendering adapter; profile storage, tracking, publishing and the OS build
sandbox belong to T5, T6 and T7. No ReVerse template markup is used.

## Port

```js
import { AstroCatalogue } from '../src/adapters/catalogue/astro-catalogue.mjs';

const catalogue = new AstroCatalogue();
const { version, layouts, blocks } = catalogue.list();
catalogue.validatePage({ page, assets }); // synchronous; no build or network
const files = await catalogue.build({ page, tokens, assets });
// files: { 'index.html': Buffer, '_astro/<hash>.css': Buffer, '_assets/...': Buffer }
```

`page` is one variant from the architecture's publish input: `key` (optional),
`locale`, `seo: {title, description}` and `sections`. Optional `layout` is
`landing`; optional `theme` is an analytics label, not a template selector.
Sections have `type`, `variant`, `content`, and optional `options`. `list()` is
the source of available production compositions; the
[gallery](../docs/catalogue/intake.md) also labels review-only candidates.

`tokens` is exactly `properties.tokens` from the
[profile schema](../docs/schemas/client-profile.v1.schema.json), including local
font descriptors. No client-specific palette or fallback fonts are fetched.
`assets` is `{images: profile.images, logo: profile.logo, files}`; `files` maps
relative paths inside the pinned profile version to `Buffer`/`Uint8Array` bytes.
`images` and `logo` are optional. The caller must provide font and licence bytes,
and the files named by any supplied image or logo descriptors. The ProfileSource
owns checksum verification and SVG sanitisation before these bytes reach the
catalogue. SVGs appear only through `<img>`, never inline.

The returned `index.html` can be placed at a planned page route. Keep `_astro/`
and `_assets/` at the publication root: their content-addressed names let multiple
pages coexist without overwriting each other's theme or profile files. Only
declared profile files are copied; extra entries in `assets.files` are ignored.
There is one `<!-- catalogue:tracking -->` marker for T6. This adapter emits no
script and fails if compilation emits one. Tracking injection and the final
tracking/secret gate run after this adapter.

Invalid input raises an error with `code: 'invalid_input'`, `field`, and a
field-oriented message. `list()` returns fresh plain JSON data and a SHA-256
catalogue version. The schemas and manifests used there also validate pages.
Astro performs normal text/attribute escaping. A final parsed-HTML pass also
encodes attribute angle brackets and script-like plain text for the stricter
AC-9 byte-level contract, preserving the browser's decoded text. Every emitted
HTML page (including template contents) and stylesheet is checked. URL attributes
and CSS URLs must name emitted local files; redirects and embedded documents are
rejected, and the form endpoint is fixed. The exported `checkHtml(files,
{posthogHost})` has an optional trusted HTTPS-origin slot for T6; catalogue builds
leave it unset and permit no external origin. This does not enable scripts.
The constructor's `root` and `runBuild({root})` overrides are trusted integration
dependencies, never fields accepted from an agent; T7 can provide the sandboxed
runner at this boundary.

## Owners and checks

- `src/sections/<type>/schema.json` owns the JSON Schema, with `schema.ts` as its
  TypeScript entry point. Every variant has `index.astro` and `manifest.json`.
- A manifest declares media kinds, shown content fields, closed options, h1
  count and an inline source card (`url`, date, author, licence status/licence,
  strength and breakdown). Every variant also has a matching intake card;
  [the intake procedure and gallery](../docs/catalogue/intake.md) own source
  pinning, reconstruction and review. `unclear` is rejected in production and
  quarantined outside `src/` for the separate review gallery.
- `src/primitives/` owns semantics, accessible controls and shared decoration.
  Variant JavaScript is a deliberately small declarative subset: imports of
  those primitives, named `Astro.props` bindings, property access, conditionals
  and `map`. It cannot access globals, execute other calls or import modules.
  Attribute values are limited to quoted strings, flags and plain prop access
  (including scoped map items). Template literals, computed attribute
  expressions and every directive, including Fragment `set:*`, are rejected.
- The engine's `src/adapters/catalogue/checks/` owns page, source and theme validation (engine code: the engine never imports from `catalogue/`). CSS declarations accept
  known token roles and structural/reset keywords only. Arbitrary lengths,
  colors, radii, variable fallbacks, token overrides and external URLs fail.
- The profile schema owns client color, font, radius and effect roles. It has no
  spacing or text-size fields, so `tokens/layout.json` owns fixed catalogue
  spacing, typography scales, line heights and layout dimensions. These are
  closed CSS roles, not additional client-profile fields. A new size belongs
  there, never inside a variant or primitive.

Theme checks require all schema roles, contrast of at least 4.5:1 for text/muted
on background/surface and on-accent on accent, real local WOFF2 files covering
Russian Cyrillic, and local font licence files. The stage-1 defaults are a
centered hero (optional `align: 'start'`), native FAQ disclosures, and a native
email/consent form posting to `/api/subscribe`. Supply `email_label` and `consent`
in lead content to localise their English defaults. Form transport/analytics
integration and browser/axe review belong to later stages.

## Verification

Catalogue builds require Node **22.23.4 or newer** (Astro 7.5.0's minimum).
The repository's old engine floor is unchanged because T2 owns dependencies only.

SVGO 4.1.0 still selects vulnerable `css-what` 7.x. The scoped npm override pins
its selector parser (including the copy used by `css-select`) to patched 8.1.0.
Version 8 switches to ESM; the Node floor above supports it. Regression tests
exercise delimiter rejection and SVGO stylesheet optimisation, and CI audits
the complete lockfile without exclusions. Remove the override once SVGO itself
requires a patched parser.

```sh
npm ci --ignore-scripts
node --test 'test/**/*.test.mjs'
npm run check
node --test --test-reporter=junit 'test/**/*.test.mjs' > /tmp/landing-tests.xml
fleet-trace --criteria intent/landing-tool/criteria.md --junit /tmp/landing-tests.xml
```

T2 tags cover **AC-9** and **AC-26**; T3's intake scan adds **AC-28**. Other
catalogue fill tests cover **AC-10** and **AC-27** using the actual pinned
ReVerse profile; see [T4's type mapping and theme review](../docs/catalogue/fill.md).
Remaining acceptance criteria are owned by other tasks, so the complete criteria trace
will still report those gaps. The bare
`fleet-trace --criteria ...` command needs `--junit` (or `--lint`) in the installed
CLI. `npm run check` still checks the legacy engine; catalogue checks execute in
the adapter and the recursive tests, without changing T1's test script.

The builder copies a checked source snapshot into a fresh temporary directory,
uses only supplied bytes, disables Astro telemetry and starts a child process
with a fresh environment. It cleans temporary files on both success and failure.
Astro and Vite caches live under that directory's `.cache/`; the shared
`node_modules` symlink is never a cache destination. A real-build regression
checks that the dependency tree's files and timestamps remain unchanged.
This is not an OS sandbox: **T7 must enforce the separate OS user and denied
network required by AC-33**, and production deployment must use the lockfile
install required by AC-34. The adapter makes no network request and never runs
an install command. Dependencies are installed once, before any build.

For manual review and the separate browser/axe job, follow the
[intake and gallery instructions](../docs/catalogue/intake.md#reproduce-locally-and-in-ci).
The gallery includes every production variant plus clearly labelled quarantined
candidates; visual acceptance remains an owner decision.
