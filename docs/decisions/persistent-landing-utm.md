# Persistent landing UTM

Scope: accepted D1/A6.1–A6.7 from PR34 requirements at
`75faff33f42124929199cf56e003bcebaa1c6849`, implemented on base
`9b787970385363a572bf69f72eb2fd9272040de3`. PR35 product intake is not a dependency.

The existing hypothesis-derived identity and route cannot distinguish two new
landings with identical inputs. Use an explicit engine identity mode alongside
the supported legacy contract. Separate landing identity, publication revision,
Hub intent and execution. A new landing gets 128 random bits encoded as 32
lowercase `a`–`p` letters with `l-`; a revision uses `r-`. Campaign equals landing
ID. Alphabetic encoding avoids the existing analytics phone-number filter.

The narrow application identity port owns reservation/retry/approved-record
lookup orchestration; its filesystem adapter owns random allocation and durable
state. Reuse `PrivateState` atomic write, file/directory fsync and cross-process
locks. Store normalized request fingerprints keyed by tenant/requester/key,
scope, original request, exact canonical pins/plan, revision and eventual Hub
intent association. Store landing campaign/channel and an append-only variant
key → content token mapping. Persist before Hub; never persist assertions.
Concurrent pin resolutions accept the first committed record's pins.

Bind every lookup to verified tenant/client/connection/requester and configured
base URL, with grants checked by the existing inbound boundary. Republish of an
absent or wrong-owner ID returns the same not-found error. Same-key input or
target changes conflict. Execution requires the immutable record and exact
approved canonical arguments, then revalidates pins/content and follows the
existing signed execution, build, grant recheck, dispatch CAS and provider fence.

Publish at `/h/<landing>-<revision>/<variant>/`, preserving the publisher's
existing route grammar, full live-set merge and no-overwrite invariant. A new
revision can change its content while keeping campaign and variant attribution.
No old routes/bytes are removed. Amended 2026-12-28 (owner): each page of a
publication reserved from then on gets a ledger-allocated six-character public
code and the short route `/<code>/` (file `<code>/index.html`, served on the
client domain by a studio rewrite); records reserved earlier keep the route
above unchanged, with no alias or mapping. Tracking uses the recorded landing/campaign/
content while retaining distinct hypothesis and variant fields. Known channel
values are validated and frozen at creation; missing values are omitted, and
republish inherits them. Channel changes require a separate future contract.

Use the same proposal as the authorized retry/read surface. It returns planned
UTM links immediately, and adds live UTM links only after a matching publisher
receipt, current baseline and route verification. No new status API or changes
to Hub effect schemas are needed. The original no-operation/caller-campaign
contract retains its canonical args/routes, and is not claimed as D1 allocation.

On each identity-ledger read, validate public inputs with the existing rules,
including inherited channels, and compare scope, fingerprints, landing/revision
identities and stable content against the immutable reservations. Every landing
must retain its creation reservation and exactly the variant mappings represented
by its revisions. Reconstruct the plan, preview, canonical envelope hash and both
URL maps from validated canonical inputs and stored pins; reject any inconsistency
before Hub creation or execution. Live-link verification therefore uses the same
paths and attribution as the returned UTM links. This needs no latest-profile or
catalogue lookup on retry and preserves the version-1 format and legacy hashes.
Detectable corruption fails closed; this is not authentication against a fully
compromised engine account rewriting all trusted records consistently. No repair
or silent attribution migration is attempted.

Limits: single-host durable local filesystem/PID locking, growing private ledger
and retained revision/live-set cost, immutable channel context and no cross-owner
sharing/migration. MCP preserves existing bytes with retained canonical metadata;
it does not rebuild all historic inputs through Catalogue. A crash after the
provider fence remains reconcile-only, even if no POST can be found. No operator
recovery, deletion or migration is automated. Synthetic process/crash evidence
does not prove power-loss behavior, network-filesystem locking, production Hub,
Vercel or PostHog acceptance. [Evidence](../qa/utm82.md).
