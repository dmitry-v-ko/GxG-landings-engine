# Design: the hypothesis-testing loop, end to end

Status: proposed (draft for owner review). Date: 2026-12-13. Docs only: no code, no deployments.
Scope: ties existing designs into one loop and names who calls each step. It repeats nothing those designs already say; follow the links for detail.

## 1. In plain words

We guess what a customer wants (a **hypothesis**), make a **landing page** and an **ad** that say it, pay Meta to show the ad (**traffic**), count who clicked and left a lead (**measurement**), turn the counts into a short readout (**signal**), decide whether the guess was right (**decision**), and use what we learned to write the **next hypothesis**.

Four keys travel through the whole loop and join every piece of data: `client_ref` (whose brand), `hypothesis_key` (which guess), `variant` (which landing version), and `utm_content` = `<bundle_id>-<format>` (which ad picture; it is also the Meta ad name). Nothing else is needed to connect an ad's spend to a lead.

```text
                 signals module (GxG Hub, market cards)      owner (voice agent)
                              │ ideas                           │ yes / no
                              ▼                                 ▼
   ┌──────────────┐  ①  ┌──────────────┐ ②a  ┌────────────────────────────┐
   │ next         │────►│ HYPOTHESIS   │────►│ LANDING  (landing engine,   │──┐
   │ hypothesis   │     │ + client     │     │ MCP via GxG Hub)            │  │ public URL
   └──────▲───────┘     │ profile      │ ②b  ├────────────────────────────┤  │ /h/<hyp>/<variant>/
          │             └──────────────┘────►│ AD CREATIVE (sibling svc,   │  │
          │ ⑦                                │ today ReVerse render_ad.py) │  │ PNG named
          │                                  └────────────────────────────┘  │ <bundle_id>-<format>
   ┌──────┴───────┐  ⑥  ┌──────────────┐  ⑤  ┌──────────────┐  ④  ┌─────────▼──────┐
   │ DECISION     │◄────│ SIGNAL       │◄────│ MEASUREMENT  │◄────│ TRAFFIC        │
   │ verdict      │     │ readout per  │     │ PostHog EU:  │     │ Meta ads, a    │
   │ (owner)      │     │ hyp×variant× │     │ hyp, variant,│     │ human launches │
   └──────────────┘     │ utm_content  │     │ utm_content  │     │ ③ $ owner yes  │
                        └──────────────┘     └──────────────┘     └────────────────┘
```

## 2. The steps

"Exists" means merged code or an agreed design; "missing" means nobody has built it. Verified on 2026-12-13 against `main` of each repository.

| # | Step | Owner repo | Exists | Missing | Caller | Automatic or owner |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | **Hypothesis** + client profile | Hypothesis: none yet (target model in Mastra v2 [growth-strategy](https://github.com/dmitry-v-ko/gxg_agents_v2/blob/main/docs/specs/domains/growth-strategy/README.md)). Profile: shared file storage, schema in this repo | Hypothesis shape (segment, offer, moment, route, expected effect); profile schema and ReVerse v1 fixture ([architecture §5](landing-tool-architecture.md#5-client-profile-in-the-shared-file-storage-d2)) | Any place that stores a hypothesis; Hub file storage for profiles (H6, proposal only) | Hermes drafts it (from signal cards or the owner's words) | **Owner selects** which hypothesis is tested |
| 2a | **Landing** | GxG-landings-engine | `landing.catalog.list`, `landing.page.propose_publish` (PR #22, T8), publisher (PR #20, T7), tracking with `hypothesis_key`/`variant` (PR #24, T6), catalogue (PR #28) | Engine not deployed (T11 runbook only, no `data/deployments.json` entry); Hub registration and policy (T9); storage read (T10) | Hermes, through GxG Hub MCP | **Public publication: owner yes.** The first one (T13) always; after that the `auto_approve` rule with limits that the owner accepted on 2026-12-10 (D5) |
| 2b | **Ad creative** | Sibling service (owner decision 2026-12-10); today ReVerse | `scripts/render_ad.py`, 27 approved creatives, 1:1 / 4:5 / 9:16 layouts (ReVerse PR #19, merged 2026-12-09); design input in [meta-ad-creatives-design.md](meta-ad-creatives-design.md) | No service, no MCP tool, no link to the hypothesis or profile; files are not named by `<bundle_id>-<format>`; no manifest with the landing URL | Hermes runs the render | Automatic (private files, no spend) |
| 3 | **Traffic** | Meta Ads Manager, outside our code | Decision: no Marketing API push, CSV export ([client-profiles §0](client-profiles-and-bundles.md#0-why-and-what-this-continues)) | Nothing to build now | A human manager | **Owner yes: spends money.** Budget, dates and audience are approved before launch |
| 4 | **Measurement** | GxG-landings-engine (tracking), PostHog EU | Events `landing_view`, `cta_click`, `lead_submitted` with UTM fields, PII rules ([POSTHOG-ANALYTICS-PLAN.md](../POSTHOG-ANALYTICS-PLAN.md)); `utm_content` rule `^[a-z0-9-]{8,60}$` | Meta spend and clicks per ad: only a manual CSV export | Automatic (the page sends events) | Automatic |
| 5 | **Signal** (readout) | GxG-landings-engine | `src/stats.mjs`: fixed read-only PostHog queries, `insufficient_data` below 200 visitors or 10 leads | It groups by the legacy CSV `version`, not by `hypothesis_key` × `variant` × `utm_content`; it is a developer CLI, not an MCP tool | Hermes on a schedule (proposed: daily) | Automatic |
| 6 | **Decision** | None yet (target model: Mastra v2 [experimentation](https://github.com/dmitry-v-ko/gxg_agents_v2/blob/main/docs/specs/domains/experimentation/README.md)) | Verdict vocabulary: `supported` / `contradicted` / `inconclusive`, grade `measured` or `operator_assessed` | Any record of an experiment and its verdict | Hermes proposes; the voice agent reads it to the owner | **Owner confirms the verdict**, and says stop or continue spending |
| 7 | **Next hypothesis** | Same store as step 1 | — | Learnings carried into the next hypothesis | Hermes | Back to step 1: owner selects |

## 3. Who is who

- **Hermes** (agent on `hermes-eu-01`, already a Hub principal with an `auto_approve` rule for Telegram) is proposed as the only runtime caller of the loop: steps 1, 2a, 2b, 5, 6, 7. Its name goes into the engine's `auto_approve` rule as the named requester (architecture §2).
- **The owner's voice agent** (Orca Pod voice front) is the owner's channel: it reads out what waits for a yes (hypothesis choice, publication, ad budget, verdict) and passes the answer back. It calls no loop tool itself.
- **Oscar** (voice bot in client calls) takes no part in the loop. At most it later shows a verdict deck to a client; not designed here.
- **Team leads** (Orca fleet) build the missing parts in section 5. They are not runtime callers.
- **Signals module** (GxG Hub [intent](https://github.com/dmitry-v-ko/GxG-hub/blob/main/intent/signals-module/intent.md), draft, not built) feeds ideas into step 1 through `signals.cards.query`. It collects *market* signals; the *landing* readout of step 5 is a different thing and stays in the engine.

## 4. How the parts connect

- **MCP through GxG Hub.** Every cross-module call is a Hub tool call: ContextForge checks grants and signs `X-GxG-Identity`; publication goes propose → Approval Service → signed `execute` (architecture §2 and §7). The creatives service and the readout tool follow the same contract (MCC v1).
- **Shared client profile and hypothesis.** Landing and creative read the same pinned profile version and carry the same `hypothesis_key`, so the picture and the page say the same thing in the same brand.
- **Attribution by `utm_content`.** Each ad links to `<base_url>/h/<hypothesis_key>/<variant>/?utm_campaign=<hypothesis_key>&utm_content=<bundle_id>-<format>`. The bundle id is the Meta ad name, so a Meta CSV row joins a PostHog row by one string ([client-profiles §2.4](client-profiles-and-bundles.md#24-bundles-definition-identity-tracking)).
- **Signed webhooks and status.** The caller learns that a landing is live from `effects.status(intent_id)` or a Hub-signed intent webhook (the pattern built in Mastra v2 [M12](https://github.com/dmitry-v-ko/gxg_agents_v2/blob/main/docs/plans/m12-signals-gxg-hub.md): signed, tenant-bound, replay-safe). Webhooks are hints; status is the truth.

## 5. Gaps and build order

1. **Make the landing path live** (exists, not deployed): T9 Hub side, T10 storage, T11 engine on `hermes-eu-01`, T13 first publication. Needs owner keys, DNS and two yeses ([architecture §11](landing-tool-architecture.md#11-implementation-tasks-ordered)).
2. **Readout as a read-only MCP tool** `landing.stats.get` in the engine: counts per `hypothesis_key` × `variant` × `utm_content`, with the existing `insufficient_data` rule. Small; reuses `src/stats.mjs`.
3. **Experiment record**: one JSON file per hypothesis next to the client profile (`clients/<id>/experiments/<hypothesis_key>.json`: statement, variants, bundle ids, budget, dates, primary metric, verdict), as in [client-profiles-and-bundles.md](client-profiles-and-bundles.md#24-bundles-definition-identity-tracking) but in the shared storage. Hermes writes it; the owner's yes is recorded in it.
4. **Creatives tied to the hypothesis**: `render_ad.py` jobs take `hypothesis_key` and `bundle_id`, name outputs `<bundle_id>-<format>`, and write a manifest with the tagged landing URL. A Hub service only when a second client arrives.
5. **Meta spend join**: import of the Ads Manager CSV by ad name. Later.
6. **Signals into hypotheses**: when the signals module exists.

## 6. Owner decisions needed

| # | Question | Options | Recommendation |
| --- | --- | --- | --- |
| O1 | Who runs the loop day to day? | a) Hermes; b) a new analyst role in the Mastra roles module | **a)** Hermes is already a Hub principal with an `auto_approve` precedent; the roles module is not built |
| O2 | Where do hypothesis and experiment records live until the Mastra domains exist? | a) JSON files next to the client profile; b) wait for the Mastra growth-strategy and experimentation domains | **a)** small, readable, moves later without loss |
| O3 | What is the creatives service at first? | a) `render_ad.py` extended with hypothesis and bundle id, run by Hermes; b) a separate MCP service behind Hub now | **a)** until a second client; the owner's sibling-service decision stays the target |

Steps that spend money or publish publicly, and so always need the owner's yes: **3 (ad budget)** and **2a (public landing)**, the latter covered after T13 only by the limited `auto_approve` rule the owner accepted.

## 7. Remaining ambiguity

- "Hermes as caller" assumes Hermes can hold a Hub MCP client; not verified on the stand.
- The brief said the ReVerse creatives branch was not pushed; it is merged (PR #19).
- Whether the Meta campaign uses one ad per bundle (so `utm_content` = ad name holds) is the manager's practice, not enforced in code.
