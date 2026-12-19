# UTM implementation evidence

## Review fix round (1/1)

The final exact-head full-check result and commit are recorded in PR36 and
`/tmp/utm82-fix-evidence/report.md`; raw commands, exit codes, logs and JUnit are
in `/tmp/utm82-fix-evidence/`. This round uses the existing installed
`/opt/homebrew/bin/node` v26.3.0 / npm 11.16.0, meeting the pinned Astro minimum.
No dependency, lockfile or reviewer-evidence files were changed.

Security M1 is addressed by validating stored input/channel values and reservation
relationships, then reconstructing and comparing the entire plan, including the
canonical envelope hash, pinned inputs and both URL maps. The exact corrupt-channel/
content and unrelated-live-URL regressions first failed (2/2), then passed. The
first test also independently checks content-only, safe-but-changed source and
unsafe medium mutations, and rejects corrupted state on execution before builds,
dispatch or provider effects. Corrupt records return `temporarily_unavailable`.

Focused evidence before final commit: **43/43** identity/core tests; **23/23**
UTM plus state tests; **19/19** UTM tests with JUnit; both adapted M1 security
probes plus binding/revocation/file-permission probes pass. `fleet-trace --lint`
and focused JUnit trace both exit 0 for AC-1..7, explicitly mapped to A6.1..7.
The criteria now use the supported Given/when/then list syntax. The trace covers
UTM only; preservation keeps the separate P1–P4 crosswalk below, avoiding unrelated
legacy AC-number collisions. No home-repository build or trace-tool change was made.
`compatibility.mjs` compares legacy plans/hashes against the verified original
source and reads a reservation actually written by that source; both pass.

QA's stale-owner failure was investigated before changing the harness. The lock
and recovery functions are byte-for-byte identical to the pinned base, as is the
original state test. A controlled 150 ms scheduling delay reproduces the 100 ms
admission failure on both base and current implementations: one owner, two timed-out
contenders, maximum concurrency one. With the production 5000 ms budget, all three
finish with maximum concurrency one on both implementations. Exact timings and
the executable probe are retained in `lock-investigation.log` / `lock-probe.mjs`.
This establishes inherited deadline sensitivity; it does not retroactively measure
the scheduler delay in QA's original run. Recovery tests now use the production
default admission budget; the live-owner/too-young-dead-owner rejection test still
uses 100 ms. No production lock, fence, stale-age or exclusion logic changed.

Original independent code PASS and QA's 23 passing cases apply to the original
head, not this fix. Security/code/QA must re-review the final head. Original QA's
failed full-suite runs and archive-only `git check-ignore` limitation remain in
its report. This round's full check runs in the authorized Git worktree.

## Original implementation evidence

The remainder of this report, including browser screenshots and manual observations,
belongs to **37d56185dd3aa85606ca5d7e1f33271ec8c64b25**. It is retained unchanged
as original evidence, not relabeled as a new browser run.

Builder run: 2026-12-15, macOS arm64, Node v22.23.1, npm 10.9.8. Workspace:
`/Users/dk1/orca/workspaces/GxG-landings-engine/UTM-лендингов`.
Base `9b787970385363a572bf69f72eb2fd9272040de3`; exact submitted/tested head is
recorded in the PR and `/tmp/utm82-builder-evidence/`. No live services were used.
This is builder evidence, pending independent code/security/QA review.

`npm test && npm run check` passed: **583 tests, 583 pass, 0 fail, 0 skipped**;
validation checked seven legacy versions. The expected missing PostHog-key
warning is from local validation. `npm ci --ignore-scripts` installed the pinned
lockfile unchanged; it warned that current Astro packages declare Node >=22.23.4
while this runtime is 22.23.1. No dependency or lockfile changes were made.

| Criterion | Evidence | Builder result / boundary |
| --- | --- | --- |
| A6.1 | `test/utm/identity.test.mjs`: sequential requests, returned query URLs, durable ledger | PASS, two distinct stored campaigns, absent source/medium omitted |
| A6.2 | `test/utm/process.test.mjs`: three independent forked Node PIDs behind an IPC start barrier; same-key pin race and mismatched-input race | PASS, shared real directory, unique allocations and no lost live pages; matching race converges, mismatch conflicts |
| A6.3 | `identity.test.mjs`, `tracking.test.mjs`: A/B mapping/reorder/remove/restore; signed MCP → Astro → synthetic HTTP provider → actual browser tracker | PASS, both returned query URLs work, built identity/campaign/content and consented events agree; PII/unsafe channels rejected; query cannot change built client/landing/variant |
| A6.4 | All three focused files: persisted pins after latest moves, same Hub intent, dispatch CAS, no additional provider POST, canonical/binding tampering | PASS, stored args reused with fresh assertions and provider fence preserved |
| A6.5 | `process.test.mjs`: A exits and B retries; exit after Hub acceptance; lost provider response; abrupt exits at fence and immediately after POST | PASS, no shared engine memory; separate loopback provider/Hub fixture stays alive; dead-PID recovery exercised with test-only accelerated aging |
| A6.6 | `identity.test.mjs`, `process.test.mjs`: new process republishes, new immutable revision URL, same UTM; compare every old file byte | PASS, receipt retains canonical inputs and old routes remain usable; existing overwrite/drift tests also pass |
| A6.7 | `identity.test.mjs`: explicit fresh keys with identical client/hypothesis/content | PASS, distinct landings/campaigns/routes; no invented/imported product field |

Focused tests first failed because durable identity support was absent. A later
negative check exposed missing production-baseline verification before a live
URL claim; it was fixed and tested. The signed build first failed on missing
durable content tracking; it passed after that attribute was wired through.
Raw commands, red/green outputs, install output and browser evidence are retained
under `/tmp/utm82-builder-evidence/`; the final PR records the exact commit.

## Preservation

Supported existing entry points were exercised, with no catalogue/profile schema,
legacy interface, CI, hook or rule changes:

| Capability | Evidence |
| --- | --- |
| P1 JSON assembly/validation | Full catalogue/core suite; `node test/fixtures/utm/preview.mjs <directory> [updated]` uses the documented AstroCatalogue API to build fresh JSON, changes title/alignment and rebuilds, and asserts invalid options fail. Browser DOM order remains hero → faq → lead. |
| P2 usable previews | Initial and updated local candidates served on loopback and opened in Orca's browser at 1440×900 and 390×844, before any publication. Actual headings/layout updates observed; mobile scrollWidth 390 and desktop 1440. Four inspected PNGs and DOM evidence saved. |
| P3 thumbnail generation/display/update | The existing map CLI regenerates inline SVGs from current JSON. All three block thumbnails display; changing the hero title increases its rendered title-line count from 2 to 4. Updated thumbnail PNG saved; full catalogue thumbnail tests pass. |
| P4 map selection/content/options/schema | Existing map CLI and browser UI: ordered hero/center, faq/accordion, lead/form. Selecting hero opens changed content, align start→center and schema limits (title ≤200, description ≤2000, buttons ≤2). Existing 360px map interaction regressions pass with no skips. |

Screenshots establish usable synthetic previews and preservation, not client
design fidelity or owner acceptance. The helper generates synthetic artifacts
locally; it does not publish them or exercise real form recipients.

## Limits for independent QA

Crash tests call immediate process exit at explicit boundaries; they do not
simulate power loss during fsync/rename, disk exhaustion, every crash window,
provider-process restart or network filesystems. PrivateState's existing durable
write/locking implementation is reused. A fence with no discovered POST remains
blocked for operator reconciliation, and is never silently cleared. The fixture
provider records synthetic calls separately from the engine processes.

Real Hub/Vercel/PostHog, recipient delivery, production Linux isolation and live
deployment were not tested here. Catalogue rebuild of all historical inputs,
cross-principal sharing, legacy ID migration, channel updates and pruning are
outside scope. Retaining every revision increases storage/build/verification cost.
The PR stops open for exact-head reviews; preview CI approval, merge and deploy
are not authorized or performed.
