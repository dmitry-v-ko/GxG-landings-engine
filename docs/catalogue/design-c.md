# Design C catalogue scenes (Card 40)

The ReVerse example is composed exclusively from the production catalogue's
eight section types in `catalogue/examples/reverse.json`. No legacy template is
embedded. The shared Section, Title, CTA and Form primitives carry the page
rhythm, technical labels and light actions; hero/center, time/statement and
lead variants accept photographic scenes. Product images stay in the existing
Media/Device primitives. Each isolated gallery preview shows its own block;
only a lead preview or the full page contains a form.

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
| Hero photograph | phone-in-hand / images/asset04.jpg | Inherited ReVerse published asset, used by design C |
| Time scene | night-landscape / images/asset02.jpg | Same |
| How photograph | connected-screens / images/asset06.jpg | Same |
| Intent screen | restaurant-expenses / images/asset05.jpg | Same |
| Control screen | spending-insight / images/asset03.jpg | Same |
| Closing photograph | open-landscape / images/asset08.jpg | Same |
| Gallery device screen | hero-phone / images/asset01.jpg | Same |
| Geist / Geist Mono | fonts/geist, fonts/geist-mono | SIL OFL-1.1; local OFL.txt beside each family |

The example deliberately uses still photos, one of the requested media
options, with no autoplay/video dependency. Existing video support remains
native, controls-based and user-initiated. The Kairo device candidate remains
`unclear`, quarantined and rejected by the production adapter.

## Bounded stylesheet contract extension

Approved by the coordinator for the scene/typography/motion requirements:
`catalogue/checks/stylesheet.mjs` dispatches only the exact canonical
`src/styles/scenes.css` path to the core scene grammar. Lookalikes, absolute
paths and paths containing `../` get no exception. All other stylesheets and
all variant/primitive styles use the unchanged `checkCss` in `variant.mjs`.
The sole out-of-scope file authorized for this change is
`src/adapters/catalogue/astro-catalogue.mjs`: only its stylesheet checker
import and dispatch changed.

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
`/Users/dk1/orca/workspaces/GxG-landings-engine/design-c-catalogue-2026-12-12/round-1/`.
The asset/network report in that folder records actual loaded media at 1440
and 390 px. Visual acceptance remains with the independent critic and owner.
