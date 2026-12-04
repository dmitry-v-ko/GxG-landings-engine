# Design C compared with the donor site and design B

- **Donor:** https://revrs.ai/, measured live on 4 December 2026. The live page is byte-identical to `public/index.html` in `makperova/reverse-landing`, and that file has not changed since commit `bdb1549`.
- **B:** branch `design-ab/b` (pull request 2).
- **Guide:** the owner's ReVerse `design.md`.
- **Method:** computed styles and screenshots in Chrome at 1440×900, 768×1024 and 390×844, version `budget`. Values separated by `/` are 1440 / 768 / 390 px.
- **Rule:** a measured donor value wins over the guide; the guide wins over taste. Exceptions have a reason in the row.
- `ink` is `#e8eef2`; `ink .72` is the same color at 72% opacity.

## 1. Theme elements missing or diluted in B

| Donor's theme element | In B | What C does |
|---|---|---|
| Near-black world `#070c10`, deeper `#04080b` at the end | Blue-grey `#0c171e` with lighter blue panels `#152730`, `#244252` | Donor colors only; no blue panels |
| Photo that fills the height of the first screen and dissolves into the page | Photo in a frame with a 120 px corner; on a phone it moves below the text | Full-height photo, donor's side, top and bottom blends; on a phone it is the whole background |
| Light spilling from the photo into the dark | None | Same spill: blur 90 px, saturation 1.35, opacity .45 |
| Heavy white headings, weight 700 | Weight 500, very tight tracking, off-white | 700, white, donor's sizes and tracking |
| Technical voice: Geist Mono capitals in blue above headings, mono numbers and captions | No mono at all; label in an outlined pill | Geist Mono, with its Cyrillic file, for labels, numbers, captions, signature and footer |
| One light button `#e8eef2` with an arrow | Pale blue button, no arrow | Light button, weight 700, arrow |
| Blue as a signal only: the second half of the promise, a glowing dot | Blue spread over buttons and panels | Blue second sentence in the promise, glowing dot on cards, nothing else filled with blue |
| Numbered rows 01, 02, 03 | Plain lines | Both donor kinds: framed rows and rows between thin lines |
| Night sky and the man with open arms as full-width scenes that fade in and out | Rounded boxes with a blue-grey film over the photo | Full-width scenes with the donor's crops and vertical blends |
| Calm: one entrance on the first screen | Entrances on scroll, photo zoom, tilted phones | One entrance, `fadeUp` .8 s ease; nothing on scroll |

## 2. Element by element

| Element | Donor | B | C |
|---|---|---|---|
| Header | Full width, 68 px, `#070c10` at 72%, blur 14 px, line ink .07 | Floating pill 1176×70, radius 80, `#15232e` | Donor |
| Logo | 113×20 at every width | 113×20, 96×17 on a phone | Donor |
| Header links | 15 px, ink .6; shown from 760 px | 14 px, `#b2c2ca`; shown from 900 px | Donor; touch area 45 px without changing the look |
| Header button | 39 px high, 15 px, 600, padding 20 | 44 px high, 14 px, 12 px on a phone | Donor; touch area 47 px. Below 360 px wide: 13 px text, because the Russian label does not fit |
| First screen height | 837 / 961 / 781 | 860 / 997 / 922 | 850 / 961 / 781. At 1440 the four-line heading needs 13 px more |
| Photo area | 56% / 64% / 100% of the width, full height, position 50% 30% | 634×696 / 704×360 / 350×290 frame, 8 px border | Donor |
| Side blend, 1440 | 11 steps from `#070c10` to clear over 66% of the width | 4 steps over a framed photo | Donor |
| Side blend, 768 and phone | 768: same 11 steps over 76%. Phone: flat 62% | None | 768: up to 86% under the text. Phone: 50% over the photo and 76% under the whole text block, wherever it starts. The longer Russian text crosses the bright parts of the photo; donor values gave contrast 2.1 to 3.3, C gives at least 5.0 |
| Top and bottom blends | 150 px and 280 px | None | Donor |
| First-screen label | Geist Mono 13 px, 400, capitals, tracking .14em | Geist 12 / 12 / 10 px, 600, pill | Donor; on a phone 12 px and .1em, so the Russian label stays on one line |
| H1 | 72 / 44.5 / 42 px, line 1.04, 700, −.03em, white | 80 / 53.8 / 37.8 px, 1.06, 500, −.055em, `#edf3f6` | Donor. Lines break automatically and evenly, since texts differ by version |
| First-screen text | 20 px at every width, line 1.55, ink .72, width 520 | 20 / 17 / 16 px, `#b2c2ca` | Donor |
| Promise | 20 px white, second half blue | 17 / 17 / 16 px, one color | Donor. One-sentence promises stay white |
| Main button | 56 px, 17 px, 700, `#e8eef2`, padding 32, arrow | 56 px, 16 px, 600, `#b8d9eb`, inner highlight | Donor |
| Button hover, press | White and up 1 px; .95, header .94; .12 s and .2 s ease | Lighter blue and up 2 px; .98; .18 s | Donor |
| Button focus | Browser default; input outline removed | 3 px blue, offset 5 | 3 px blue, offset 3 (guide): keyboard users need it |
| Button disabled | Not designed | Opacity .55 | Opacity .55, no movement |
| Note under the button | None | 12 px Geist | Geist Mono 12 px, as the donor's captions |
| Night-sky scene | Full width, photo at 32%, position 30%, 10-step blend | Box, radius 32, left-aligned | Donor, centered |
| Its heading | 56 / 36.9 / 34 px, 700, −.025em | 94 / 52.2 / 46 px, 500 | Donor |
| Section padding | 140 / 76.8 / 72 px | 129.6 / 72 / 72 px | Donor |
| Content width, side gaps | 1128 px, 56 / 35 / 20 px | 1192 px, 64 / 35 / 20 px | Donor |
| Section headings | 52 / 33 / 31 px; "Intent" 48 / 31 / 31 px; line 1.08, 700, −.025em | 68 / 38.4 / 38 px, 500, −.055em | Donor |
| Section labels | Geist Mono 13 px, capitals, .14em | Geist 12 px, 600 | Donor |
| Section text | 19 px, line 1.6, ink .72 | 20 / 17 / 17 px | Donor |
| Photo of the man of screens | 424×522 / 699×348 / 352×302, radius 24, saturation .85, shade at the bottom | 528×660 / 681×480 / 332×266 in a double frame, zoom on hover | Donor; 2 px smaller because the border is counted inside |
| Framed numbered rows | 17 px, ink .85, padding 14/18, radius 12, fill ink .03 | Lines only, 16 px, no number | Donor |
| Numbers in framed rows, © line | Ink .4 | No numbers; © line in `#b2c2ca` | Ink .5: ink .4 fails the 4.5 contrast minimum |
| Numbered rows between lines | 18 px, 600, white, blue mono number, padding 22, line under the last row | 16 px, 400, no number | Donor |
| "Intent" screens | Two phones 250 / 150 / 150 px wide beside the text | 273 / 238 / 143 px, tilted 5° | Two large screens, 340 / 289 / 300 px. See section 4 |
| Device frame | Border ink .16, fill `#11181e`, padding 7 to 10, radius 36 to 48, shadow 0 30 70 | Solid 6 px `#263d49`, radius 30 to 32 | Donor |
| "Control" device | 340 px at every width, no panel | 260 px in a blue panel with a radial glow | Donor |
| Cards | Padding 28/30, radius 20, line ink .1, fill ink .03, gap 20 | Radius 30, 6 px border, first card large and blue | Donor. Three columns (donor has two) because there are three cards; at 768 the third spans the row |
| Card label, title | Mono 11 px capitals .12em and glowing 8 px dot; 20 px, 600 | Geist 13 px; 25 to 42 px, 500 | Donor |
| Card hover | Line blue .35, fill blue .05 | None | Donor |
| Card detail and small buttons | Present | None | None: the template has no such texts and the buttons would do nothing |
| FAQ | Two columns (one on a phone), all answers always open | One column, closed, opens on click | Donor. See section 5 |
| FAQ type | 19 px, 600, white; 16 px, 1.6, ink .65; padding 28; line on top | 20 px, 400; 17 px | Donor |
| Closing scene | Full width, 680 px high, photo position 42%, blend down to 34% | Box, radius 40, 91% film over the photo | Donor's size and crop. Blend down to 48% in the middle (donor 34%) and 74% behind the signature (donor 62%), and 76% while the form is open: small text over the bright sky had contrast 2.1 |
| Closing heading | 72 / 44.5 / 42 px with a soft shadow | 76 / 42.2 / 42 px, 500 | Donor |
| Closing label | None | Blue, 12 px | Mono, white instead of blue: blue on the bright sky is too weak |
| Closing button | 18 px, padding 40 | 16 px, padding 28 | Donor |
| Signature | Mono 14 px, .1em, ink .7 | Geist 15 px | Mono 14 px, .1em, ink .85: with ink .7 the line was too weak over the bright part of the photo at 430 and 768 px |
| Form input | 56 px, full pill, ink .3 line, `#070c10` at 50%, blur 6 px | Radius 18, solid fill | Donor |
| Form success | 18 px, 600, with ✓ | 16 px blue text | Donor |
| Form error | Browser alert window | Blue line in the form | Blue line in the form: the forms' behavior must not change |
| Email label, consent checkbox | None | Present | Present, in the donor's text styles: the checkbox is required |
| Footer | `#04080b`, padding 28, logo 15 px high at .85, mono © 12 px | No fill, logo 20 px, 13 px | Donor. No legal block: the template has no such texts |
| Dividers | 1 px ink .1 | 1 px `#31434e` | Donor |
| Selected text | Blue at 35% | Browser default | Donor |
| Entrance | `fadeUp` 18 px, .8 s, ease, first screen only | .6 s steps, photo zoom, entrances on scroll | Donor |
| Reduced motion | Not supported | Motion off | Motion off (guide); the film does not start |

## 3. Where the live donor and the guide differ

| Item | Live donor | Guide | C, and why |
|---|---|---|---|
| Text on a phone | 20 px first screen, 19 px sections | 18 px, 16 px | Donor: measured |
| Section headings on a phone | 31 px | 34 px | Donor; the night-sky heading is 34 px in both |
| "Intent" heading on a phone | 31 px | 30 px | Donor |
| Label | 13 px, .14em at every width | 12 px, .1em; phone 11 px, .1em | Donor; on a phone the first-screen label is 12 px and .1em so it fits one line |
| Section padding | 140 / 76.8 / 72 px | 128 px; phone 72 to 88 px | Donor |
| Header height | 68 px | 69 px | Donor |
| Header button | 39 px high | At least 44 px touch area | Both: 39 px visible, 47 px to touch |
| Button press | .95, header .94 | .95 | Donor |
| Button transition | .12 s and .2 s | .18 s | Donor |
| Faint text | Ink .4 for numbers and © | Smallest step is ink .6 | Ink .5: the closest to the donor that passes contrast |
| Card text | Ink .65 | Ink .6 | Donor |
| Column layout starts at | 1080 px for text with media, 760 px for the rest | About 768 px | Donor |
| Keyboard focus | Not designed | 3 px blue | Guide |
| Reduced motion | Not supported | Off | Guide |

## 4. Product screens as an accent

Used, in the "Своими словами" section. Two large donor-style panels show the typed request and the calculated answer; the "Контроль" section then shows a full device with the choices offered to the person. This replaces the donor's two small phones, where the interface is too small to read on a phone (150 px wide).

Only the repository's own illustrations, texts, colors and frames are used. No illustration in the repository shows an "approve" button, so the confirmation is stated by the existing text «Вы видите варианты. Вы решаете.» and the three control rows. The illustrations are in English and their question is not the Russian example next to them; both were already so.

## 5. Other decisions

- **Contrast over photos** is measured on the pixels under the letters: the page is captured with and without text, and the weakest single pixel counts. All seven versions, forms closed and open, at 320, 360, 390, 430, 768 and 1440 px. Minimum 4.5 for small text and 3 for text from 24 px.
- **Texts:** the page text of all seven versions is identical to `main`, in the same order. The three sentences repeated in the cards in an earlier draft are gone. Repetitions that `main` already has (the three benefits, one heading, the offer and the promise each appear twice) stay, because texts are frozen.
- **FAQ always open:** this is the donor's behavior. The live page has 8 questions, all answers visible, no button, and a click changes nothing.
- **Film:** the donor plays an 18.9 MB film on the first screen. C shows the donor's own still frame from it, because the plan asks for a photo and `hero_video` is empty in `data/`. If a row gets `hero_video`, the film plays in the same place with the donor's round control. Text contrast over a moving film was not measured.
- **Arrow and row numbers** are drawn by the stylesheet, so the texts stay untouched and screen readers skip them.
- **Donor sections left out:** "Our story", "Privacy" and the regulatory block have no texts in the template.
