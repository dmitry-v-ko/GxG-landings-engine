# Meta ad creatives: implementation decisions

Date: 2026-12-06. This implements the approved CLI slice of the
[original design](https://github.com/dmitry-v-ko/GxG-landings-engine/blob/b9a2359d634afc1a1b797de057ec478af335cb9a/docs/decisions/meta-ad-creatives-design.md)
from draft PR #7, with the task brief's narrower allowed paths and these decisions:

- Export at 1080 CSS pixels, device scale 1: 1080×1080, 1080×1350 and
  1080×1920, both PNG and JPEG quality 95. All three formats are the default.
- ReVerse design C at `5408b18` owns colours, logo, imagery and fonts. One
  `data/brand.json` records paths, version and Geist/Geist Mono's SIL OFL 1.1
  licence. Cyrillic and Latin subsets are embedded. A real glyph-map check and
  Chromium's FontFaceSet checks reject fallback fonts and missing characters.
- All free-text ad fields and styles in the demo are Russian, verbatim from
  `data/versions.csv`. The coordinator clarified AC-9: `cta_button` is a Meta
  enum, checked separately; `SIGN_UP` matches the landing's beta signup.
- The demo uses `reverse-landing` background catalog entries with "brand's own
  asset" provenance and commit. It explicitly uses `AD_STORAGE=local` because
  S3 and OpenRouter credentials were not supplied; every manifest records why.
  S3 remains the default and missing configuration fails before rendering.
- The commercial stock source is Unsplash, restricted to the explicit catalog
  and its image host; redirects are refused. No stock download is needed for
  the demo. Generated backgrounds use OpenRouter's image API with inline
  base64 results. The operator must select a model and confirm its commercial
  licence; the demo does not guess a model or claim generation was tested live.
- A public gallery is an explicit projection: 18 images, template/format labels,
  four Meta fields and background source/licence. It contains no store metadata,
  links to private objects, scripts, forms or analytics. Only the team lead may
  publish that folder through home-coding's artifact-store runbook at
  `docs/runbooks/artifact-store.md`; no Vercel project or landing is changed.
- CSV export contains relative image keys, never presigned URLs or a Marketing
  API push. Manifests have stable creative IDs and destination UTM links only
  when the existing landing settings contain `baseUrl`.
- Retention keeps three completed renders per ad and unused backgrounds for
  30 days. Incomplete renders get a one-hour grace period so a concurrent render
  is not deleted while writing; failed retention does not fail a completed render.
- Landing engine/stats/studio files are outside this task's allowed paths.
  The small CSV dialect implementation therefore stays in `src/ads/schema.mjs`;
  existing landing tests remain unchanged. Studio UI and stats queries remain
  outside this CLI deliverable.

The prototype in `web-design` at `e68dc36` is the source of the renderer's
in-memory capture, image-header test helpers and fit-loop approach. It was
merged through web-design PR #1 (squash `ab71182`), not still unmerged as the
original design's section 13 said.

References: [OpenRouter image API](https://openrouter.ai/docs/guides/overview/multimodal/image-generation),
[Unsplash licence](https://unsplash.com/license),
[Geist licence](https://github.com/vercel/geist-font/blob/main/LICENSE).
Placement safe zones remain a final manual Ads Manager preview check.
