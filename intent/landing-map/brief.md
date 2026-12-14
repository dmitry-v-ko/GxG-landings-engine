# Landing map: brief

## Goal

One command turns a page JSON (`{ theme, seo, sections: [{ type, variant, content, options }] }`) into one self-contained HTML file, readable on a 360 px phone, that shows the landing as a stacked wireframe: each block is a generated thumbnail with its position number, type and variant, and a tap on a block opens a bottom sheet that says in detail what the block holds.

## Owner request (voice, 2026-12-14)

- Mobile first; a tap on a block opens a layer that describes the block in more detail.
- A preview thumbnail for every variant of every block; output the landing map as a very simplified wireframe.
- (a) Lean map: only the landing's identity (SEO title, else file name), and per block its position number, type, variant and thumbnail. From the thumbnail alone the owner grasps composition and rough text volume: lines of title and description, number of cards/steps/items, button count, media area. Everything else goes only into the overlay.
- (b) Systemic: thumbnails are generated from variant definitions (manifest `shown_fields`, `media_kinds`, schema `maxLength`, `minItems`/`maxItems`), never drawn by hand per page or per variant, so a new variant gets a thumbnail without extra work. A check fails when a catalogue variant cannot produce a thumbnail. A short note in `docs/catalogue/` says how a new variant gets its thumbnail.

## Out of scope

- Real rendering or screenshots of the built page; theme colours, fonts and images on the map.
- Editing page JSON from the map; any server, deploy or hosting of the map.
- Changes to existing section schemas, variant manifests, existing page JSON files or the Kairo `hero/device` variant.
- Content validation beyond what the overlay shows (the existing `checkPage` stays the validator).

## Critical parts

None. The map reads local files and writes one local file. Page text is untrusted and is shown escaped (AC-12).

## Defaults chosen

- **Command:** `node catalogue/map/build.mjs <page.json> [--out <file>]`; default output `builds/landing-map/<page file name>.html`. Reason: generated outputs in this repo (catalogue gallery, builds) go to the git-ignored `builds/`; the map is a build artifact and is not committed.
- **Thumbnail form:** inline SVG or HTML/CSS boxes in the same file, no screenshots, no network requests, no external files. Reason: owner request (1) and self-contained output.
- **Thumbnail source:** one generic drawing function driven by the variant's manifest and its section schema, not one drawing per variant. When the page holds content for the block, counts come from the content (for example 3 cards, 1 button); otherwise from the schema (`minItems` if set, else a fixed small default capped by `maxItems`). Text lines are estimated from the content length, else from `maxLength`, and capped so a thumbnail stays short.
- **Variant identity on the map:** the thumbnail differs between variants of one type when their `shown_fields` or `media_kinds` differ (for example hero with and without media). Variants with identical definitions may share a drawing; the variant name under the thumbnail tells them apart.
- **Unknown type or variant:** a named placeholder thumbnail ("неизвестный блок: <type>/<variant>"); the map still renders and the command exits 0. A page file that is not valid JSON or has no `sections` array makes the command exit non-zero with a message and write nothing.
- **Overlay:** bottom sheet on narrow screens, centered panel allowed on wide screens; closes by tap outside, close button and Escape. Content: type and variant, each content field present with what it holds (text shown, list count, button labels, media id), options, and the schema limits that apply to the present fields.
- **Labels:** Russian UI labels; field names, type and variant ids stay as in the JSON.
- **Check placement:** the "every variant produces a thumbnail" check runs in `npm test` (a test under `test/catalogue/`), and `npm run check` keeps passing.
- **Docs:** one short note `docs/catalogue/map.md`.
