# Landing map

A mobile-first wireframe of one page JSON: each block is a generated thumbnail
with its position, type and variant; a tap opens a bottom sheet with the
block's content, options and the schema limits of the present fields.

```sh
npm run map -- catalogue/examples/reverse.json            # builds/landing-map/reverse.html
node catalogue/map/build.mjs <page.json> [--out <file.html>]
```

The default output is `builds/landing-map/<page file name>.html` (git-ignored).
The file is self-contained: inline CSS, inline SVG and one inline script, with no
network requests. The heading is `seo.title`, else the page file name.

## How a variant gets its thumbnail

There is no per-variant drawing. `catalogue/map/thumbnail.mjs` draws every
block with one function driven by the variant's `manifest.json`
(`shown_fields`, `media_kinds`) and its type's `schema.json`:

- strings become text lines; length comes from the page content, else from
  `maxLength`, capped so a thumbnail stays short; `title` lines are thick;
- arrays become cards (object items) or bullet rows (string items); the count is
  the content length, else `minItems`, else a small default, never more than
  `maxItems`;
- `button`/`buttons` become button shapes, `media` becomes one media area shaped
  by the first `media_kinds` entry (`wide`, `square`, `screen`, `video`);
- nested objects (for example `privacy`) become a dashed group.

A new variant therefore gets its thumbnail from its manifest and schema with no
extra code. The `[AC-1]` test in `test/catalogue/map.test.mjs` draws every
variant under `catalogue/src/sections/*/variants/*` and fails, naming the type
and variant, if one cannot produce a thumbnail. A type or variant missing from
the catalogue is shown as a named placeholder ("неизвестный блок: type/variant").
