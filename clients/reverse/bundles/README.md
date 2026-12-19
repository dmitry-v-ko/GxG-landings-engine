# Bundles

A bundle pair is one landing version plus one creative version. Runs are launches of a pair in an ad
account, with their results. `ledger.jsonl` is append-only: a corrected run is a new line, nothing is
rewritten, so git keeps the full history.

```sh
node src/cli.mjs bundle pair --client reverse --hypothesis reverse_budget \
  --landing-url <https url> --landing-version <code@commit/deployment> \
  --creative-id budget-glow-v1 --creative-file <png> [--creative-file <png> ...]
node src/cli.mjs bundle run --client reverse --pair <pair_id> --csv <Ads Manager export> --ad-id <ad id>
node src/cli.mjs bundle run --client reverse --pair <pair_id> --ad-id <id> --from 2026-12-20 [--to ...] [--spend 12.5 ...]
node src/cli.mjs bundle show --client reverse
npm run -s stats -- pairs --env staging
```

The pair link carries `utm_content=<pair_id>`, so PostHog visits, clicks and leads group by pair
(`stats pairs`). Ad-account numbers come from an Ads Manager export (English column names) until a
read-only Marketing API key is approved. Creatives are rendered from `dmitry-v-ko/ReVerse`
`scripts/render_ad.py`; `creatives/<id>/render-jobs.json` records the exact job.
