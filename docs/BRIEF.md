# Brief: landing engine

Intent of this repository; this file remains the single source for its purpose and boundaries.

**Status: proposed revision, 2026-12-14, awaiting the owner's explicit agreement (Project Lead card 76).** This text is a documentation proposal, not approval to implement, merge or deploy. The [architecture agreed on 2026-12-10](decisions/landing-tool-architecture.md#0-owner-decisions-2026-12-10) and the existing [acceptance criteria](../intent/landing-tool/criteria.md) remain in force; this revision explains their product meaning without replacing their contracts.

## Why

We are building a system for testing marketing hypotheses. To test a hypothesis, an agent needs a landing page that is live, looks like the client's brand and records what visitors do, within minutes and without a designer or a developer for each publication. The landing engine is one module of that system: a tool that agents call to get such a page.

The value is a short, repeatable path from a prepared hypothesis to a page a human manager can send advertising traffic to, with identifiable variants and trustworthy analytics. Reusing approved sections and the client's design should remove repeated page-building work without losing the intended visual quality. A generated file, a planned address or a passed code check alone does not deliver that value.

## For whom

- **Agents** that formulate and test hypotheses: they supply the hypothesis, page content and client reference, choose supported catalogue compositions, and obtain links whose publication status they can verify.
- **The human manager** who launches the ad campaign: they point each ad at the intended version's link and split traffic between versions.
- **The owner**, who adds clients, accepts their visual references and catalogue results, and decides which agents may publish for which client. That setup enables autonomous publication under Hub's agreed policy.

## Result and scope

An agent passes the tool a hypothesis (for example, "a finance assistant that tells you how much you spent on your ex"), the texts it wants on the page and the current client. Through GxG Hub, the engine validates the request, assembles static pages from pre-built blocks and layouts, applies the client's landing design, includes analytics with A/B labels when asked, and publishes the versions to the client's configured site.

The agent receives planned links when proposing publication and treats them as live only after Hub reports successful execution or reconciliation. A granted agent covered by the agreed `auto_approve` policy completes this flow without human action; other publication requests follow Hub's approval policy. The engine's job ends with live pages and events reaching the client's analytics, not with a judgment about the hypothesis ([architecture §§1, 7–8](decisions/landing-tool-architecture.md)).

The catalogue separates content, section composition and theme tokens so a client's visual identity can be applied without a separate engine. The [landing map](catalogue/map.md) helps the owner inspect block order, rough content volume and details on a phone. It is a simplified structural view, not a rendering or visual acceptance of the final page ([map brief](../intent/landing-map/brief.md)).

## Success check

These are outcomes to demonstrate, not a list of completed features. The detailed checks and their existing limits remain in the linked criteria; local fixtures do not substitute for evidence from the real publication path.

| Outcome | Evidence of success | Existing basis |
| --- | --- | --- |
| Autonomous publication | On the real Hub/engine/client setup, an agent with the required grant and `auto_approve` rule submits a hypothesis and texts, receives planned links, and observes successful publication without human action; opening the links shows the client's landing. | Landing-tool AC-22; architecture §7 |
| Faithful client design | The rendered landing is compared with its agreed landing references on mobile and desktop; composition, typography, media, actions and page rhythm are reviewed, with intended deviations recorded and accepted. Token/schema checks alone do not establish fidelity. | [Catalogue intake](catalogue/intake.md), [reference comparison](design-c-comparison.md), [current Design C decisions](catalogue/design-c.md) |
| Observable visits | Opening a published link and accepting analytics consent produces a `landing_view` in the client's PostHog EU project, attributable to the hypothesis and variant. No email enters analytics, and the consent gate remains intact. | Landing-tool AC-12, AC-13, AC-23; architecture §8 |
| Distinguishable A/B versions | Two versions of one hypothesis have different live URLs, both answer HTTP 200, and their event properties distinguish the versions. The campaign can direct traffic to either; no PostHog Experiment object is required in v1. | Landing-tool AC-5, AC-8, AC-24; owner decision D5 |
| Safe repeatable publication | Adding a hypothesis preserves previously live pages. Publication uses the pinned client profile and catalogue inputs; invalid input or changed profile bytes is refused, and an uncertain publication outcome is reconciled rather than blindly published again. | Landing-tool AC-4, AC-11, AC-14–16, AC-29 |
| Inspectable structure | From a phone, the owner can understand the landing's sequence and rough content volume from generated block thumbnails and open a block's details. New catalogue variants obtain thumbnails from their definitions. | [Landing-map AC-1–2, AC-15–21](../intent/landing-map/criteria.md) |

The original speed goal, **within minutes**, remains. Record elapsed time for the autonomous publication scenario; the precise pass/fail interpretation still needs agreement below. Existing acceptance limits are not relaxed and no new numerical target is asserted here.

## Constraints and dependencies

- **Landing and ad styles are separate.** Sharing a client and hypothesis does not mean sharing their visual styles or using one as the other's reference. Landing fidelity is checked against landing references; ad fidelity is evaluated separately by the sibling service. The [earlier style inventory](decisions/client-profiles-and-bundles.md#13-contradictions-to-resolve) records the distinct colours and weights; its superseded storage and bundle proposal does not expand this engine's scope.
- **References include later owner decisions.** For ReVerse, the [Design C comparison](design-c-comparison.md) records the landing reference; the [current catalogue note](catalogue/design-c.md) records the subsequently accepted Kairo device hero. Historical film-hero comparisons must not override that decision. A technical pass or acceptance of the map does not prove acceptance of the full rendered landing.
- **Client data and access belong outside the engine.** The engine reads immutable, versioned client profiles through Hub and checks grants before reading client data or credentials. The catalogue is shared; ReVerse is a client design, not a hard-coded engine template. Source provenance and the production exclusion of `unclear` material remain governed by [catalogue intake](catalogue/intake.md).
- **Publication and analytics depend on configured services.** Hub registration, grants, approval policy and signed execution; a readable client profile; the client's Vercel binding and credentials; and PostHog configuration are prerequisites for the real success check. Credentials stay out of profiles, pages and logs. Tracking and consent are required; a lead form must not claim success without its receiver's confirmation ([architecture §§5, 7–10](decisions/landing-tool-architecture.md)).
- **External integration is not proved by this document.** The architecture records Hub-side H5/H6 and the unresolved storage/ticket data path; the [profile adapter](../src/adapters/profile/README.md#hub-storage-boundary-provisional) still documents a provisional boundary. The [Hermes runbook](runbooks/hermes-engine.md) records deployment gates. Their current completion needs stand evidence (including landing-tool AC-31 and AC-22–24), not inference from merged PRs or local tests.

## Non-goals

- The agents themselves, and how they invent hypotheses or texts.
- Storing the client's profile (design, tone of voice, audience): it lives as one folder per client in shared file storage outside the engine, which the engine only reads through GxG Hub.
- Access control and routing: GxG Hub does that; the engine is a separate module connected through it.
- Ad creatives and banners: a separate sibling service that shares the client profile and the hypothesis.
- Launching ad campaigns: a human manager does it.
- Collecting results and judging whether a hypothesis worked.
- The broader ReVerse product: it remains with Orca Helper card 40. This intent concerns its landing-engine module; it does not absorb product, advertising or campaign ownership.

## Decisions and open questions

The owner settled the architecture on 2026-12-10 ([owner decisions](decisions/landing-tool-architecture.md#0-owner-decisions-2026-12-10)). Publication keeps Hub's signed execution/reconciliation path, and the engine only reads profiles (lead decisions Q9/Q10). These are not reopened by this revision.

For the owner:

- Does this proposed revision accurately express the intended goal, scope and success evidence? Agreement must refer to the reviewed version; card 76 remains a documentation task until that agreement is recorded.
- What counts as meeting **within minutes** in the autonomous publication scenario, from valid submission to confirmed live links? No precise publication-time acceptance threshold is recorded in the current brief or done check. Keep the goal open for clarification rather than silently replacing it with a build/tool timeout or dropping it.

Evidence still to establish under card 40: acceptance of the full rendered landing against the current references, and completion of the external integration/publication/analytics checks above. This is a request to reconcile existing evidence, not to repeat already accepted work or assert that the services are currently unavailable.

Context checked on 2026-12-14: [PR #29](https://github.com/dmitry-v-ko/GxG-landings-engine/pull/29) and [PR #32](https://github.com/dmitry-v-ko/GxG-landings-engine/pull/32) are merged. Orca Helper card 70 is closed after the owner's confirmation that they viewed the map and opened block details (events e1275/e1277). That acceptance stands; it does not close the wider product outcome in card 40 or approve this proposed intent.
