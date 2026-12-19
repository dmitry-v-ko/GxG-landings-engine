# Bundles

Bundle records live in one append-only table on the platform Postgres, `public.landing_creative_bundles`
(migration in `dmitry-v-ko/gxg_agents_v2`). This folder keeps only the creative files of each version;
the table stores their sha256 and is the single source of truth for pairs and runs.

```sh
# needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment
# a new pair needs its hypothesis recorded first, for the same client and company
node src/cli.mjs bundle hypothesis --client reverse --company reverse --hypothesis reverse_budget \
  --statement '<what is believed and why>' --target-metric '<metric>' --expected-change '<e.g. +20%>'
node src/cli.mjs bundle pair --client reverse --company reverse --hypothesis reverse_budget \
  --landing-url <https url> --landing-version <code@commit/deployment> \
  --creative-id budget-glow-v1 --creative-file <png> [--creative-file <png> ...]
node src/cli.mjs bundle run --client reverse --company reverse --pair <pair_id> \
  [--run <run_id>] [--ad <ad id>] [--idempotency-key <key>] [--from 2026-12-20] [--to ...] [--results '<json>'] [--report <https url>]
node src/cli.mjs bundle show --client reverse --company reverse
npm run -s stats -- pairs --env staging
```

A run can be created before any report exists. Results are free-form JSON and `--report` links the
original report; parsing rules will follow the first real report. Repeating `--run <run_id>` adds a
corrected row; the latest row wins and earlier rows stay as history.

The first pair is to be moved from the earlier git ledger, right after the table is created in production, with `bundle import-ledger --file <ledger.jsonl from commit 1d5fff0> --company reverse`, keeping its id and time and without a hypothesis record; check the result against the old ledger before switching.
