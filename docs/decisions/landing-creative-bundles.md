# Landing and creative bundles

Status: storage decided by the owner on 2026-12-19 (one Postgres table, free-form JSONB results); the rest is proposed. Local to the landing engine; the system-wide architecture
in GxG-hub will only link here once the owner approves it.

## Roles and sources of truth

| Data | Owner (single source of truth) | Form |
| --- | --- | --- |
| Hypothesis (key, statement, target metric, expected change, status) | bundle agent | same table, kind `hypothesis`; a status change is a new row |
| Pair, run | bundle agent | table `public.landing_creative_bundles`, append-only, one row per record |
| Landing page version | landing generator | published URL plus version (`code@commit/deployment`) |
| Creative version | creative generator (GxG-creatives-engine, Hub connector `creative`, separate from this engine since 2026-12-19) | files under `bundles/creatives/<id>/` or, from its `creative.image.render`, in the private bucket `creatives` at `<client>/<id>/<sha256>.png`; sha256 in the pair |
| Spend, impressions, clicks | Meta ad account | report linked from a run (`report_ref`); parsed into free-form `results` once the first real report fixes the format |
| Visits, CTA clicks, leads | PostHog | events tagged `utm_content=<pair id>`; copied into the table as kind `metrics` only by the engine's own PostHog read (`bundle.metrics.record`, owner decision 2026-12-19) |

A new landing or creative version is a new pair. A repeated launch is a new run. A corrected run is a new
line that supersedes the old one in summaries; nothing is rewritten.

## Matching

The pair link carries `utm_campaign=<hypothesis>` and `utm_content=<pair id>`. A run stores the Meta ad ID,
so an Ads Manager row maps to exactly one run. PostHog events carry the pair id, so `stats pairs` gives the
funnel per pair.

## Path to the target process

1. One Postgres table and CLI; the agent calls the CLI.
2. Hypothesis records (`bundle.hypothesis.create`, `bundle.hypothesis.update_status`, `bundle.hypotheses.list`;
   a pair needs a recorded hypothesis). PostHog numbers per pair and period: `bundle.metrics.record`, read by the
   engine, never typed by an agent ([src/mcp/README.md](../../src/mcp/README.md#metrics-entries)).
3. The same actions as MCP tools behind Hub: `bundle.pairs.list`, `bundle.pair.create`, `bundle.run.add`
   ([src/mcp/README.md](../../src/mcp/README.md#bundle-tools)). Code is in place; enabling them needs Hub
   registration and a server deploy (owner approval). Creatives come from the separate creatives engine
   (`creative.image.render`, its own Hub connection); the Hermes profile `marketer` orchestrates both.
4. Read-only Meta Marketing API key so the agent reads results itself.
5. Budget limits per hypothesis, segment, channel, pair and run (owner criteria of 2026-12-19) belong to
   the experiments module of the system architecture, not to this table.
