# Landing map: acceptance criteria

Source: [`brief.md`](brief.md). Test levels: `test` = automated in `npm test`, `scan` = static check or the check command, `manual` = a person looks at the result.

## Generated thumbnails

- AC-1 [test]: Given every variant folder under `catalogue/src/sections/*/variants/*`, when the thumbnail generator runs on its manifest and section schema with no page content, then each returns a non-empty inline SVG or HTML fragment, and the test fails naming the type and variant when any one throws or returns empty.
- AC-2 [test]: Given a temporary catalogue copy with one new variant that has only a `manifest.json` and no map-specific code or drawing, when the thumbnail generator runs, then it returns a thumbnail for that variant.
- AC-3 [test]: Given a `features/cards` block whose content has 3 items and a `features/cards` block whose content has 5 items, when their thumbnails are generated, then the first draws exactly 3 card shapes and the second exactly 5, each marked so a test can count them.
- AC-4 [test]: Given a `hero/device` block with 1 button and media and a `hero/center` block with 2 buttons and no media, when their thumbnails are generated, then the first draws 1 button shape and 1 media area and the second draws 2 button shapes and 0 media areas.
- AC-5 [test]: Given a block with no content for a list field, when its thumbnail is generated, then the number of drawn items equals the schema `minItems` when set, and never exceeds the schema `maxItems`.
- AC-6 [test]: Given a title of 20 characters and a title of 180 characters for the same variant, when thumbnails are generated, then the second draws more title lines than the first.
- AC-7 [scan]: Given the generated map HTML for `catalogue/examples/reverse.json`, when it is scanned, then it contains no `<img>` with a `src`, no `url(` to a file or network address, no `<link>`, no `@import` and no `<script src`.

## Map generator

- AC-8 [test]: Given `catalogue/examples/reverse.json`, when `node catalogue/map/build.mjs catalogue/examples/reverse.json --out <tmp>/map.html` runs, then it exits 0 and writes one HTML file that shows the SEO title once and 8 blocks in array order, numbered 1 to 8, each with its type, variant and thumbnail (the first `hero` `device`, the last `lead` `form`).
- AC-9 [test]: Given a page JSON without `seo.title` saved as `promo.json`, when the map is built, then the map heading is `promo`.
- AC-10 [test]: Given the map for `reverse.json`, when the visible text of the map, outside the overlay, is read, then it contains no section content text (for example no button label "Вступить в бета-тест" and no hero description).
- AC-11 [test]: Given a page whose sections include type `pricing` variant `table` and type `hero` variant `nope`, when the map is built, then it exits 0, both blocks appear at their positions with a placeholder thumbnail naming `pricing/table` and `hero/nope`, and the other blocks render normally.
- AC-12 [test]: Given a section whose title is `<script>alert(1)</script>` and a button label `" onmouseover="x`, when the map is built, then neither appears unescaped in the HTML.
- AC-13 [test]: Given a page file that is not valid JSON, and a page JSON without a `sections` array, when the generator runs, then each exits non-zero with a message naming the file and writes no output file.
- AC-14 [test]: Given a run without `--out`, when the generator runs on `catalogue/examples/reverse.json`, then it writes `builds/landing-map/reverse.html`, and `git check-ignore` reports that path as ignored.

## Overlay

- AC-15 [test]: Given the map for `reverse.json` opened in a Playwright browser at 360 × 740, when the page loads, then `document.documentElement.scrollWidth` is at most 360 and no block is wider than the viewport.
- AC-16 [test]: Given the same page at 360 px, when block 1 is tapped, then a dialog opens anchored to the bottom of the viewport showing `hero`, `device`, the title text, the description text, the button label "Вступить в бета-тест", the media id `hero-phone`, the options (empty shown as "нет"), and the limits title ≤ 200, description ≤ 2000, buttons ≤ 2.
- AC-17 [test]: Given the open dialog, when the close button is pressed, when Escape is pressed, and when the area outside the sheet is tapped, then each closes the dialog; a tap inside the sheet does not close it.
- AC-18 [test]: Given the map for `reverse.json` at 360 px, when block 5 (`features/cards`) is tapped, then the dialog lists the item count of `items` and the schema item limits for that field.

## Checks and docs

- AC-19 [scan]: Given the branch, when `npm test` and `npm run check` run, then both exit 0, and `git diff origin/feat/catalogue-design-c-style -- catalogue/src/sections catalogue/examples` is empty.
- AC-20 [scan]: Given the branch, when `docs/catalogue/map.md` is read, then it names the map command, its default output path, and says that a new variant gets its thumbnail from its manifest and schema with no extra code, and that the test of AC-1 fails if it cannot.
- AC-21 [manual]: Given the map of `reverse.json` on a phone, when the owner looks only at the thumbnails, then they can tell for each block roughly how many text lines, cards or steps, buttons and media areas it has without opening the overlay.
