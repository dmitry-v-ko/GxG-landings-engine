# Design C catalogue scenes (Card 40)

The ReVerse example is composed exclusively from the production catalogue's
eight section types in `catalogue/examples/reverse.json`. No legacy template is
embedded. The shared Section, Title, CTA and Form primitives carry the page
rhythm, technical labels and light actions. The assembled hero is `hero/device`:
title, description and CTA above a centered phone, using the existing
`hero-phone` screen. The owner selected this Kairo composition (option B) on
13 Dec 2026. The variant accepts only screen media and has no eyebrow or
alignment option; those hero-only fields are omitted. All seven following
sections remain unchanged. Hero/center, time/statement and lead variants still
accept photographic scenes. Product images stay in the existing
Media/Device primitives. Each isolated gallery preview shows its own block;
only a lead preview or the full page contains a form.

The gallery builder compiles the assembled page in a separate Astro project
containing only production catalogue sources, validated against production
manifests. Quarantined intake components enter only the review-preview project;
the resulting files are combined after compilation. This prevents Astro's
shared CSS bundles from carrying quarantined rules into `/reverse/`. Kairo is
now an approved production variant and its scoped styles belong on this page.
The isolation tests retain every real candidate and add an `unclear` fixture in
a temporary intake copy, checking its absence from HTML, linked CSS/JS and
browser-loaded code even when the real quarantine is empty.

## Local review

Use Node 22.23.4+ (on this workstation `/opt/homebrew/bin/node` is available):

```sh
npm ci --ignore-scripts
node catalogue/gallery/build.mjs
python3 -m http.server 4184 --bind 127.0.0.1 --directory builds/catalogue-gallery
```

Open `http://127.0.0.1:4184/reverse/` for the assembled page and
`http://127.0.0.1:4184/` for the variant gallery. This uses the repository's
Astro runner, page/theme/source checks and final local-URL HTML gate. It is a
static local review build: no PostHog key, tracking, network-loaded font or
asset, server change or publication. The native form is rendered for review;
this static server has no `/api/subscribe` backend and cannot collect leads.
The kept-open Orca terminal runs this server after the builder turn ends.

## Media provenance

All media is byte-identical to the pinned ReVerse v1 fixture in
`test/fixtures/profiles/clients/reverse/v1/`. Its provenance and inherited
brand image rights are recorded in `test/fixtures/profiles/README.md` and
`clients/reverse/sources.md`: engine commit `1d8e76f`, design-c-1, originally
`makperova/reverse-landing` at `bdb1549bb9062c82cc61cbe347d4af43e6b0d79e`.
This task reuses that existing rights record; it does not declare the brand
photographs open-source or independently re-clear them. No image is fetched
from revrs.ai and no new third-party asset is introduced.

| Example slot | Profile id / local asset | Existing rights record |
| --- | --- | --- |
| Header | logo/reverse.png (original asset00.png) | Inherited ReVerse brand asset |
| Hero phone | hero-phone / images/asset01.jpg | Inherited ReVerse published asset, included in design C profile |
| Time scene | night-landscape / images/asset02.jpg | Same |
| How photograph | connected-screens / images/asset06.jpg | Same |
| Intent screen pair | hero-phone / images/asset01.jpg and restaurant-expenses / images/asset05.jpg | Same |
| Control screen | spending-insight / images/asset03.jpg | Same |
| Privacy screen | secure-connection / images/asset07.jpg | Same |
| Middle photo scene | team / images/asset09.jpg | Same |
| Closing photograph | open-landscape / images/asset08.jpg | Same |
| Gallery device screen | hero-phone / images/asset01.jpg | Same |
| Geist / Geist Mono | fonts/geist, fonts/geist-mono | SIL OFL-1.1; local OFL.txt beside each family |

The assembled hero now uses a still product screen instead of the brand film;
no film or poster is requested by this hero. The existing film-capable catalogue
compositions and their reduced-motion behavior remain available unchanged.
Kairo's card and production manifest both record `rebuilt`, citing the owner's
rights confirmation (statement, 13 Dec 2026 18:55) and
https://instalanding.ai/systems/kairo. Review is `accepted` on the owner's
option B decision. This is owner-confirmed permission, not an independently
verified upstream licence; repository, revision, path and licence URL remain
`null`. Promotion follows the [intake procedure](intake.md) on top of PR 30's
approved unpinned-source policy. No further gate change was made.

## Bounded stylesheet contract extension

Approved by the coordinator for the scene/typography/motion requirements:
`src/adapters/catalogue/checks/stylesheet.mjs` dispatches only the exact canonical
`src/styles/scenes.css` path to the core scene grammar. Lookalikes, absolute
paths and paths containing `../` get no exception. All other stylesheets and
all variant/primitive styles use the unchanged `checkCss` in `variant.mjs`.
The sole out-of-scope file authorized for this change is
`src/adapters/catalogue/astro-catalogue.mjs`: its stylesheet checker import/dispatch and its section-media resolver call
changed with coordinator approval. `src/adapters/catalogue/media.mjs` owns the resolver;
closed section schemas and `src/adapters/catalogue/checks/page.mjs` validate optional
poster, companion, scene and security IDs and their media kinds. Only emitted local
asset URLs are returned. Unknown IDs, wrong kinds, raw URLs and traversal
are rejected; no variant checker was changed.

The core file allows positioning, responsive layout, gradients/masks,
balanced unhyphenated headings, and a view-timeline reveal. Its property and
function allowlists reject imports, escaped/executable CSS, custom property
overrides and **all** `url()` values (stricter than allowing validated local
URLs); scene images use the existing validated HTML media path instead.
Only width/reduced-motion media queries and the named scene-reveal keyframes
are admitted. Keyframes and transitions can change only opacity/transform.
Without animation support the content is visible; reduced-motion users get
no animations or transitions. No variant CSS check was broadened.
The Astro config preserves unminified CSS because the current minifier merges
`animation-timeline: view()` into an animation shorthand unsupported by the
review browser; a browser assertion requires real animations under normal
motion, not merely the absence of forbidden properties.

The browser assertion was changed only for intended behavior: reduced motion
still requires zero animations; normal motion permits opacity/transform
only. This contract extension is subject to the separate security review.

## Verification and review

`npm test`, `npm run check`, `node intake/scan.mjs`, gallery build and
`node --test test/catalogue/browser.spec.mjs` are the checks. AC-40 tests cover
the stylesheet boundary and reject external/executable CSS and unsafe motion.
The comparison artifacts (reference left, ours right) are local under
`/Users/dk1/orca/workspaces/GxG-landings-engine/design-c-catalogue-2026-12-12/round-3/`.
The asset/network report in that folder records the earlier film composition's
loaded media at 1440 and 390 px. The owner subsequently accepted option B for
the hero on 13 Dec 2026. Current browser screenshots are generated under
`builds/catalogue-gallery/screenshots/reverse-{375,768,1280}.png`; inspect the
centered screen and title/description/CTA order there. The historical round
artifacts do not represent the promoted device hero.


Round 2 also adds a sticky full-width translucent header (without backdrop
blur, which is outside the approved CSS contract), bounded product preview
content on feature cards, paired intent devices, a wide control photo scene,
open divider FAQ answers and a shared footer with closed page-level content.
Preview action pills are illustrative product UI, labelled as examples, not
working banking controls. The final native form remains the only form; its
checkbox preserves keyboard interaction and visible focus. The contact address is the public hello@revrs.ai shown on the live reference
(checked 2026-12-12). Footer copy is plain text so no external-link exception is needed. The two-line hero uses
a shorter title within the same content schema and a wider shared column.


Round 3 refines the existing catalogue compositions: action cards use an
11px mono label, status dot on the right, title, value and light primary pill,
with one optional example caption below the grid. Preview descriptions remain as compact introductory text above the grid;
generic feature descriptions stay inside non-preview cards. The grid itself stays opaque while other
scene content reveals, so action colors do not appear grey during a reveal.
Control supports two story paragraphs below the team photo, followed by an
optional privacy scene using the existing secure-connection screen. Its closed
copy object and validated security media ID must be supplied together.
The shared Media primitive uses a short neutral sound label beside native
controls; the coordinator explicitly approved this instead of a scripted or
potentially incorrect off/on label. No script contract was extended. Hero
upper gradients are lighter; the final form retains its native fields and
endpoint with a compact centered CTA.
