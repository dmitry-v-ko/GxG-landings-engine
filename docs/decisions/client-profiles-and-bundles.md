# Proposal: client profiles and ad + landing bundles

> **Partly superseded (2026-12-10).** The owner moved client profiles out of this engine (read-only from a shared source) and ad creatives into a sibling service. Sections 2.1, 2.2, 2.4, 2.5, 3 and 6 are superseded by [landing-tool-architecture.md](landing-tool-architecture.md); the inventory (section 1) and template versioning (2.3) remain as history.

Status: **approved by the owner on 2026-12-09** (voice), with the recommended answer to every question Q1–Q10 (section 4.1). This document is a decision only: no code, no file moves, no deletions. Implementation runs as separate tasks, one repository and one pull request each (section 6); none has started.
Date: 2026-12-09. Base: `main` at `2129a54`.

## 0. Why, and what this continues

The engine's job grows from "make landings" to "run advertising experiments": we test **bundles** (one ad creative version + one landing version), not landings alone. Today creative designs live in five places and the owner loses track of which one is current. This document gives one home and one model for both.

Earlier tasks this continues (Orca runs), and what they already decided:

| Run | What it did | Decided | Still open there |
| --- | --- | --- | --- |
| `run_540070671963` | Ad creatives design, PR #7 (merged) | Owner, 2026-12-06: OpenRouter image model; one commercial stock source for clipart; owner photos later; render locally, always store in S3; no Marketing API push, CSV export; retention 3 renders / 30 days for backgrounds; **one `data/brand.json`**; all three formats by default. Creative id `<ad code>-<format>` sent as `utm_content` (section 8.1 of `meta-ad-creatives-design.md`). | Q9 render 1440-wide from 1080 layouts; Q10 1.91:1 optional; stock source, image model, keys. |
| `run_86e1ad853582` | Built the generator, PR #8 (open) | Owner, 2026-12-06: all ad copy Russian, verbatim from the landing; fonts are the ReVerse landing's Geist / Geist Mono (OFL), not Google Fonts; CTA is a Meta enum. Code PASS and security PASS at `adcdc4b`. | Merge question never reached the owner (run had no coordinator); PR is now `CONFLICTING` with `main`. |
| `run_c326e7d799c7` | PostHog plan (PR #4 merged, PR #9 merged) | EU host; every event carries `version`, `design_variant`, `build_id`, UTM fields; results compare by `build_id`; agents may publish to production with full-set deploy and rollback. | `POSTHOG_READ_KEY` not created, so `stats proof` / `health` were not run live. |
| `run_f3a5ad899174`, `run_109731b5dcfb` | web-design banner redesign: PR #3 (merged), PR #5 M1–M5 (draft) | PR #3 grid and type scale merged. | Owner never picked M1–M5. |
| `run_a0dd8c828b0f` | Found the approved ReVerse banners | The approved set is **27 creatives** (9 English headlines × 1:1, 4:5, 9:16, style `glow-violet-1`), kit in ReVerse PR #17; it supersedes M1–M5 and PR #8's visuals. | Owner to confirm and decide on PR #17. |
| `run_d7ad923dad91` | Parallel: re-renders ReVerse banners in PR #17 | — | Running; this proposal does not touch PR #17. |

A local note `/Users/dk1/Creatives/design/style-storage.md` (2026-12-08, not in git) proposed three layers (brand / style / layout), immutable numbered versions (`glow-violet-1`), and storing brand and ad styles in the **private ReVerse** repo because this repo is **public**. ReVerse PR #17 implements its step 1. This proposal keeps its layer and versioning model and revisits only *where* (section 2.1).

## 1. Inventory: where design lives today

### 1.1 What each place holds

| # | Place | Visibility | Holds | State |
| --- | --- | --- | --- | --- |
| A | **GxG-landings-engine** `main` | public | Landing template `templates/landing.html`, style `public/landing.css` (design C), 24 ReVerse assets in `public/assets/` (photos, video, Geist woff2 subsets, `fonts.css`), `.design/systems/reverse-source/DESIGN.md`, landing rows `data/versions.csv` (Russian), design doc `docs/decisions/meta-ad-creatives-design.md` | Live |
| B | GxG-landings-engine PR #8 `feat/meta-ad-creatives` | public | Ad generator `src/ads/*` (Node + Playwright), generic templates `templates/ads/{product,service,event}`, `data/brand.json` (landing colours `#070c10`/`#9cc3d9`, Geist woff2 with OFL record), `data/ads.csv` (3 Russian ads), background and clipart registries, 47 committed output files in `ads-output/` | Open, conflicting, reviewed PASS at `adcdc4b` |
| C | GxG-landings-engine PRs #1, #2 | public | Landing designs A and B | Draft, conflicting; owner keeps them as drafts |
| D | GxG-landings-engine local checkout | local only | Untracked `docs/CATALOG-MIGRATION-PLAN.md` (2026-12-04): landing = theme tokens + section catalogue | Not committed; status unknown |
| E | **web-design** `main` `tools/meta-banners/` | public | Older banner generator (Node + Playwright, JSON config, `sizes.json` with safe zones), fictional "studio" samples; merged via PR #1 and PR #3 | Superseded by B (PR #7 section 13) |
| F | web-design PR #5 | public | `docs/design/meta-banner-design-skills.md` (methods M1–M5), 60 exploration PNGs, generator instructions | Draft, never picked |
| G | web-design PRs #6, #7 | public | Briefs for the generator and its redesign | Draft |
| H | web-design `GxG_style/`, `.design/systems/*`, `playbook_ui_kit.md` | public | GxG's own brand (logos, DESIGN.md, UI kit) and the ad style playbook the engine's style names come from | Live, not ReVerse |
| I | **ReVerse** PR #17 `dmitry-v-ko/style-move` | private | `design/brand/` (logo SVGs, Geist + Geist Mono variable TTF with `OFL.txt`, `brand.md`), `design/ad-styles/glow-violet-1/` (style.json, backgrounds 3 formats, logo patch), `design/ad-layouts/headline-logo-1/` (layout.json, template.html), `scripts/render_ad.py` (Python + Chrome), pixel-hash test for the 27 approved creatives | Draft; being re-rendered by a parallel task |
| J | ReVerse `main` | private | `design/systems/revrs-ai/` (site extraction), `context/sources/brand/reverse-brand-manifesto.md` (brand knowledge) | Live |
| K | **`/Users/dk1/Creatives/reverse-brand/`** (67 MB) | local only | `final/` the 27 approved PNGs + contact sheet; `_source/` guide PDF, font zips, 29 reference creatives; `backgrounds/` restored glow + guide gradients; `fonts/`, `logo/`; `style.md` (measured brand values); `tools/render.py`, `compare.py`; `trial/`, `samples/`, `removed/` | Source of I |
| L | `/Users/dk1/Creatives/design/style-storage.md` | local only | Storage proposal of 2026-12-08 (see section 0) | Partly executed by I |
| M | Google Drive | private | Brand guide original, "Креативы (тест)" originals | Source of K |

### 1.2 Overlaps

- **Three renderers** for the same job: E (`generator.js`), B (`src/ads/render.mjs`), I (`render_ad.py`, from K's `render.py`).
- **Two ReVerse brand records:** B's `data/brand.json` and I's `design/brand/brand.md` + `style.json`; fonts stored three times (A's woff2 subsets, I's TTF, K's TTF + zips).
- **Two layout systems:** B's template folders (`layout.json` + `template.html` with playbook style names) and I's `ad-layouts/<name>-N/` (`layout.json` + `template.html` without colours). Same idea, different fields.
- K duplicates I (I was copied from K) and also holds material I deliberately left out (`_source/`, `trial/`, finals).

### 1.3 Contradictions to resolve

| # | Contradiction | Where | Proposed resolution |
| --- | --- | --- | --- |
| X1 | **Where brand lives:** "one `data/brand.json` in the engine" (PR #7, owner 2026-12-06) vs "private ReVerse `design/`" (L, executed in I) vs owner's current leaning "client profiles in the engine" | B, I, L | Section 2.1 |
| X2 | **Ad background colour:** B uses the landing's `#070c10`; the brand book and the approved 27 use `#0D0D0D` with violet glow | B vs I/K | Brand holds brand-book colours; landing and ad **styles** hold their own values (L's rule: no shared style file). B's brand.json values move to the landing style `design-c-1`. |
| X3 | **Ad language:** owner rule "Russian, verbatim from the landing" (2026-12-06) vs approved 27 have English headlines (2026-12-08) | B vs I | Locale is a field of the ad and of the landing; a bundle must pair same-locale creative and landing (check). Owner question Q4. |
| X4 | **Safe zone:** PR #7 forbids text/logo in the 9:16 bottom 35%; the approved 27 put the logo at y 1690–1739 in that zone | B vs I | Owner question Q5. |
| X5 | **Which visuals are current:** M1–M5 (F), PR #8 gallery (B), approved 27 (I) | F, B, I | Approved 27 are current (run `run_a0dd8c828b0f`); F and B's gallery become history. |
| X6 | **PR #8 review state:** one run reports code + security PASS at `adcdc4b`; a later inventory called it "no review" | B | Both true: Orca reviewers passed it, GitHub has no review. It needs a rebase anyway (section 4). |
| X7 | **Weights:** landing headings 700, ad headlines 500 | A vs I | Not a conflict: separate styles, per L. |

## 2. Proposal

### 2.1 Single home: client profiles in GxG-landings-engine

> **Superseded (2026-12-10) by [landing-tool-architecture.md](landing-tool-architecture.md).** Owner decision: client profiles live in a shared source of truth outside this engine, which only reads them; ad creatives and bundles belong to a sibling service.

**Recommendation:** every client gets a folder `clients/<client-id>/` in this repository. It holds the client's brand, styles, layouts, samples, ad and landing rows, bundles and experiments. Engine code (`src/`), engine-wide generic templates and tests never contain client data. A new client is a new folder, not a code change.

The one real cost is that this repository is **public** (ReVerse is private). Rule that makes it safe, enforced by `check` and CI:

- A profile holds **only material that is public anyway**: things that appear on the live site or in published ads (logo, fonts with an open embedding licence, colours, published copy, approved backgrounds). Everything else (brand guide PDF, raw originals, rejected trials, research) stays in Google Drive or the client's private repo, referenced by link in `sources.md`.
- `check` rejects in `clients/`: PDF, ZIP, PSD/AI/Figma exports, any image, font or other file over 5 MB, any video (`.mp4`, `.webm`) over 25 MB or outside `landings/assets/` (today's largest, `public/assets/asset10.mp4`, is 18.9 MB), a font folder without a licence file, and any path named `_source`, `trial`, `removed`.
- Unreleased ad copy is the one grey area (competitors can read it before launch): owner question Q1.

**Escape hatch, same schema:** the loader reads profiles from `clients/` by default, or from a directory named in `CLIENT_PROFILES_DIR`. A client whose materials must stay private keeps the identical folder in its own private repository and the engine is unchanged. This is also the fallback if Q1 is answered "private".

Alternatives considered:

| Option | Why not chosen as default |
| --- | --- |
| Brand and ad styles in private ReVerse (L, PR #17) | Works for one client; every new client needs its own repo wiring, and ads and landings split across two repos, which is today's problem. Kept as the escape hatch. |
| Make this repo private | Earlier finding (L): the owner's approval gate before previews relies on GitHub environment protection that private repos on the current plan do not give. |
| New private `client-profiles` repo | Clean privacy, but CI and Vercel previews need cross-repo access, and every change touches two repos. |
| Google Drive only | No exact version to pin, so a bundle cannot be rebuilt. Drive stays the home of originals. |

### 2.2 Folder and schema of a client profile

> **Superseded (2026-12-10) by [landing-tool-architecture.md](landing-tool-architecture.md).** Owner decision: client profiles live in a shared source of truth outside this engine, which only reads them; ad creatives and bundles belong to a sibling service.

```text
clients/<client-id>/                    lowercase, [a-z0-9-], e.g. reverse
  profile.json                          id, display name, default locale(s), site baseUrl,
                                        deploy target name, analytics project name (names only, no keys),
                                        default landing style, default ad style + layout, status
  sources.md                            links to originals (Drive, private repo); no files
  brand/
    brand.json                          brand-book colours by role, naming rules ("re:verse"),
                                        logo variants and when to use each, voice link
    logo/*.svg                          vector logos (raster only if no vector exists, marked as such)
    fonts/<family>/
      *.woff2 | *.ttf                   only the files actually used
      LICENSE.txt                       licence text as shipped (e.g. OFL.txt)
      font.json                         family, weights, unicode ranges, licence id (e.g. OFL-1.1),
                                        source URL, embedding allowed: true, checked date
  samples/
    samples.json                        reference creatives and landing screenshots: file or link,
                                        source, date, why it is a reference (small, public-safe only)
  ads/
    styles/<name>-<n>/                  style.json (colours, fonts, weights, sizes, tracking),
                                        backgrounds/<format>.png + provenance, preview.png
    layouts/<name>-<n>/                 client-only layouts: layout.json + template.html (no colours,
                                        no fonts), previews; shared layouts live in templates/ads/
    ads.csv                             one row = one ad (copy, locale, style, layout, cta_button)
    approved.json                       approved creative versions: id, inputs, render hash, storage key
  landings/
    styles/<name>-<n>/                  landing.css (tokens), template.html only if markup differs
    assets/                             photos, video used by this client's landings
    versions.csv                        landing rows (today's data/versions.csv) + column style
  bundles.csv                           bundle registry (section 2.4)
  experiments/<exp-id>.json             hypothesis, bundles, metric, dates, budget split, result
  lock.json                             sha256 of every published style/layout folder (section 2.3)
```

`clients/_template/` is a complete, fictional, public-safe profile used by tests and copied for onboarding.

Resolution order for a template: `clients/<id>/ads/layouts/<name>-<n>` first, then the engine's `templates/ads/<name>-<n>`. A client never edits a shared template; it copies it into its profile under a new name.

### 2.3 Versioning of ad and landing templates

Adopted from L (already used by PR #17):

- Every style and layout folder is named `<name>-<n>`: `glow-violet-1`, `headline-logo-1`, `design-c-1`.
- **A published version is never edited.** Any change makes `<name>-<n+1>`. Published means: used by an approved creative or a bundle that was ever live.
- **Brand files are inputs too.** A creative also depends on the logo and font files it uses, which live in `brand/` outside any style folder. They are versioned the same way: a published logo or font file is never replaced in place; a new logo is a new file name (`logo/white-2.svg`) and a style that wants it becomes `<name>-<n+1>`.
- Enforced in code: `lock.json` records the sha256 of each published style and layout folder **and of each published file in `brand/`**; `check` and CI fail if a locked folder or file changes or disappears. Publishing a version adds its hashes in the same commit.
- Rows are versions too: an ad row (`ads.csv` code) and a landing row (`versions.csv` code) pin a style and a layout by full name. Changing copy of a live row is blocked by the same lock (the bundle records the row hash at launch, section 2.4); a new copy makes a new row code.
- Shared engine templates in `templates/ads/` follow the same naming and lock.
- Output files are not committed; renders go to the S3 store (decided in PR #7) under `renders/<client>/<creative id>/…`, the approved ones are listed in `approved.json` with their hash, and comparison sheets for the owner go to Drive.

### 2.4 Bundles: definition, identity, tracking

> **Superseded (2026-12-10) by [landing-tool-architecture.md](landing-tool-architecture.md).** Owner decision: client profiles live in a shared source of truth outside this engine, which only reads them; ad creatives and bundles belong to a sibling service.

**Definition.** A bundle is one creative version and one landing version shown together to the same audience:

```text
bundle = client + ad row (code) + ad style-n + layout-n
                + landing row (code) + landing style-n
                + landing build_id at launch
                + approved render (creative id → sha256 of each format's PNG)
```

The approved render hash is the final guard: whatever input changes (row, style, layout, logo, font, background, renderer version), a bundle is tied to the exact pixels that were approved and shipped to Meta.

**Registry** `clients/<id>/bundles.csv`, one row per bundle:

| Field | Example | Rule |
| --- | --- | --- |
| `bundle_id` | `rv-e01-b02` | `<client short>-<experiment>-<n>`, `[a-z0-9-]`, unique, never reused |
| `experiment` | `e01` | Exists in `experiments/` |
| `ad_code`, `ad_style`, `ad_layout` | `budget-hook`, `glow-violet-1`, `headline-logo-1` | Exist; style/layout are locked |
| `landing_code`, `landing_style` | `budget`, `design-c-1` | Exist; same locale as the ad (fixes X3) |
| `launch_build_id` | from the deploy | Filled on launch, then immutable |
| `row_hashes` | sha256 of the ad and landing rows | Filled on launch; `check` fails if a live bundle's rows change |
| `inputs_hash` | sha256 over every file the creative render reads: ad row, style folder, layout folder, the brand logo and font files it references, background | Filled on launch; `check` fails if a live bundle's inputs change |
| `render_hashes` | sha256 of the approved PNG per format, from `ads/approved.json` | Filled on launch; a live bundle must point to an approved creative, and re-rendering it must reproduce these hashes |
| `status` | `draft` / `live` / `stopped` | `live` requires the fields above |

**Identity in the funnel.** The creative id becomes bundle-scoped: `utm_content = <bundle_id>-<format>`, for example `rv-e01-b02-9x16`. This replaces `<ad code>-<format>` from PR #7 section 8.1 and stays inside the same validation rule (`^[a-z0-9-]{8,60}$`, no 7-digit run), so `stats proof --marker` works unchanged. The same string is the **Meta ad name**, so Ads Manager spend and clicks (CSV export, decided in PR #7) join PostHog by one key. `utm_campaign` stays the landing row's campaign; the experiment id is in the registry, not in the URL.

What PostHog already receives on the landing (PR #4): `version` (landing code), `design_variant`, `build_id`, `utm_content`. So no new tracking field is needed; changes are:

- `design_variant` comes from the landing row's `style` (today it is the global `settings.designVariant`).
- A new read-only `stats bundles` question groups by `utm_content` prefix (bundle), format and `build_id`, joined with `bundles.csv`. A bundle whose events show a `build_id` other than its `launch_build_id` is flagged (landing changed mid-test).

**Experiment.** `experiments/<exp-id>.json` lists its bundles, the hypothesis, the primary metric (e.g. lead submit per click), start and stop dates and the budget split. Bundles of one experiment run at the same time (L's recommendation), so week and season do not bias the result. The result is written back to the file when the experiment stops.

### 2.5 Onboarding a new client without touching the engine

> **Superseded (2026-12-10) by [landing-tool-architecture.md](landing-tool-architecture.md).** Owner decision: client profiles live in a shared source of truth outside this engine, which only reads them; ad creatives and bundles belong to a sibling service.

1. Copy `clients/_template/` to `clients/<id>/` (later a `client:new` command does it).
2. Fill `profile.json`, `brand/`, at least one ad style + layout and one landing style, plus `sources.md`. Fonts need `font.json` and a licence file.
3. `npm run check -- --client <id>` validates schema, licences, the public-safe rule, locks, locales and bundles. CI runs it for every client.
4. Deploy target, site URL and analytics project are named in `profile.json`; their secrets are set as platform variables by the owner (names only in git).
5. Engine code, tests and shared templates are not edited. If onboarding needs an engine change, that is a separate engine task, not part of onboarding.

Proof of this rule: the second client (GxG itself, from web-design `GxG_style/`) is onboarded with zero changes under `src/` (acceptance criterion for the implementation task).

## 3. Migration plan

> **Superseded (2026-12-10) by [landing-tool-architecture.md](landing-tool-architecture.md).** Owner decision: client profiles live in a shared source of truth outside this engine, which only reads them; ad creatives and bundles belong to a sibling service.

Order matters: each step ends green and reversible; nothing is deleted before the copy is proven.

| Step | What | From → to | Proof | After |
| --- | --- | --- | --- | --- |
| 0 | Freeze: no new creative work in web-design or K; wait for the parallel PR #17 re-render task to finish | — | Its worker_done | — |
| 1 | Profile loader + move today's single client | `data/versions.csv`, `public/landing.css`, `templates/landing.html` (as `design-c-1`), `public/assets/` → `clients/reverse/landings/` | Build output byte-identical to `main` for every version; tests green | Old paths removed in the same PR |
| 2 | Rebase PR #8 onto profiles | `data/brand.json` → split: brand-book values to `clients/reverse/brand/brand.json`, landing values to `design-c-1`; `templates/ads/{product,service,event}` → engine shared, renamed `-1`; `data/ads.csv` → `clients/reverse/ads/ads.csv`; `ads-output/` not carried over (outputs leave git) | PR #8's 72 tests green after rename; gallery re-rendered to S3 or local, not committed | PR #8 merged or replaced by the new PR |
| 3 | Port the ReVerse kit | PR #17 `design/brand` (logo SVGs, Geist TTF + OFL), `ad-styles/glow-violet-1`, `ad-layouts/headline-logo-1` → `clients/reverse/` ; `render_ad.py` logic → engine renderer (Node) | The 27 approved creatives re-render: pixel hash equal to `approved-27.json`, or within a stated tolerance if the renderer differs (Q6) | ReVerse `design/ad-*` replaced by a README pointer (ReVerse PR) |
| 4 | Fonts once | A's woff2 subsets, I's TTF, K's TTF → one set per family in `clients/reverse/brand/fonts/` with `font.json` | Glyph-coverage test from PR #8 passes for all copy | Duplicates removed in steps 1–3 |
| 5 | Local folder K | `final/` 27 PNGs + sheet → S3 approved store and Drive "Креативы / эксперименты"; `_source/` → Drive only (already there, M); `style.md` → `brand.json` + style READMEs; `samples/` → `clients/reverse/samples/` (public-safe only); `trial/`, `removed/`, `tools/` → Drive archive | Hashes in `approved.json` match the stored PNGs | Owner deletes K after the check (Q7) |
| 6 | web-design | `tools/meta-banners/` → archived: README points to the engine; `docs/design/meta-banner-design-skills.md` (PR #5) → engine `docs/ads/design-methods.md` as reference | Engine renderer covers its formats | Close PRs #5, #6, #7 with a link; delete `tools/meta-banners/` in a later web-design PR |
| 7 | Second client | `GxG_style/` → `clients/gxg/` | Zero changes under `src/` | `GxG_style/` stays in web-design as GxG's site design source, or moves (Q8) |
| 8 | Bundles | `bundles.csv`, `experiments/`, `stats bundles`, `design_variant` from row style | First experiment with 2 bundles shows separate rows in `stats bundles` | — |

Not moved: ReVerse `context/sources/brand/` (brand knowledge, not design assets) and `design/systems/revrs-ai/` (site extraction research) stay in ReVerse; `sources.md` links them. Engine PRs #1 and #2 stay drafts (owner's earlier decision); if the owner later wants them in a test they become landing styles `design-a-1`, `design-b-1`. The untracked `docs/CATALOG-MIGRATION-PLAN.md` is the owner's or an earlier agent's local draft; its "theme = tokens only" idea is compatible with landing styles here (Q9).

## 4. Open questions for the owner (each with a recommended answer)

| # | Question | Recommended |
| --- | --- | --- |
| Q1 | This repository is public. Is it acceptable that ad copy and creatives are visible in git before an ad launches? | **Yes for ReVerse**: everything in the profile is published anyway within days, and originals stay in Drive. A client that needs secrecy uses the private-folder escape hatch. |
| Q2 | Approve client profiles in GxG-landings-engine as the single home for ad and landing designs (replacing the 2026-12-08 "private ReVerse" plan)? | **Yes**, with the public-safe rule and the escape hatch. |
| Q3 | PR #17 in ReVerse: merge it after the re-render task, or keep it as a draft source and close it after step 3? | **Merge it** when its task ends, so the approved kit is safe in git now; step 3 then copies from ReVerse `main` and leaves a pointer. |
| Q4 | Approved 27 are English, landings and PR #8 copy are Russian. Which language pairs in the first experiment? | **Locale is a field**; the first experiment uses Russian creatives with Russian landings (owner rule of 2026-12-06), English creatives wait for an English landing. |
| Q5 | In the approved 9:16 creatives the logo sits in the bottom 35% interface zone. Keep it or fix it? | **Fix in `headline-logo-2`** (logo above 65% line); keep `-1` as approved history. Stories/Reels UI covers that area. |
| Q6 | If the Node renderer cannot match the 27 approved PNGs pixel for pixel, what tolerance is acceptable? | **Visual equality** checked by the owner on a comparison sheet, plus a numeric limit (e.g. ≤0.5% pixels differ, no text shift); then the new hashes become the reference. |
| Q7 | After step 5, may the local folder `/Users/dk1/Creatives/reverse-brand` be deleted? | **Yes, after** hashes match and the Drive archive is confirmed; until then it stays. |
| Q8 | Should GxG itself be the second client (proof that onboarding needs no engine change)? | **Yes**; it is the cheapest real second brand. |
| Q9 | Is the local section-catalogue plan (`docs/CATALOG-MIGRATION-PLAN.md`, 2026-12-04) still wanted? | **Park it**: commit it as a draft for reference; it does not block profiles. |
| Q10 | Bundle id in `utm_content` and as the Meta ad name (`rv-e01-b02-9x16`) instead of `<ad code>-<format>`? | **Yes**: one key joins Meta and PostHog, and the stats rule is unchanged. |

### 4.1 Owner decisions (2026-12-09)

The owner approved the proposal and accepted the recommended answer to all ten questions:

| # | Decision |
| --- | --- |
| Q1 | Yes for ReVerse: ad copy and creatives may be visible in this public repository before launch. Only public-safe material enters `clients/`; originals stay in Drive. A client that needs secrecy uses the `CLIENT_PROFILES_DIR` private-folder escape hatch. |
| Q2 | Yes: `clients/<id>/` in GxG-landings-engine is the single home for ad and landing designs, replacing the 2026-12-08 "private ReVerse" plan, with the public-safe rule enforced by `check` and CI and the escape hatch. |
| Q3 | Merge ReVerse PR #17 when its re-render task ends; step 3 copies from ReVerse `main` and leaves a pointer there. |
| Q4 | Locale is a field of ads and landings. The first experiment pairs Russian creatives with Russian landings; English creatives wait for an English landing. |
| Q5 | Fix the 9:16 logo position in a new layout `headline-logo-2` (logo above the 65% line); `headline-logo-1` stays as approved history. |
| Q6 | Renderer tolerance: owner's visual check on a comparison sheet plus a numeric limit (≤0.5% of pixels differ, no text shift); the new hashes then become the reference. |
| Q7 | The local folder `/Users/dk1/Creatives/reverse-brand` may be deleted by the owner only after hashes match and the Drive archive is confirmed. |
| Q8 | GxG itself is the second client. |
| Q9 | Park the section-catalogue plan: commit `docs/CATALOG-MIGRATION-PLAN.md` as a draft for reference; it does not block profiles. |
| Q10 | `utm_content` and the Meta ad name are `<bundle_id>-<format>` (e.g. `rv-e01-b02-9x16`), replacing `<ad code>-<format>`. |

## 5. Out of scope

Implementation; any change to PR #17, PR #8, web-design or K now; Marketing API push; animation; secret values (only names appear here).

## 6. Implementation tasks

> **Superseded (2026-12-10) by [landing-tool-architecture.md](landing-tool-architecture.md).** Owner decision: client profiles live in a shared source of truth outside this engine, which only reads them; ad creatives and bundles belong to a sibling service.

Each task is one repository and one pull request, ends with a green `check`, and starts only after the owner's go. Order follows section 3; a task starts after the tasks it depends on are merged.

| Task | Repo | Step | Scope | Done when | Depends on |
| --- | --- | --- | --- | --- | --- |
| T1 | GxG-landings-engine | 1 | Profile loader (`clients/` or `CLIENT_PROFILES_DIR`), `clients/_template/`, public-safe rule and `lock.json` check in `check` and CI, move today's landing to `clients/reverse/landings/` (`design-c-1`) | Build output byte-identical to `main` for every version; tests green; old paths removed | Step 0 freeze |
| T2 | GxG-landings-engine | 2 | Rebase PR #8 onto profiles: split `data/brand.json`, shared templates renamed `-1`, `ads.csv` into the profile, `ads-output/` out of git | PR #8's tests green; PR #8 merged or replaced | T1 |
| T3 | GxG-landings-engine | 3 | Port the ReVerse kit from ReVerse `main` (brand, `glow-violet-1`, `headline-logo-1`) and the render logic into the Node renderer; `approved.json` | The 27 approved creatives re-render within the Q6 tolerance | T2, ReVerse PR #17 merged |
| T4 | ReVerse | 3 | Replace `design/ad-*` with a README pointer to the engine profile | Pointer merged; nothing else changed | T3 |
| T5 | GxG-landings-engine | 4 | One font set per family in `clients/reverse/brand/fonts/` with `font.json` and licence; drop duplicates | Glyph-coverage test passes for all copy | T3 |
| T6 | GxG-landings-engine | Q5 | New layout `headline-logo-2` with the 9:16 logo above the 65% line | Safe-zone test passes; `-1` unchanged under lock | T3 |
| T7 | none (storage) + GxG-landings-engine | 5 | Upload the 27 finals to the S3 approved store and Drive; archive `trial/`, `removed/`, `tools/` to Drive; public-safe `samples/` into the profile; record storage keys in `approved.json` | Hashes in `approved.json` match the stored PNGs; owner then decides on deleting the local folder (Q7) | T3 |
| T8 | web-design | 6 | `tools/meta-banners/` README points to the engine; close PRs #5, #6, #7 with a link | README merged, PRs closed | T3 |
| T9 | GxG-landings-engine | 6 | Copy `meta-banner-design-skills.md` to `docs/ads/design-methods.md` as reference | Doc merged | T8 |
| T10 | GxG-landings-engine | 7 | Onboard `clients/gxg/` from web-design `GxG_style/` (copied; `GxG_style/` stays in web-design) | Zero changes under `src/`; `check` green for both clients | T5 |
| T11 | GxG-landings-engine | 8 | `bundles.csv`, `experiments/`, `stats bundles`, `design_variant` from row style, `utm_content=<bundle_id>-<format>` (update section 8.1 of `meta-ad-creatives-design.md`) | An experiment with 2 bundles shows separate rows in `stats bundles` | T2 |
| T12 | GxG-landings-engine | Q9 | Commit the local `docs/CATALOG-MIGRATION-PLAN.md` as a draft | Doc merged with a "draft, parked" header | — |
