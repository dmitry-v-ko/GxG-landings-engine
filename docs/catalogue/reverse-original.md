# ReVerse original-site reproduction

The owner named https://github.com/makperova/reverse-landing (the live revrs.ai
site) as the source of styles and elements for ReVerse landings. The example
`catalogue/examples/reverse-original.json` rebuilds that page, pinned at
`524a2e0478205b0e209529777106109db1ef36ea`, from ordinary catalogue sections.
No upstream markup, script or CSS is embedded; media are the pinned ReVerse
profile files (including the brand film `brand-film`).

## Section map

| # | Original section | Catalogue section |
| --- | --- | --- |
| 1 | Hero with brand film | `hero/film` (new) |
| 2 | Time | `time/statement` |
| 3 | Prevention | `how/steps` |
| 4 | Intent | `intent/conversation` |
| 5 | Use cases | `features/cards` |
| 6 | Control | `points/screen`, anchor `control` (new type) |
| 7 | Our story | `story/photo` (new type) |
| 8 | Privacy | `points/screen`, anchor `security` |
| 9 | FAQ | `faq/dividers` |
| 10 | Closing | `lead/form` |

New blocks, available to every caller through `list()`:

- `hero/film`: left copy with an optional `accent` line over a full-height film
  (`media.image` a video, `media.poster` a wide still) or a wide image.
- `story/photo`: eyebrow, title, a wide captioned photo and one or two columns of
  paragraphs; each paragraph has an optional `tone`: `muted`, `text`, `accent`
  or `lead`.
- `points/screen`: eyebrow, title, description, 1-6 points with `title` and
  optional `detail`, an optional `accent` line and a product screen with caption.
  Option `anchor` (`control` or `security`) sets the section id; the page check
  rejects an anchor that repeats another section id. `security` adds the
  "Security" header link; `story` adds "Our Story".

Existing variants, their output and the Design C example are unchanged.

## Footer

The footer is brand data, not page content: `footer` in the client profile
(`docs/schemas/client-profile.v1.schema.json`, reverse profile v4) carries the
contact, copyright, the "Regulatory disclosure" text and the original links
(Legal notice, Terms and Conditions, Cookies Policy on revrs.ai, mailto
contact). Every engine page of the client gets it; agents cannot write it. The
output gate allows exactly these links, and only as `a href`.

## Known differences from the original

- Hero and closing buttons: the original opens an inline email form on click;
  the catalogue scrolls to the closing form, which always shows the email field
  and the consent checkbox.
- Hero film: native video controls and the shared "sound" label replace the
  original's custom sound toggle; the original's ambient glow sampled from the
  film needs a script and is not reproduced.
- Intent: the original's two numbered lines become the request card and response.
- Prevention: the closing sentence is shown above the list, not below it.

## Local review

```sh
node catalogue/gallery/build.mjs
python3 -m http.server 4184 --bind 127.0.0.1 --directory builds/catalogue-gallery
```

Open `http://127.0.0.1:4184/reverse-original/`.
