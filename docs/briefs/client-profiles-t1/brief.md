# Brief: client profiles, task T1 (GxG-landings-engine)

Source: `origin/main:docs/decisions/client-profiles-and-bundles.md`, sections 2.1, 2.2, 2.3, 3 step 1, 6 row T1 (owner approved 2026-12-09).

## Goal

One pull request to GxG-landings-engine after which the engine reads its single client (ReVerse) from `clients/reverse/` (or from the directory in `CLIENT_PROFILES_DIR`), `npm run check` and CI reject non-public-safe files and changed locked files in the profiles directory, and `npm run build` produces the same bytes as `main` for every row of `data/versions.csv`.

## Scope (verbatim from section 6, T1)

Profile loader (`clients/` or `CLIENT_PROFILES_DIR`), `clients/_template/`, public-safe rule and `lock.json` check in `check` and CI, move today's landing to `clients/reverse/landings/` (`design-c-1`). Done when: build output byte-identical to `main` for every version; tests green; old paths removed.

## Out of scope

- Every other task of section 6: ads, `data/brand.json`, `templates/ads/`, PR #8 rebase (T2), ReVerse kit port (T3), font consolidation (T5), bundles, experiments, `stats bundles`, `design_variant` from row style (T11).
- ReVerse repository and its PR #17; web-design; local folder `/Users/dk1/Creatives/`.
- Deploy (no `npm run deploy`, no Vercel action), secrets, `client:new` command, `--client` flag of `check` (section 2.5 step 3 is a later onboarding step; T1 checks every profile found).
- Any change to rendered HTML, CSS, JS, assets or build manifest content beyond what the move forces.

## Critical parts

- **Gates:** the public-safe and lock checks in `npm run check` and in both workflows (`.github/workflows/preview.yml`, `deploy.yml`, which already run `npm test` and `npm run check`). A gate that silently passes is the main risk, so every rejection has its own failing-path test.
- **Exposure:** the repository is public. No brand guide PDF, raw originals, rejected trials, research or secrets may be committed; `clients/_template/` is fictional.

## Defaults chosen (and why)

1. **What moves:** `data/versions.csv` → `clients/reverse/landings/versions.csv`; `public/landing.css` → `clients/reverse/landings/styles/design-c-1/landing.css`; `templates/landing.html` → `clients/reverse/landings/styles/design-c-1/template.html`; `public/assets/*` → `clients/reverse/landings/assets/`. These are the four paths named in section 3 step 1 and the schema in 2.2. Why: the decision names exactly these.
2. **What stays engine-wide:** `public/landing.js` (behaviour code, not client data), `data/settings.json`, `src/`, `studio/`. Why: section 2.1 keeps engine code out of profiles; settings are not in the step 1 list. Adding a `style` column to `versions.csv` is not required in T1 (it drives `design_variant`, which is T11); if the builder adds it, byte-identity still rules.
3. **Byte-identical proof:** a script or test builds every row of `origin/main`'s `data/versions.csv` (7 rows today, all enabled) on `main` and on the branch with the same target (`local`) and environment, and compares every output file. Only the values that are random or time-based on `main` itself are normalised: the build id (timestamp + uuid, in the directory name, in HTML and in `manifest.json`) and `manifest.createdAt`. Everything else, including `templateHash`, `tableHash` and the list of copied assets, must match byte for byte. Why: two builds of `main` already differ in those two values, so they cannot be part of the proof.
4. **Public-safe rule = exactly section 2.1 list**, applied to every file under the profiles root (`clients/` or `CLIENT_PROFILES_DIR`), `_template` included: PDF, ZIP, PSD, AI, Figma exports (`.fig`), any file over 5 MB (video excepted), any `.mp4`/`.webm` over 25 MB or outside `<client>/landings/assets/`, a folder holding `.woff`/`.woff2`/`.ttf`/`.otf` without a `LICENSE*`/`OFL*` file, any path segment named `_source`, `trial` or `removed`. Matching is case-insensitive on extension and segment. Size limits are bytes: 5 MB = 5 × 1024 × 1024, 25 MB = 25 × 1024 × 1024. Why: decision text, nothing added.
5. **Today's fonts:** the Geist woff2 subsets in `public/assets/` (`asset12–22.woff2`) land in `landings/assets/`, a folder that then holds fonts, so the move must add the OFL licence text there. Font consolidation itself stays T5.
6. **`lock.json`:** one per profile at `clients/<id>/lock.json`, mapping a path relative to the profile to a sha256 (of the file, or of a folder computed from its sorted relative paths and file contents). `check` fails if a locked entry's hash differs or its path is missing. `design-c-1` is published (it is live), so `clients/reverse/lock.json` locks `landings/styles/design-c-1`. A missing `lock.json` means nothing is locked. Why: section 2.3; the folder hash method is the builder's choice but must be deterministic and documented.
7. **`CLIENT_PROFILES_DIR`:** an absolute or repo-relative path; when set, the loader, `check` and `build` use it instead of `clients/`, and the same public-safe and lock rules apply there.
8. **Studio and server** keep working on the moved files (they read and write `data/versions.csv` and `templates/landing.html` today). Why: "old paths removed" would otherwise break them.
9. **Documentation:** `README.md` and the Studio hint "Локальные файлы положите в public/assets/" are updated to the new paths.

## Remaining ambiguity

- Which client the build uses when more than one profile exists is not decided; T1 has only `reverse` (plus `_template`, which is never built). Default: build reads `clients/reverse/` and `_template` is skipped by build but validated by `check`.
