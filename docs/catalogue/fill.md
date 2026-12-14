# Catalogue fill and theme review

T4 builds on the [intake procedure](intake.md). Its new cards remain `pending`
until an owner decision: passing tests is not owner acceptance. The production
catalogue now has eight types and fourteen variants, including `hero/device`,
promoted on the owner's 13 Dec 2026 rights confirmation and option B acceptance.
See [Design C](design-c.md) for the assembled page and the promotion record.

## Legacy purpose to catalogue type

Source: [the pinned design-c-1 template](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/dfea60fa8525fed1972c65ed5eaf30a084366cfa/clients/reverse/landings/styles/design-c-1/template.html).
This is a new composition of those section purposes, not a pixel-identical
migration of the old template or its seven CSV versions.

| Legacy block | Type / variants | Content |
| --- | --- | --- |
| hero | `hero/center`, `hero/showcase`, `hero/split`, `hero/device` | Heading, description, CTA; wide showcase, phone beside copy or centered below copy |
| time | `time/statement` | Quiet benefit statement and optional accent |
| how | `how/steps` | Explanation, list of steps and optional local media |
| intent | `intent/conversation` | Example request, response and optional screen |
| benefits | `features/cards`, `features/list` | Benefit titles and explanations in cards or editorial rows |
| control | `control/assurance` | Control commitments and optional screen |
| faq | `faq/accordion`, `faq/dividers` | Native question disclosures |
| closing | `lead/form`, `lead/split` | Invitation with native email and consent form |

New types have closed, bounded schemas. Existing hero/FAQ/lead schemas,
primitives, token roles and security/licence gates are unchanged. The intent
type uses one optional screen, alongside two text turns; the legacy dual-screen
decoration and its animations are not part of this content contract. Examples
are review copy, not claims about product availability or financial outcomes.

`hero/split` is an original GxG composition and has its own pinned legacy
provenance card. It is separate from the subsequently approved Kairo `hero/device`.
The CTA precedes media in document order. Both features variants consume the
same content, and both lead variants consume the unchanged lead schema.

## Token sets

Scope: `catalogue/themes/*.json` contains complete token sets conforming to the
client-profile token schema, never markup or section overrides. The structure
is the profile's `color`, `font`, `radius` and optional `effects` groups. Valid:
`reverse.json` exactly equals the ReVerse v1 fixture's `tokens`. Invalid: adding
a custom color role or a remote font URL; existing theme checks reject both.

- `reverse.json` is extracted without edits from
  `test/fixtures/profiles/clients/reverse/v1/profile.json` at the base commit
  `dfea60fa8525fed1972c65ed5eaf30a084366cfa`. Fonts, licences, logo and images
  remain in that pinned profile folder; nothing is fetched from a CDN.
- `ember.json` is an original alternate palette: warm light surfaces, dark
  text, terracotta actions and smaller radii. It deliberately shares the
  profile's OFL-licensed Geist fonts, so the comparison isolates token changes.

The adapter still receives `{page, tokens, assets}` explicitly. `page.theme`
is a label, not an implicit theme loader. A production client continues to use
its pinned profile tokens; Ember is a review/reference set, not a profile update.
AC-27 builds the complete eight-type page twice without changing its content
or variants and compares every emitted file after normalising asset namespace
hashes: only `theme.css` differs. AC-10 checks every profile token and the exact
bytes and local references of fonts, logo and images.

## Review

```sh
npm ci --ignore-scripts
node catalogue/gallery/build.mjs
python3 -m http.server 4173 --bind 127.0.0.1 --directory builds/catalogue-gallery
```

Open `http://127.0.0.1:4173/`. There are 168 variant previews: fourteen entries ×
two themes × three copy lengths × optional fields present/absent, plus the
assembled ReVerse page. The browser job adds a temporary quarantined fixture
to keep isolation coverage meaningful and checks every preview and the index
at 375/768/1280:

```sh
node --test test/catalogue/browser.spec.mjs
```

It regenerates the gallery, writes `browser-results.json`, and captures
normal-copy screenshots under `builds/catalogue-gallery/screenshots/`.
These generated artifacts are local review output, not committed source.
Inspect the phone hero's CTA and stacking, features cards versus rows, the lead
form's grouping, long Cyrillic copy and ReVerse/Ember contrast. Accept or return
each pending card only after the owner decides.

Found old work: the main checkout's untracked `docs/CATALOG-MIGRATION-PLAN.md`
is byte-identical to the already committed plan on #23. Keep: it records the
catalogue intent still used by the architecture. It was not saved, removed or
imported by T4; unrelated branches and workspaces were left untouched.
