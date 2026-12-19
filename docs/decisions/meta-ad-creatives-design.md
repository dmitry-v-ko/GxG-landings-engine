# Design: Meta ad creatives generator

> **Superseded as a plan for this repository (2026-12-10).** Owner decision: Meta ad creatives are a separate sibling service that shares the client profile and the hypothesis; they are not part of the landing engine. See [landing-tool-architecture.md](landing-tool-architecture.md). The design below stays as input for that service.

Status: proposed (draft for owner review). The owner decided eight of the ten questions on 2026-12-06; two stay open (section 14). Date: 2026-12-06. Scope: design only, no code.

## 1. What it does

The landing studio turns one HTML template and a CSV of versions into static pages. The ad generator does the same for Meta (Facebook and Instagram) ads, and its output is images instead of pages:

```
data/ads.csv  ──┐                          ┌─► <key>/1x1.png   <key>/1x1.jpg
data/brand.json ├─► validate ─► compose ──►├─► <key>/4x5.png   <key>/4x5.jpg
templates/ads/* ┘   (schema,    HTML per   ├─► <key>/9x16.png  <key>/9x16.jpg
background ─────────  fit, safe  format,   └─► <key>/manifest.json (Ads Manager fields)
(generated|clipart)   zones)     Chromium            │
                                 screenshot          ▼
                                             AdStore (S3-compatible bucket)
```

- Input: the text of the ad: Meta's Ads Manager fields and the creative styles that appear on the image.
- Layout: a template places the styles. The user picks a built-in template or makes a custom one.
- Background: AI-generated or clipart. Text is HTML over it, never baked into the background.
- Output: every ad × format as PNG and as JPEG, saved in the file store, plus a manifest with the Ads Manager fields.
- Default formats: 1:1, 4:5, 9:16. Animation is a later stage; section 9 lists its extension points.

It lives in this repository, next to the landing engine. Reused as is: `escapeHTML` from `src/engine.mjs`, the studio server's token and loopback rules from `src/server.mjs`, and the CLI shape from `src/cli.mjs`. The landing functions below cannot be reused unchanged, so the design states what changes:

| Function | Why it does not fit today | Design |
| --- | --- | --- |
| `parseCSV(input)` | It throws on any header not in the landing `FIELDS` list | Add a second parameter with a default: `parseCSV(input, fields = FIELDS)`. Landings call it as now; ads pass `AD_FIELDS` from `src/ads/schema.mjs`. The quoting, line-break and row-length logic stays shared. |
| `toCSV(rows)` | It writes only the landing `FIELDS` and drops every other column | The same change: `toCSV(rows, fields = FIELDS)` |
| `render(template, row, …)` | It needs `row.blocks` and gathers all blocks at the first block's position. Its block pattern `[a-z]+` does not match `cta_text`, and it adds landing-only variables (`canonical`, `posthog_key`, …). | Not reused. A separate `renderAd(template, row, brand, format)` in `src/ads/templates.mjs` keeps each block in place, removes blocks with empty styles, matches `[a-z_]+`, and knows only the ad variables. It uses `escapeHTML` and keeps the same syntax (`{{style}}`, `<!-- block:style -->`) and the same errors for unknown variables. |

Changing `parseCSV` and `toCSV` is a backward-compatible edit to `src/engine.mjs`. The existing tests in `test/engine.test.mjs` must pass unchanged, and a new test covers the `fields` parameter.

## 2. Naming

The playbook's names are used everywhere: code, CSV headers, studio labels. Machine ids are the same names in snake_case. No other names are invented.

**Ad fields: set in Ads Manager, outside the image. Never rendered into the creative.**

| Playbook name | Field id | Notes |
| --- | --- | --- |
| Primary Text | `primary_text` | Put the main idea first |
| Headline | `headline` | Short phrase with the main offer. **Headline is not Header.** |
| Description | `description` | Not shown in every placement: never the only copy of important terms |
| CTA Button | `cta_button` | A clickable interface element. The value comes from Meta's list (stored as Meta's call-to-action type, shown with its label, e.g. `SHOP_NOW` = «Купить», `LEARN_MORE` = «Подробнее», `SIGN_UP` = «Зарегистрироваться») |

**Creative styles: text inside the image.** No style is mandatory globally: each template declares its own required and optional styles (section 4), and this is the only place the rule is defined.

| Playbook name | Style id | Role |
| --- | --- | --- |
| Header / Display | `header` | The main heading and the largest text: one idea |
| Subheader | `subheader` | Supports the Header |
| Body | `body` | Offer details in calm readable type |
| Highlight / Offer | `highlight` | Discount, price or benefit accent |
| Badge / Label | `badge` | Short label or tag |
| CTA Text | `cta_text` | A call to action inside the image. **Not a button.** |
| Caption / Subtitles | `caption` | Caption or subtitles on a contrasting plate |
| Disclaimer / Fine Print | `disclaimer` | Terms and limits: small but readable, next to the offer |

## 3. Input schema

One CSV row is one ad. `data/ads.csv` uses the same CSV dialect as `data/versions.csv` (UTF-8, quotes, line breaks in cells), so the studio's import/export and Excel/Google Sheets work unchanged.

| Column | Type | Rule |
| --- | --- | --- |
| `enabled` | `true`/`false` | Same as versions |
| `code` | slug | Unique; same regex as version `code` (lowercase latin, digits, hyphens, ≤48) |
| `name` | text | Studio label |
| `template` | template id | Must exist in `templates/ads/` |
| `formats` | `1x1\|4x5\|9x16` | Pipe list; subset of the template's formats; default all three |
| `landing_code` | version code or empty | Links the ad to a landing (section 8) |
| `primary_text`, `headline`, `description` | text | Ad fields; go to the manifest only |
| `cta_button` | Meta CTA type | From the allowed list in `src/ads/schema.mjs` |
| `header` … `disclaimer` | text | The eight styles; empty = not used |
| `background_source` | `generated` \| `clipart` | |
| `background_prompt` | text | Required when `generated` |
| `background_asset` | store key | Filled after generation or clipart pick; renders reuse it |

Validation (in `src/ads/schema.mjs`, run by `check`, build and studio save, so it is enforced in code):

- **Errors.** Unknown column; a style the chosen template does not declare; a style the template declares required but left empty; a `cta_button` outside the list; `generated` without a prompt; any URL anywhere except via `background_asset`.
- **Warnings, which do not stop a build.** Above Meta's recommended lengths: Primary Text 125 characters, Headline 40, Description 30. Check them against Ads Manager when implementing. Also warned: `highlight` without `disclaimer`; terms that appear only in `description`; `cta_text` that matches the `cta_button` label (the playbook keeps them apart).

Example row (Example 01 from the playbook):

```
code=morning-set  template=product  formats=1x1|4x5|9x16
primary_text=Найдите кофе, с которого хочется начинать день. В наборе — три сорта для разных настроений. На первый заказ набора — скидка 20% по коду MORNING.
headline=Найдите свой любимый кофе   description=Три сорта в одном наборе   cta_button=SHOP_NOW (Купить)
badge=НАБОР ДЛЯ ЗНАКОМСТВА   header=Хорошее утро начинается здесь.
subheader=Три сорта. Ваш новый кофейный ритуал.   highlight=−20% на первый набор
cta_text=Выберите свой вкус →
disclaimer=Скидка на первый заказ набора по коду MORNING. Не суммируется с другими предложениями.
```

Invalid: `header` empty on the `product` template (which declares `header` required), or `body` filled on the `event` template (which does not declare `body`). Both are errors.

## 4. Templates

### Format

A template is a folder `templates/ads/<id>/` with two files:

- `layout.json`: the contract.
  ```json
  {
    "id": "product",
    "name": "Товар",
    "formats": ["1x1", "4x5", "9x16"],
    "styles": { "required": ["header"], "optional": ["badge", "subheader", "highlight", "cta_text", "disclaimer"] },
    "safeZones": {}
  }
  ```
  `safeZones` may only make the default zones in section 6 stricter, never looser. `styles.required` may be empty. The three first templates all require `header`, following the playbook ("крупный Header считывается первым"), but that is their choice, not a global rule.
- `template.html`: one HTML file for all formats. The renderer sets `<html data-format="9x16">`, and CSS grid areas place the styles for each format. Styles are `{{header}}` etc. inside `<!-- block:header -->…<!-- /block:header -->`. A block whose style is empty is removed, so an unused style leaves no gap. Every text element carries `data-style="<id>"`, which the fit and safe-zone checks need. Brand values come in as CSS variables (`--brand-*`) from `data/brand.json`.

The same rules as landing templates apply: template HTML is trusted developer code, CSV is text. An unknown variable, a missing declared block, or a block for an undeclared style stops the build.

### First templates

Three templates, one per reference composition in the playbook:

| id | Reference | Styles | Primary format |
| --- | --- | --- | --- |
| `product` | Пример 01, MORNING Coffee | badge, header, subheader, highlight, cta_text, disclaimer | 4:5 feed |
| `service` | Пример 02, SPEAK Studio | badge, header, subheader, body, cta_text | 4:5 feed |
| `event` | Пример 03, FORMA Studio | badge, header, subheader, caption | 9:16 Stories |

The playbook's example texts become the seed rows of `data/ads.csv` and the visual tests. Their brands are fictional.

### Custom template

1. **Studio:** the new tab «Креативы → Шаблон» duplicates a built-in template under a new id. The owner edits `template.html` and the style checkboxes, which write `layout.json`. The preview shows all three formats with safe zones drawn over them.
2. **Files:** copy a folder, edit, then run `npm run ads -- check`.

Saving runs the same validation as a build and renders the seed row in every format. A template that overflows or covers a safe zone with sample text is not saved. There is no drag-and-drop editor, the same scope decision as for landings in `docs/intent.md`.

## 5. Backgrounds

```
BackgroundSource.resolve(row) → { key, width, height, provenance }
  generated: provider(prompt, size) → bytes → store.put("backgrounds/<sha256>.<ext>")
  clipart:   pick from catalog      → bytes → store.put("backgrounds/<sha256>.<ext>")
```

- **Content-addressed.** The key is the SHA-256 of the bytes, so re-renders reuse a background without generating again and nothing is stored twice. The row keeps `background_asset`, so a re-render is deterministic.
- **One background for all formats.** Generate at 1080×1920 or larger and crop with CSS `object-fit: cover` plus an optional focal point (`background_focus`, a later column if needed). A 9:16 source covers 1:1 and 4:5 by cropping.
- **Generation.** Decided (owner, 2026-12-06): an image model through OpenRouter. `src/ads/backgrounds.mjs` has one OpenRouter adapter. The key is `OPENROUTER_API_KEY`, the same variable name the Mastra platform uses, and the model id is `AD_IMAGE_MODEL`. Another provider later is another adapter. The prompt always adds "no text, no letters, no logos" because all text belongs to HTML, and it follows the `visual-generation` skill structure (section 13).
- **Clipart.** Decided (owner, 2026-12-06): one stock source whose licence allows commercial advertising use. The owner names the source (section 15). A catalog `data/clipart.json` lists images from it: `{ id, source, url, license, licenseUrl, attribution, commercialUse }`. Only entries with `commercialUse: true` can be picked.

**Licensing.** Every background has a provenance sidecar `backgrounds/<sha256>.json`: source, provider and model or clipart source, prompt, license, license URL, attribution, retrieval date. The build refuses a background without provenance. Clipart needs a license that allows commercial advertising use, so an "editorial use only" image is refused. Attribution, if required, goes to the manifest; it is never put silently into the image. Generated images follow the provider's terms. Some providers do not grant exclusive rights, and generated images may resemble existing works or people. Use no prompts that name real people, brands or artists. The owner confirms the commercial-use terms of the chosen OpenRouter model (section 15).

Owner photos as a background source: decided (owner, 2026-12-06) as a later addition, not part of the first build.

## 6. Rendering to PNG and JPEG

### Renderer choice

| Option | Cost | Risk |
| --- | --- | --- |
| **A. Playwright + headless Chromium** (chosen) | One dependency plus a browser download (~150 MB) | Heavier runtime image; Chromium versions drift (pin them) |
| B. Satori + resvg (HTML subset → SVG → PNG) | Small and fast, no browser | Only a CSS subset: grid and many properties are missing. A custom template would behave unlike the studio preview. Its JPEG needs another encoder. |

A is chosen because the input is "HTML on top of a background". Only a real browser renders custom templates the way the studio preview shows them, and Chromium produces PNG and JPEG natively. This is the criterion that forces the repository's first runtime dependency (section 7 adds the second). Landing commands keep working without a browser; only `ads` commands load Playwright.

### Pipeline (`src/ads/render.mjs`)

1. Compose HTML: `renderAd()` from `src/ads/templates.mjs` (section 1) with the row, brand variables and `data-format`. The background is inlined as a `data:` URL taken from the store, so the page makes no network calls.
2. Open one page per format with the viewport at the exact pixel size and `deviceScaleFactor: 1`:

   | Format | Size (px) | Placements |
   | --- | --- | --- |
   | `1x1` | 1080×1080 | Feed |
   | `4x5` | 1080×1350 | Feed (mobile) |
   | `9x16` | 1080×1920 | Stories, Reels |

3. Block the network twice. The page carries `Content-Security-Policy: default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'`, and Playwright aborts every request that is not a `data:` URL (`page.route('**', abort)`). Fonts and the background are inlined as `data:` URLs, so nothing needs the network. This stops a template or a URL in the content from fetching anything.
4. Wait for `document.fonts.ready` and for every image to decode. Check that every `data-style` element uses its declared font with `document.fonts.check`, so a silent fallback font fails the render.
5. **Fit.** Every `data-style` element must have `scrollHeight <= clientHeight` and `scrollWidth <= clientWidth`. If text does not fit, the text block's font size shrinks in 5% steps, as in the earlier banner generator (section 13). The shrinking stops at the template's floor: `minFontPx` in `layout.json`, by default 75% of the designed size and never below 24 px for Disclaimer. Text that still does not fit at the floor fails the render with "text does not fit: <style> in <format>". Text never becomes unreadably small.
6. **Safe-zone check.** No `data-style` element's bounding box may enter the unsafe zone of its format. Failure names the style and the format.
7. Capture twice from the same page: `screenshot({ type: 'png' })` and `screenshot({ type: 'jpeg', quality: 95 })`. The buffers stay in memory and go straight to the store; nothing is written to disk.

Steps 5 and 6 are code, not advice: the preview in Ads Manager remains a manual final look, as the playbook says.

### Fonts

Fonts are self-hosted `woff2` files with Cyrillic coverage under an open licence (OFL), placed in `public/fonts/` and declared in `data/brand.json`. The studio preview and the renderer use the same files; the renderer inlines them as `data:font/woff2;base64,…`, the way GxG Slides embeds its fonts. No font CDN is used at render time, so output does not change when a CDN does. Header/Display uses the brand's display face. Body, Caption and Disclaimer use the text face, and Disclaimer is at least 24 px at 1080 width ("small but readable").

### Safe zones

These are the defaults in `src/ads/formats.mjs`, as a share of the canvas. Every zone records its source and the date it was checked (`source`, `checkedAt`), the way `sizes.json` does in the earlier banner generator. Re-check them in Ads Manager's placement preview before a campaign.

| Format | Keep free of text | Basis |
| --- | --- | --- |
| `1x1`, `4x5` | 5.5% of the shorter side on every edge | Not an official Meta zone. It is a technical margin for crops and rounded corners, taken over from the earlier generator. |
| `9x16` (Stories and Reels) | Top 14%, bottom 35%, left and right 6%. At 1080×1920 text stays inside y 269–1248 and x 65–1015. | Meta Ads Guide pages for Instagram Stories and Reels, checked 2026-12-02 in the earlier generator. Reels' caption, CTA Button and action column set the bottom. One render serves both placements, so the stricter Reels zone applies. |

The studio preview draws these zones; the export never contains them. Caption/Subtitles sits on a contrasting plate (a template rule, checked by eye in review).

## 7. Storage

### Interface (`src/ads/store.mjs`)

```js
// keys are relative to the configured prefix
put(key, bytes, { contentType, metadata? }) → { key, size, etag }
get(key) → Uint8Array | null
url(key, { expiresIn = 3600 }) → string   // presigned GET; the bucket stays private
delete(key) → void                        // only within the prefix
list(prefix) → AsyncIterable<{ key, size, lastModified }>   // for retention
```

There are two implementations behind one config loader, the same pattern as `createSignalArtifactStore` and `loadSignalArtifactStoreConfig` in the Mastra repository (`mastra/src/mastra/domains/signal-intelligence/composition.ts`, `adapters/artifact-store-config.ts`):

- `S3AdStore`: any S3-compatible endpoint (a Railway bucket now, the Hermes VPS later, or Supabase S3).
- `LocalAdStore`: a directory, for tests and offline development only.

### Configuration (names only; values live in `.env` or the platform's variables)

| Variable | Meaning |
| --- | --- |
| `AD_STORAGE` | `s3` (default) or `local` |
| `AD_S3_ENDPOINT`, `AD_S3_REGION` (default `auto`), `AD_S3_BUCKET` | Where the bucket is |
| `AD_S3_ACCESS_KEY_ID`, `AD_S3_SECRET_ACCESS_KEY` | Credentials |
| `AD_S3_FORCE_PATH_STYLE` | `true` for self-hosted endpoints (MinIO/Garage on the VPS) and Supabase, as Mastra does for signal artifacts |
| `AD_S3_PREFIX` | Default `ad-creatives` |
| `AD_LOCAL_DIR` | Absolute path, `local` mode only |
| `AD_RETENTION_RENDERS` | Renders kept per ad; default 3 (decided, owner, 2026-12-06) |
| `AD_S3_FORBIDDEN_BUCKETS` | Buckets of other systems this generator must never use |

Guards enforced at startup, copied from Mastra:

- `local` together with `NODE_ENV=production` throws, because local disk is forbidden in production.
- `s3` mode with any variable missing throws; there is no silent fallback to disk.
- `AD_S3_BUCKET` equal to a bucket used by another system, such as the Mastra company context or signal artifact buckets, throws. The deny-list comes from `AD_S3_FORBIDDEN_BUCKETS` (comma-separated bucket names).

**Moving from Railway to the Hermes VPS** means running an S3-compatible server on the VPS, copying the objects once (`rclone sync`), and changing `AD_S3_ENDPOINT`, `AD_S3_BUCKET`, the credentials and `AD_S3_FORCE_PATH_STYLE`. No code changes. Keys are relative and URLs are presigned on demand, so no absolute URL is stored that would break.

S3 client: `@aws-sdk/client-s3` with `@aws-sdk/s3-request-presigner`. These are the libraries `@mastra/s3` builds on, and the alternative is hand-written SigV4 signing that nobody else maintains. They are only loaded by `ads` commands.

### Key layout

```
<prefix>/
  backgrounds/<sha256>.<png|jpg|webp>       content-addressed, shared by all ads
  backgrounds/<sha256>.json                 provenance (licence, source, prompt)
  renders/<ad_code>/<render_id>/<format>.png
  renders/<ad_code>/<render_id>/<format>.jpg
  renders/<ad_code>/<render_id>/manifest.json
```

`render_id` is `YYYYMMDDTHHMMSSZ-<6 hex>`, so the IDs sort by time. `manifest.json` holds the row as rendered: the Ads Manager fields, template id, brand hash, background key, the fit and safe-zone results, and each file's size and SHA-256. A render is immutable once its manifest is written; the manifest is written last, so a render without one is incomplete and can be deleted.

### Retention

Decided (owner, 2026-12-06): 3 renders per ad, unused backgrounds removed after 30 days. The Railway bucket is small and size-limited. `npm run ads -- prune` keeps the latest `AD_RETENTION_RENDERS` renders per ad and deletes older ones and incomplete ones. It also deletes backgrounds that are older than 30 days and referenced by no kept manifest. `--dry-run` lists what would go. It deletes only under the prefix. It runs after each render by default, and a failed prune never fails the render.

## 8. Connection to the landing generator

| What | How |
| --- | --- |
| Brand | A new `data/brand.json` holds name, colors, the two fonts and the logo asset. Ad templates read it now. Landing CSS can adopt it later, but that is not part of this task. |
| Content | `landing_code` links an ad to a row in `versions.csv`. The manifest then gets the destination URL `<baseUrl>/v/<code>/` with `utm_source=meta&utm_medium=paid_social&utm_campaign=<that row's utm_campaign>&utm_content=<creative id>`. Attribution is defined in section 8.1. The studio can prefill an ad from a landing as a suggestion the user edits: `title`→`header`, `promise`→`subheader`, `offer`→`body`, `cta`→`cta_text`. |
| Studio | A third top-level mode «Креативы» next to «Версии», «Редактор», «Шаблон». It has the ad table, a row editor grouped into "Поля объявления (Ads Manager)" and "Стили креатива", a three-format preview with safe-zone overlays, a background picker, and a «Сгенерировать» button. The same loopback-only server, session token and revision checks apply (`/api/ads/*`). |
| CLI | `npm run ads -- check`, `npm run ads -- render [--ads a,b] [--formats 9x16]`, `npm run ads -- prune [--dry-run]`, `npm run ads -- export`. `export` writes a CSV of the Ads Manager fields with presigned image URLs for manual upload. Output is JSON for agents, as `build` does. |
| Tests | `node --test`, the same as now. |

Files a builder will touch:
- New: `src/ads/{schema,templates,backgrounds,render,store,formats}.mjs`, `src/ads/cli.mjs` (or a subcommand in `src/cli.mjs`), `templates/ads/{product,service,event}/`, `data/ads.csv`, `data/brand.json`, `data/clipart.json`, `public/fonts/`, `test/ads-*.test.mjs`.
- Edited: `src/engine.mjs` (the `fields` parameter of `parseCSV` and `toCSV`), `src/stats.mjs` (the `creatives` question and the shared id rule, section 8.1), `studio/*`, `src/server.mjs` (routes), `package.json` (dependencies, `ads` script), `README.md`.

### 8.1 Creative id and attribution

Today's code cannot tell two creatives of one landing apart:
- `stats traffic` groups by `version`, `utm_source` and referrer only, so every Meta creative of one landing falls into one row.
- `stats proof` accepts only a marker matching `^[a-z0-9-]{8,60}$` with no seven digits in a row (hyphens ignored), so an id with a dot, such as `morning-set.1x1`, is rejected.

The landing page itself (`public/landing.js`) already sends `utm_content` with every event when the value passes its filter. That filter allows `[\p{L}\p{N} _.|:-]`, at most 100 characters, and no phone-like group of 7–15 digits. So the data arrives; only the id and the queries need designing.

**Creative id.** The id is `<ad code>-<format>`, for example `morning-set-1x1`, `morning-set-4x5` or `morning-set-9x16`. It is sent as `utm_content`.
- **One id per ad and format, not per render.** A re-render of the same creative keeps its id and its statistics.
- **The rule.** The id must match the `proof` marker rule exactly: `^[a-z0-9-]{8,60}$` and not `/\d(-*\d){6}/`. That rule moves from `parseStatsArgs` into an exported `isCreativeId(value)` in `src/stats.mjs`, used by both `stats proof` and `src/ads/schema.mjs`.
- **Validation.** An ad code is valid only if `isCreativeId` accepts the id of every format the row requests. `ad code` is at most 48 characters, so the id is at most 53. A short code such as `ab` (`ab-1x1`, 6 characters) is rejected with the message "the creative id must be 8–60 characters"; a code with a long digit run is rejected as phone-like.
- **What it passes.** Any id that passes this rule also passes the landing page filter, which is looser, so it reaches PostHog unchanged.

**Stats.** A new question `creatives` in `src/stats.mjs`, built with the existing `funnel` helper:

```
creatives: funnel("properties.version AS version, properties.utm_content AS creative",
                  "version, creative")   -- with the extra condition properties.utm_source = 'meta'
```

`funnel` gets an optional extra-condition argument, so the other questions do not change. The output adds `click_rate`, `lead_rate` and `insufficient_data`, like `versions`. This keeps creatives of the same landing in separate rows. The `traffic` question stays as it is.

**Proof.** `npm run -s stats -- proof --marker morning-set-9x16` works with no change to `proof`, because the id satisfies its marker rule. A test click uses `utm_source=qa&utm_content=<creative id>`, which the funnel queries already exclude.

**Tests.** Unit tests cover:
- `isCreativeId` accepts every seed creative and rejects `morning-set.1x1`, `ab-1x1` and `ad-1234567-1x1`;
- the `creatives` query groups by creative;
- `parseStatsArgs` behaves as before.

## 9. Animation: extension points only

- `layout.json` may later declare `"motion": { "duration": 6, "fps": 30 }`. Static templates simply leave it out.
- The renderer is `render(job) → Output[]` where `Output = { format, type, bytes }`. Today `type` is `png` or `jpeg`; later `mp4` is added by capturing frames from the same page, driven by a CSS variable `--t`, and encoding them. The HTML, fit and safe-zone checks stay the same and run on the last frame.
- The key layout already allows more files in a render folder (`<format>.mp4`); the manifest lists outputs as an array.
- Caption/Subtitles is a style today and becomes a timed track then. Nothing else is designed now.

## 10. Failure modes

| Failure | Handling |
| --- | --- |
| Text overflows its box | The render fails and names the style and format; nothing is stored |
| Text enters a safe zone | The render fails the same way |
| Font missing or falls back | The render fails before capture |
| Background generation fails or times out | The row errors and the other rows go on; no partial render is stored |
| Background without provenance | Refused |
| Bucket unreachable or full | `put` errors and the render is marked failed. The command exits non-zero and suggests `prune`. |
| Crash midway | No manifest is written; `prune` removes the leftovers |
| Template fetches a URL | The request is blocked; the template check reports it |
| Wrong config in production | The process refuses to start (the guards in section 7) |

## 11. Threats (the task names no critical part; this is a short list)

| Asset | Entry | Abuse | Control |
| --- | --- | --- | --- |
| Bucket credentials | Env, logs | Leak through manifest, error text or the studio | Names only in docs. Values are never logged or sent to the browser; only presigned URLs leave the server. |
| Other systems' buckets | Config | Writing to or pruning the Mastra buckets | The deny-list guard; `delete` and `prune` work only within the prefix |
| Render machine | Template or CSV content in Chromium | SSRF or local file read | All network blocked; content escaped; templates are trusted code |
| Ad text | CSV | HTML injection | `escapeHTML` as for landings |

## 12. Acceptance criteria and test levels

| # | Criterion | Level |
| --- | --- | --- |
| 1 | Schema accepts the three playbook examples and rejects the invalid row in section 3 | Unit (`test/ads-schema.test.mjs`) |
| 2 | Template check: unknown variable, undeclared style, missing block for a declared style → error; a template with empty `styles.required` is accepted | Unit |
| 3 | Each seed ad renders in all its formats as PNG and JPEG of the exact pixel size | Integration with Chromium; checks the image header for dimensions and type |
| 4 | Overlong `header` → fit error; text placed in the Reels bottom zone → safe-zone error | Integration |
| 5 | No network request leaves the render page | Integration (count of route events) |
| 6 | Store: put/get/url/delete/list behave the same in `S3AdStore` and `LocalAdStore`; `local` throws when `NODE_ENV=production` | Unit (local, config guards); contract test against a local S3-compatible server in CI |
| 7 | Key layout and immutability: manifest written last; prune keeps N and removes incomplete renders | Unit on `LocalAdStore` |
| 8 | `landing_code` yields the right destination URL and UTM; every creative id passes `isCreativeId`; `stats creatives` separates two creatives of one landing | Unit |
| 8a | `parseCSV`/`toCSV` with `AD_FIELDS` round-trip an ad row; the existing landing tests pass unchanged | Unit |
| 9 | Studio: edit row → preview three formats → render → links appear | End-to-end (manual or browser QA, as for landings) |
| 10 | Seed creatives look right in Ads Manager's placement preview | Manual, by the owner |

## 13. Prior work: what is reused, what is replaced

Three earlier pieces of work were read (read-only) before this design was finished.

### Meta banner generator (`web-design`, commit `e68dc36`, branch `dmitry-v-ko/f-mx65f2gd`, unmerged)

`tools/meta-banners/` takes one JSON config to in-memory HTML, then Playwright Chromium to PNG and JPEG for five sizes, with 15 tests (`test/generator.test.js`). It is the closest prior work and proves the rendering approach.

| Reused | How |
| --- | --- |
| Playwright Chromium, pinned (`playwright` 1.58.2), `deviceScaleFactor: 1`, `page.screenshot` for PNG and JPEG | Same renderer and the same capture calls (section 6) |
| The eight style names from the playbook and `data-block="<name>"` on each element | Same names. The marker becomes `data-style` and ids are snake_case (`cta_text`), matching `versions.csv` columns. The earlier tool used kebab `cta-text`. |
| Rejecting the four Ads Manager fields inside the creative with a hint ("Headline ≠ header") | Same rule. Here those fields are also accepted as their own columns, because the manifest needs them. |
| CSP `default-src 'none'`, backgrounds inlined as `data:` URLs, image decode check, `cover` crop | Same (sections 5 and 6) |
| `sizes.json` as the single source of sizes, with `source` and `checkedAt` on the safe zone | The same idea in `src/ads/formats.mjs`; the 9:16 zone (14/35/6/6%) and the 5.5% margin are taken over |
| Font-size shrink loop in 5% steps, then a clear "shorten the text" error | Kept, with a floor per template, so Disclaimer stays readable; the earlier tool went down to 10 px |
| Render everything, validate, and only then write | Kept: nothing is stored unless every format passed; the manifest is written last |
| Tests on real image headers, pixels and DOM boxes | The same test style for criteria 3–5 in section 12 |

| Replaced | Why |
| --- | --- |
| One fixed layout (a single text column) | The brief requires several templates and custom ones (section 4) |
| Local output folder `_output/meta-banners/` | Local disk is forbidden in production; output goes to the store (section 7) |
| Fonts installed on the machine, with a silent fallback | Results differed between operating systems; fonts are now bundled, inlined, and a fallback fails the render |
| A user-supplied background file or a CSS colour only | Generation and a licensed clipart catalog with provenance (section 5) |
| JSON config per banner, no Ads Manager fields | A CSV row per ad, edited in the studio, with the Ads Manager fields in the manifest (section 3) |
| A separate `package.json` in another repository | The generator lives in this repository next to the landings, sharing brand, studio and CLI (section 8) |

### GxG Slides (`/Users/dk1/go/GxG Slides`, `main` at `9906a34`)

Its export is PDF only. `scripts/export-pdf.sh` serves the deck over a local HTTP server, screenshots every slide with Playwright at 1920×1080 and joins the PNGs into a PDF; `deck-stage.js` adds print CSS for the browser's "Save as PDF". No in-browser PNG or JPG export (canvas or `html-to-image`) was found on any branch.

- **Reused:** the Playwright screenshot approach, which confirms option A in section 6, and the practice from `presentations/src/build.py` of inlining fonts and images as `data:` URLs.
- **Not reused:** the local HTTP server, which inlining makes unnecessary, and PDF, which Meta ads do not use.

### Mastra v2 skills (`ai/skills/paper-carousel`, `ai/skills/visual-generation`)

- **`visual-generation`** structures a generation prompt as: idea, style, colour scheme, text on the visual, format, what to avoid. It also saves the prompt and parameters next to the result.
  - **Reused:** that structure as the fields of `background_prompt` and of the provenance sidecar. "Text on the visual" is always "none", because all text is HTML.
  - **Not reused:** the provider registry it points to (`config/visual-providers.yaml`), which does not exist in that repository. Provider settings stay in this generator's environment variables.
- **`paper-carousel`** authors slides as HTML artboards in the Paper desktop app over its local MCP server, checks them by screenshot, and exports PNG, JPG or MP4.
  - **Reused:** its size presets, which confirm 1080×1080, 1080×1350 and 1080×1920, and the loop "render → screenshot → look → fix" for the studio preview.
  - **Not reused:** Paper itself, because it needs a desktop app running with a file open. That does not fit a headless renderer or a server.
  - **For later:** Paper's MP4 export is one option to compare when animation starts (section 9).

## 14. Owner decisions and open questions

### Decided (owner, 2026-12-06)

The owner accepted these recommendations as written:

1. **Image generator:** an OpenRouter image model; another provider later is one more adapter (section 5).
2. **Clipart:** one stock source whose licence allows commercial advertising use, listed in `data/clipart.json` (section 5).
3. **Owner photos:** a later addition, not in the first build. It will be an upload into the same content-addressed store with "owner's own" provenance.
4. **Where rendering runs:** locally, on the owner's Mac through the studio and CLI, always writing to the S3 bucket. A hosted service later is a deployment with the same variables.
5. **Meta Marketing API:** no push now. `npm run ads -- export` writes a CSV and image links for manual upload in Ads Manager.
6. **Retention:** 3 renders per ad, unused backgrounds removed after 30 days (section 7). Revisit on the Hermes VPS.
7. **Brands:** one `data/brand.json`. Several brands later add a key segment (`renders/<brand>/<ad_code>/…`).
8. **Formats:** all three (1:1, 4:5, 9:16) by default; a row can narrow `formats`.

### Open (each with a recommended answer)

9. **Export at 1080 px wide or at 1440 px?** Meta's Ads Guide now recommends 1440×1440, 1440×1800 and 1440×2560 (found by the earlier generator, 2026-12-02); 1080 is still accepted. *Recommended:* design templates at 1080 CSS pixels and render with `deviceScaleFactor` 4/3, giving 1440-wide files from the same layout. This is one number in `formats.mjs`; keep 1080 only if the bucket's space is the tighter limit.
10. **Keep the earlier generator's 1.91:1 sizes (1200×628, 1080×566)?** *Recommended:* include them in the formats registry but not in the defaults, since the brief names three formats. A row can request them through `formats`.

## 15. Before implementation

A builder can start once these are in place.

**Owner answers**
- Question 9 (1080 or 1440 output) and question 10 (1.91:1 sizes optional or not).
- Which stock source is the clipart source (decision 2 names the kind, not the source).
- Which OpenRouter image model, and the owner's confirmation that its terms allow commercial advertising use. *Recommended:* a model that outputs 9:16 at 1080×1920 or larger.
- Fonts for `data/brand.json`: one display face and one text face with Cyrillic, under the OFL or a licence allowing embedding.

**Values to confirm in Ads Manager's placement preview** (can run in parallel with the build, before the first real campaign)
- The 9:16 safe zone (top 14%, bottom 35%, sides 6%), checked by the earlier generator on 2026-12-02.
- The recommended lengths used for warnings: Primary Text 125, Headline 40, Description 30 characters.
- The CTA Button values and their Russian labels (`SHOP_NOW`, `LEARN_MORE`, `SIGN_UP`).

**Accounts and keys the owner puts in place** (names only; values go into the local `.env`, never into the repository)
- A Railway bucket for ad creatives, separate from every Mastra bucket: `AD_S3_ENDPOINT`, `AD_S3_REGION`, `AD_S3_BUCKET`, `AD_S3_ACCESS_KEY_ID`, `AD_S3_SECRET_ACCESS_KEY`, `AD_S3_FORCE_PATH_STYLE`.
- The names of the buckets the generator must never touch: `AD_S3_FORBIDDEN_BUCKETS`.
- An OpenRouter key with access to the chosen model: `OPENROUTER_API_KEY`, plus `AD_IMAGE_MODEL`.
- For destination links: `baseUrl` in `data/settings.json` (empty today). Until it is set, `export` writes no destination URL.

Optional variables with defaults: `AD_STORAGE` (`s3`), `AD_S3_PREFIX` (`ad-creatives`), `AD_RETENTION_RENDERS` (3); `AD_LOCAL_DIR` is used only in tests and offline development.

## Decisions recorded here

- Rendering: Playwright + Chromium (section 6).
- Storage: an S3-compatible interface following the Mastra pattern; no local disk in production (section 7).
- Data: CSV rows plus template folders, the same model as landings (sections 3–4).
- Owner decisions of 2026-12-06: OpenRouter image model, one commercial-use stock source, owner photos later, local rendering writing to S3, CSV export instead of the Marketing API, retention of 3 renders and 30 days, one brand, three default formats (section 14).
- Prior work: the web-design banner generator is the base for rendering; its layout, local output and system fonts are replaced (section 13).
