# Section intake and review

This is stage 3 of the [catalogue migration plan](../CATALOG-MIGRATION-PLAN.md).
The [T2 contract](../../catalogue/README.md) still owns primitives, content
schemas, tokens and the production variant gate. Intake is a manual semantic
reconstruction, not a source-code converter.

## One procedure

1. **Card.** Create `intake/<id>/source.json` using
   [`source.schema.json`](../../intake/source.schema.json). Record the source,
   author, inspection date, licence text and what makes the composition useful.
   Record upstream repository, revision, component path and licence URL when
   known; they are optional and may be `null` for unknown values. Commit-pinned
   evidence URLs are not required. Read upstream over the network only during
   inspection. Do not install its packages, execute its code, or fetch it during
   a build. Do not copy its
   prose, images, icons, fonts or source into our implementation.
2. **Breakdown.** Map five concerns separately: content to an existing type;
   composition to a new variant; color/font/spacing to existing token roles;
   decoration to existing primitives; behavior to native HTML. State anything
   intentionally not carried over. A missing field must not silently disappear
   from a page: `shown_fields` must accurately declare what the variant renders.
3. **Rebuild.** Compose our primitives in
   `catalogue/src/sections/<type>/variants/<variant>/index.astro`. Its
   `manifest.json` contains the card's `source` object **exactly**: the scanner
   rejects drift. It also declares options, media kinds and shown fields used
   by page validation and the gallery. Keep an unresolved candidate's component
   and manifest under its `intake/<id>/` directory instead. Its imports use the
   normal variant-relative primitive paths; only the review builder places it
   at that path in a temporary project.
4. **Checks.** Run the intake scan, recursive unit/build tests, legacy check and
   browser matrix below. Every component, including quarantined candidates,
   passes T2's unmodified `checkVariant`: no scripts, directives (`set:*`
   included), foreign imports, arbitrary CSS values or external requests.
   Browser previews validate against the same type schema and manifest, use
   checked themes and local assets, and pass the static HTML output gate.
5. **Gallery and owner review.** Inspect every variant in both fixture themes
   at 375, 768 and 1280 pixels, with short, normal and schema-limit copy and
   optional fields present/absent. Check CTA position, native disclosure
   keyboard interaction, typography, media and composition in addition to axe.
   Set `review.status` to `accepted` or `returned` only after an owner decision;
   record the decision in `review.notes`. Technical checks are not visual
   acceptance. T3's new cards remain `pending` for the PR/owner review.
6. **Promote an approved candidate.** Record confirmed rights in `source.licence`
   and set `source.licence_status` to `allowed` or `rebuilt`, mirrored exactly
   in the manifest. Keep unknown upstream fields explicitly `null` with an
   explanation in `upstream.inspection`; do not invent upstream evidence.
   Record owner visual acceptance as `review.status: accepted` with the decision
   in `review.notes`. Move the component and manifest from `intake/<id>/` to
   their catalogue variant directory, retaining the card in intake. Commit the
   card, manifest and component together, then run the same checks. Promotion
   does not grant an exception to any licence-status, markup or media gate.

**Stop point before T4:** record actual effort and whether any source forced a
primitive or type-schema change. If reconstruction repeatedly requires either,
stop catalogue filling and revisit the contract. Do not weaken a check or add
one-off primitive/schema fields just to admit a sample.

## Card registry

Scope: one card per production variant or quarantined section candidate.
Theme-only references and unrelated inspiration do not belong here. The three
existing T2 variants have retrospective cards; their rendering did not change.
All production variants must have exactly one matching card. Cards, manifests
and implementation are committed together and scanned before review/merge.

| Field | Meaning |
| --- | --- |
| `id`, `target` | Directory id and unique `{type, variant}` destination |
| `source` | T2-compatible URL, date, author, `licence_status`, licence, strength, breakdown summary; mirrored verbatim in the manifest |
| `upstream` | Required name and inspection notes; optional/nullable `repository`, `commit`, `path` and `licence_url` (`null` means unknown); a recorded revision need not be a full commit hash, and URLs need not pin it |
| `breakdown` | Five explicit strings: `content`, `composition`, `tokens`, `decoration`, `behavior` |
| `implementation` | Used primitive names, whether primitive/schema changes occurred, notes; this reconstruction procedure requires `copied_code` and `copied_assets` to be false |
| `effort` | Hands-on reconstruction minutes, human-editing minutes, `timed` or `estimate`, and measurement limitations; shared tooling is excluded |
| `review` | `pending`, `accepted` or `returned`, plus owner-review notes |

Valid example: [`fulldev-hero/source.json`](../../intake/fulldev-hero/source.json)
names a component and MIT licence at the same full commit, maps its five concerns
and matches `hero/showcase`'s manifest. An `allowed` or `rebuilt` card with the four
optional upstream fields omitted or set to `null` also passes when its source
matches the production manifest. Invalid example: changing the card's source
author without updating the manifest fails the scan, as does an `unclear`
production source.

**Owner decision, 13 Dec 2026, 19:00 (voice, recorded by the lead):** deliberately
weaken the licence-provenance gate by removing the pinned-source requirement
entirely for all blocks, including Kairo. The owner knowingly accepted that
unpinned provenance rests on the licence text recorded in `source.licence`, for
example `"owner-confirmed rights, 13 Dec 2026"`, rather than commit-pinned
evidence. The scanner does not independently verify that assertion. Upstream
commit, repository, path and licence URL are no longer required for `allowed`
or `rebuilt`; the card still requires its source URL and nonempty licence text.
All other intake and production gates remain in force.

Statuses are about provenance, not technical/visual acceptance:

- `allowed`: the recorded licence text confirms permission, including rights
  confirmed by the owner; pinned upstream evidence is optional. This procedure
  still rebuilds rather than importing source code.
- `rebuilt`: an independently reconstructed composition, with no upstream code
  or assets. Record the licence basis for attribution and review; upstream
  details are optional. The two identified T3 samples use this status.
- `unclear`: source or permission cannot be verified. Nullable upstream fields
  are explicit unknowns, never invented commit ids. A source URL may point to
  the internal record of the finding, but the inspection notes must say that
  it is **not** the upstream source. The card and component stay in quarantine.

The production adapter remains fail-closed: it accepts only `allowed` and
`rebuilt` manifest sources. Merely copying an `unclear` candidate into production
fails before the build starts, as a regression test demonstrates. The intake
scan also blocks an `unclear` card even if its manifest claims another status.
The gallery builder admits quarantine only to its temporary review-preview
project without changing the licence status. The assembled `/reverse/` page
uses a separate Astro project with only production sources and production
manifest validation. Outputs are combined after compilation, so quarantine
cannot enter its shared CSS bundle. Regression checks inspect the assembled
HTML, linked CSS/JS and browser-loaded code for every quarantined candidate's
scope/source markers. Tests add a synthetic `unclear` candidate in a temporary
copy even when no real candidate remains, so isolation never passes vacuously.
The approved Kairo scope must now appear in the assembled page. All real cards
and previews remain visible. The combined gallery output is **never** a
production build configuration and must not be deployed as a landing bundle.

## Reproduce locally and in CI

Use Node 22.23.4 or newer, matching the Astro requirement. Install dependencies
from the lockfile; browser installation is explicit, not an npm lifecycle hook:

```sh
npm ci --ignore-scripts
node intake/scan.mjs
node --test --test-reporter=junit --test-reporter-destination=junit.xml 'test/**/*.test.mjs'
npm run check
fleet-trace --criteria intent/landing-tool/criteria.md --junit junit.xml
node node_modules/playwright/cli.js install chromium
mkdir -p builds
node --test --test-reporter=junit --test-reporter-destination=builds/catalogue-browser.xml test/catalogue/browser.spec.mjs
```

On Linux CI install Chromium's OS libraries in the image or use the pinned CLI's
`install --with-deps chromium` during job setup. No `npx` or unpinned package is
needed. `npm ci --ignore-scripts` does not install a browser. The browser spec
is intentionally separate from `*.test.mjs` so the unit/build suite works on a
machine without browser binaries; it is mandatory as a second CI job/step for
catalogue changes. CI wiring is outside T3's allowed paths; the commands above
are the required job contract, not a claim that a workflow was changed here.

The browser job builds the gallery, serves it on loopback, blocks non-loopback
requests, runs axe (no excluded rules) and document/element overflow checks at
all three widths, and tests disclosures by keyboard before scanning open
answers. It checks normal hero CTAs within the first 900-pixel viewport and no
animation with either reduced-motion preference. It emits
`builds/catalogue-gallery/browser-results.json`, normal-copy screenshots in
`builds/catalogue-gallery/screenshots/`, and its JUnit report. CI should retain
these artifacts on failure as well as success. The axe run is automated
accessibility coverage, not a replacement for owner/assistive-technology review.

To build/view the gallery without a browser test:

```sh
node catalogue/gallery/build.mjs
python3 -m http.server 4173 --bind 127.0.0.1 --directory builds/catalogue-gallery
```

Open `http://127.0.0.1:4173/`. The static index lists every production variant
and quarantined candidate, provenance, review status, two normal previews and
all case links. Previews and the index contain no shipped JavaScript. T4 uses
the ReVerse v1 profile assets and token set plus Ember; see the
[catalogue fill and theme review](fill.md) for the block mapping, defaults,
current preview matrix and owner-review checklist.

## Three-source result

| Source | Variant | Licence / status | Hands-on effort | Primitive/type-schema change |
| --- | --- | --- | --- | --- |
| [fulldotdev/ui hero-1](../../intake/fulldev-hero/source.json) | `hero/showcase` | MIT / `rebuilt` | 12 min estimated agent reconstruction; 0 human editing | Neither |
| [Kairo](../../intake/kairo-device/source.json) | `hero/device`, production | Owner-confirmed rights, 13 Dec 2026 18:55 / `rebuilt` | 6 min estimated original search/reconstruction; 0 human editing | Neither |
| [shadcn/ui React Accordion](../../intake/shadcn-accordion/source.json) | `faq/dividers` | MIT / `rebuilt` | 8 min estimated agent reconstruction; 0 human editing | Neither |

Kairo was initially quarantined because the earlier spike did not identify an
upstream source; only its written device-hero composition was rebuilt. On
13 Dec 2026 the owner supplied the [Kairo design-system reference](https://instalanding.ai/systems/kairo),
confirmed rights by statement at 18:55 and selected option B for visual
acceptance: centered phone with title, description and CTA above. The existing
composition is promoted as `hero/device`, with `review.status: accepted`.
Its section gains `id="hero"` to preserve the shared header's skip/logo links.
The licence record cites that statement, not an independently verified upstream
licence. Repository, commit, path and licence URL remain unknown (`null`), and
the upstream author remains unknown. The separately approved PR 30 policy
removes the pinned-source prerequisite; no further gate change is needed.
The ReVerse example uses the existing `hero-phone` screen, omits the unsupported
eyebrow/alignment option and keeps every other section. The React sample was
selected from the plan's shadcn source family with coordinator approval. No
upstream code/assets or new production dependency was imported.
