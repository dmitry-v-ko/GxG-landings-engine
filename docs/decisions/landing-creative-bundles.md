# Landing and creative bundles

Status: proposed (2026-12-19), first slice built. Local to the landing engine; the system-wide architecture
in GxG-hub will only link here once the owner approves it.

## Roles and sources of truth

| Data | Owner (single source of truth) | Form |
| --- | --- | --- |
| Hypothesis, pair, run, conclusion | bundle agent | `clients/<client>/bundles/ledger.jsonl`, append-only |
| Landing page version | landing generator | published URL plus version (`code@commit/deployment`) |
| Creative version | creative generator | files under `bundles/creatives/<id>/` with sha256 in the pair |
| Spend, impressions, clicks | Meta ad account | Ads Manager export, imported into a run |
| Visits, CTA clicks, leads | PostHog | events tagged `utm_content=<pair id>` |

A new landing or creative version is a new pair. A repeated launch is a new run. A corrected run is a new
line that supersedes the old one in summaries; nothing is rewritten.

## Matching

The pair link carries `utm_campaign=<hypothesis>` and `utm_content=<pair id>`. A run stores the Meta ad ID,
so an Ads Manager row maps to exactly one run. PostHog events carry the pair id, so `stats pairs` gives the
funnel per pair.

## Path to the target process

1. Ledger and CLI; the agent calls the CLI (this change).
2. Hypothesis and conclusion records; PostHog numbers per run window.
3. The same actions as MCP tools behind Hub (needs registration and a server deploy: owner approval).
4. Read-only Meta Marketing API key so the agent reads results itself.
5. Move the ledger to shared storage when the system architecture is approved; each line is a
   self-contained record.
