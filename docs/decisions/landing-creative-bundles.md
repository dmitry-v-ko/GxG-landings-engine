# Landing and creative bundles

The running pilot uses the append-only Supabase journal approved on December 19, 2026. The Hermes
`marketer` profile works with reVerse through two independent Hub connectors. The
[running setup](../runbooks/hermes-engine.md#running-setup) describes the deployment.

## Roles and sources of truth

| Data | Owner (single source of truth) | Form |
| --- | --- | --- |
| Hypothesis (key, statement, target metric, expected change, status) | bundle agent | same table, kind `hypothesis`; a status change is a new row |
| Pair, run | bundle agent | table `public.landing_creative_bundles`, append-only, one row per record |
| Landing page version | landing generator | published URL plus version (`code@commit/deployment`) |
| Creative version | [creative generator](https://github.com/dmitry-v-ko/GxG-creatives-engine) (`creative` connector) | private `creatives` bucket at `<client>/<id>/<sha256>.png`; the pair stores the path and SHA-256 |
| Spend, impressions, clicks | Meta ad account | report linked from a run (`report_ref`); parsed into free-form `results` once the first real report fixes the format |
| Visits, CTA clicks, leads | PostHog | events tagged `utm_content=<pair id>`; copied into the table as kind `metrics` only by the engine's own PostHog read (`bundle.metrics.record`, owner decision 2026-12-19) |

A new landing or creative version is a new pair. A repeated launch is a new run. A corrected run is a new
line that supersedes the old one in summaries; nothing is rewritten.

## Matching

The pair link carries `utm_campaign=<hypothesis>` and `utm_content=<pair id>`. A run stores the Meta ad ID,
so an Ads Manager row maps to exactly one run. PostHog events carry the pair id, so `stats pairs` gives the
funnel per pair.

## Agent workflow

1. Find or create the hypothesis through Hub. The pair must reference a recorded hypothesis for the same client.
2. Propose the landing publication and wait for the owner's approval and a verified live URL.
3. Call `creative.image.render` and read the intent state through Hub. After success, the marketer's
   downloader retrieves the image and the `creative_id` and `files` descriptors through the private socket.
4. Pass the live landing's query-free URL, its revision and the descriptors for the chosen creative to
   `bundle.pair.create`. Use the link returned by the tool and confirm the intent succeeded. The campaign
   operator uses that link in Ads Manager and supplies `ad_id={{ad.id}}` in the ad's URL parameters.
5. An authorized operator records ad runs. `bundle.metrics.record` reads PostHog through the engine and
   records the period and source. Marketing results and hypothesis status remain separate. See the
   [MCP contract](../../src/mcp/README.md#bundle-tools).

Meta Marketing API reads and budget limits belong to the experiments workflow outside these tools.
