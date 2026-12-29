# Requirements

Date: 2026-12-14. Canonical product requirements, incorporating the earlier agreement («Согласуем. Сохрани в файле спек») and requirements version 1 approved in Project Lead item 77: proposal e1347, owner's answer «Согласовать требования» e1349, status e1350. The complete version 1 includes both refinements originally labelled proposals: excluding owner design-deviation approval waiting time from the ten-minute interval, and keeping product-card maintenance outside this tool. The later owner clarification recorded in e1354 adds hexagonal architecture (message msg_15d6c6bba7f6, relayed in msg_ff7ff8e0a093).

This records required behavior, not implementation completion or approval of the technical proposals in the [implementation plan](implementation-plan.md). Purpose and scope remain in [intent.md](intent.md). This assignment authorizes assessment and planning documentation only, not implementation, merge or deployment.

### Later accepted decisions and open choices

Item77 decisions incorporated on 2026-12-14: D1 (`msg_5d0841a9c794`, e1363), corrected D2 (`msg_5635eefe3cdb`, superseding the default-plus-override proposal from `msg_5cf3b62587cd`), D4 (`msg_588671e3d14a`, measurement approval `msg_b7ff4d788fe7`) and D5 (`msg_3fc231ab573d`). Decision evidence is recorded in the coordinator's journal `/Users/dk1/.orca/bots/project-lead/planning-decisions.md`; this document and the existing plan remain the repository sources of truth. Fresh authorization `msg_99aa9872de07` covers this reconciliation, not implementation.

The owner accepted the **plan structure** in item77 event e1379 («Принять структуру плана», relayed in `msg_033651cae44c`), preserving all earlier requirements and the four-capability preservation condition (`msg_6ebd8db59bf6`, `msg_5cf3b62587cd`): JSON block assembly, previews, thumbnails and the landing map must remain usable through and after M6. The observable gates below document that condition; they do not claim it has been fulfilled. This is not unconditional approval of every technical proposal, implementation completion or permission to merge/deploy. D3 remains open: the separate read-only research for item80 compares DESIGN.md, DTCG, Style Dictionary and Storybook as potentially complementary layers, not an approved framework. No framework, references, second client or owner-review channel is selected here. Other technical proposals retain their unapproved status.

## Inputs and responsibilities

The universal tool serves agents via MCP across different clients, products and marketing hypotheses. The agent supplies the task, hypothesis description, offer, what is being tested on the landing, client and product. Prepared page text and section definitions are not mandatory product-level inputs.

The tool reads product facts from the product card in storage and design information from the client's design profile. If mandatory facts are missing or insufficient, it returns a specific missing-data list to the calling agent and does not publish. It must not invent prices, features, testimonials or promises, or treat an unsubstantiated offer as a product fact. Maintaining either source remains outside this flow.

The tool turns that context into page content and section choices, then assembles a complete landing for the specified product and offer in the client's design. It uses the existing [constructor model](CATALOG-MIGRATION-PLAN.md#модель): page = theme + sections; section = type + variant + content + options. ReVerse is one theme, not the product boundary. This responsibility does not select a content-generation mechanism or require a new visual editor.

Only lead/request and waitlist signup forms are supported now. “Registration” means submitting the form, not creating an account in the product. The page shows success only after the configured recipient actually accepts the submission; missing configuration, refusal, timeout or delivery failure must not appear as success.

**D2:** the client profile stores a reusable CTA catalog; every entry has a configured destination/action and each landing selects its CTA from that catalog. No mandatory default, assumed recipient or implicit fallback is allowed. Supported configured delivery types are CRM, Telegram and email. Specific catalog entries, destinations and receiver contracts remain integration/configuration work. This does not extend scope to payment or account creation.

The tool configures working PostHog measurement for the landing and experiment, publishes on the client's configured domain, and returns the confirmed live URL with UTM parameters to the requesting agent. **D1:** the engine creates `utm_campaign` using a persistent unique landing ID and creates `utm_content` to distinguish A/B variants; ready-made UTM or a caller-known ordinal is not required. Distinct new landings of the same client receive distinct campaign identities, including concurrent creation. Retries, restart and republication of the same landing preserve its UTM; genuinely new landings receive new UTM. `utm_source` and `utm_medium` come only from known channel context and are omitted when it is unavailable. Exact encoding/allocation mechanics remain technical choices, subject to these accepted rules. The human campaign manager can use these links to send traffic; the tool does not launch campaigns or judge their results.

**D5:** content generation is provider-independent through a replaceable port/adapter. Compare candidate providers/models on content quality, speed within the overall ten-minute generation-to-verified-publication target, and cost. The core must not hardcode a single provider or model. No vendor/model selection, paid comparison, spending commitment or access change is approved.

## Observable acceptance

- In the normal complete, conforming and authorized case, a granted agent covered by Hub's automatic approval policy supplies the product context and receives a complete landing and confirmed live link automatically, without a designer, developer or other human intervention for each publication.
- **D4:** the target is **at most 10 minutes per landing**, from availability of all required inputs to the verified published URL, including content preparation, build, publication and external-service processing. Pauses awaiting owner decisions are excluded; waiting for missing required inputs precedes the start. Client, domain, profile and access prerequisites are connected beforehand. The clock cannot be delayed until after generation or reset to hide a retry. Batch/A-B interpretation, acceptance sample size and generator concurrency/load conditions remain open; no numerical concurrency limit is approved. This is not a claim of current performance.
- The page presents the specified product and offer and supports the stated test, using facts traceable to the product card. Missing mandatory facts produce a missing-data response and no publication.
- The complete page matches the agreed landing references on mobile and desktop. Visual fidelity is checked separately from technical validity or a structural wireframe; [ReVerse decisions](catalogue/design-c.md) apply to that client's comparison. If available sections cannot satisfy the design, the tool prepares the nearest candidate, explicitly shows its deviations to the **owner**, and waits for the owner's approval before publication. The calling agent cannot approve those deviations.
- **D2 acceptance:** configure two distinct CTAs for one client, each with its destination/action; select a different CTA on each of two landings and demonstrate the selected action/delivery end-to-end with synthetic data, without mixing destinations or requiring a default. Cover configured CRM, Telegram and email delivery types. A success message and successful-submit event require confirmed acceptance; final acceptance requires actual completion/receipt, not just a successful intermediate handler request. Missing/unconfigured CTA, receiver rejection, timeout and delivery failure produce explicit failure or unknown, never false successful delivery. Retain submission idempotency and consent/analytics rules.
- The returned link opens the published page on the client's domain and includes UTM parameters. A planned address alone does not establish completion.
- With analytics consent, page visits and supported interactions are observable in the client's PostHog EU project, attributed to the hypothesis and variant with UTM attribution preserved. Existing `landing_view`, `cta_click` and `lead_submitted` semantics apply. No events are sent before consent or after refusal/withdrawal; visitor email is excluded and UTM values are sanitised.
- A/B variants have distinct links and distinguishable events. Publication preserves previously live pages; repeats and uncertain outcomes retain the architecture's idempotency and reconciliation protections.
- **D1 acceptance:** (1) sequential new landings of one client have different campaigns; (2) concurrent new requests whose callers know no ordinal also have different persistent IDs/campaigns; (3) A/B variants share the landing campaign and have distinct content values; (4) a duplicate/retried request returns the same UTM; (5) restart retains that mapping; (6) republication of that same landing retains it; (7) a genuinely new landing, even with the same client/product/hypothesis, receives new UTM. Verify returned URLs and stored identity for each case, including known and absent channel context. New creation must be distinguishable from duplicate requests without relying on caller-supplied numbering.
- **D5 acceptance:** substitute a content provider adapter without changing domain/application logic or the product request contract; both candidates undergo the same fact/content validation. Record comparable quality, overall elapsed time including external processing, and cost evidence in a separately authorized evaluation. No model choice or paid run is implied by this criterion.

### Capabilities preserved through M6

All four capabilities remain available through documented supported interfaces throughout migration and after M6. Before any old interface is retired, its replacement must be accepted and regression evidence recorded for each affected capability. Existing URLs or saved artifacts alone do not satisfy this gate. The plan maps P1–P4 to R13–R16 and A11–A14, including post-M6 acceptance.

| ID | Required capability | Observable acceptance after migration, including post-M6 |
| --- | --- | --- |
| P1 | Existing JSON block assembly | Through a supported entry point, submit a valid page JSON with theme and ordered type/variant/content/options blocks; build a new page and verify those choices and order in its rendered output. Modify the JSON and rebuild successfully; preserve existing validation behavior for invalid definitions. Historical HTML alone is insufficient. |
| P2 | Usable previews | Through a supported interface, open a newly built candidate before publication, inspect its actual rendered page on mobile and desktop, then change/rebuild and see the updated candidate. A preview must remain usable for review; a stale screenshot, map or production URL is not its replacement. |
| P3 | Thumbnail generation and display | Generate thumbnails from current page/block definitions and display them in the supported review interface, with the correct block/variant association. After a content/variant change, regenerate and display the corresponding updated thumbnails; copied old images alone do not pass. |
| P4 | Existing landing map | Generate and open the accepted map for a new or changed page JSON; verify block order/type/variant and that selecting a block opens its content/options/schema limits. Preserve the existing map behavior and regression coverage from [map criteria](../intent/landing-map/criteria.md); this is preservation of accepted work, not a rebuild or a substitute for visual fidelity. |

## Material boundaries

The separate engine remains behind GxG Hub via MCP. Hub owns identity, grants, routing and bounded publication approval; automatic publication applies only within those grants and policy. Product cards and client profiles remain in storage; the engine reads them through the agreed Hub/storage boundary. Existing Astro catalogue, client-domain binding, pinned input versions, publication safeguards, idempotency, reconciliation and secret handling remain applicable. A design-deviation approval does not replace Hub's effect authorization.

Published static HTML visitor traffic belongs to hosting/CDN capacity and availability, not generator capacity. Verification that the published URL is reachable remains part of generation completion. Dynamic forms, selected CTA actions/delivery and analytics retain separate end-to-end acceptance; static traffic tests cannot replace those checks or redefine generator load acceptance.

Landing and ad styles stay separate, each checked against its own references. Creating agents or hypotheses, maintaining product cards or client profiles, producing ads, managing campaigns and judging experiment results remain outside this tool. UTM support introduces neither fixed parameter values nor a campaign-management system. Working analytics does not imply new PostHog dashboards, Experiment objects or feature flags. Reuse the shared constructor; do not add a new visual editor.

## Hexagonal architecture

The engine must use hexagonal architecture: **ports and adapters**, with domain and application logic independent of external integrations and dependencies directed toward the core. MCP/CLI entry points and infrastructure integrations connect through ports/adapters. Protocol handling, provider SDKs, credentials, network and storage details must not determine the domain/application implementation; a composition boundary wires concrete adapters to the core's contracts.

This is an explicit material requirement, not proof that the present folder structure already satisfies it and not authorization for a refactor. The implementation plan must assess existing boundaries, identify only necessary migration and define observable acceptance of dependency direction and adapter substitution. It does not require creating a new CLI; the earlier decision to retire legacy Studio/CSV/CLI remains conditional on accepted replacements and regression evidence for P1–P4, including post-M6 usability.

## Relationship to the existing architecture

The [2026-12-10 architecture](decisions/landing-tool-architecture.md) retains its mechanics where compatible. This specification governs the agreed product behavior; it does not redesign those mechanics.

| Section | Existing design and alignment needed |
| --- | --- |
| §4: core and ports | Retain and complete the hexagonal boundaries. Catalogue builds supplied page definitions; product-card reads, content preparation and section choice need application use cases behind ports. Analytics supplies embedded tracking configuration without management API calls in v1. Working measurement must be demonstrated; a new PostHog management API is not implied. |
| §7: MCP contract | The deployed publication tool accepts prepared variants. Identity-mode calls return `planned_utm_urls` and recover `live_utm_urls` by replaying the original request with the same key after verified publication. The product-level request remains a separate integration goal. Preserve signed propose/approval/execute/reconcile, pinned inputs and idempotency. |
| §8: publication and A/B | Keep the configured client domain, distinct variant paths, private live-set preservation, consent and PostHog EU event attribution. Generate and return UTM links; integrate actual form-recipient acceptance. Design deviations require owner approval before publication. Traffic splitting remains with the campaign; no PostHog Experiment object or feature flag is required. |

The [existing acceptance criteria](../intent/landing-tool/criteria.md), including AC-12/13/22–24, do not fully cover the agreed product-level workflow and need alignment. This document records required outcomes, not completed validation.

Implementation snapshot, December 29, 2026. The pilot Hub policy requires a
human decision for each publication. Hermes supplies prepared variants to the
landing tool. Product intake exists as an internal use case with injected
ports and a memory store. It is not registered as a Hub tool. Deployed reVerse
forms save waitlist contacts in Loops. Refer to the [current deployment](runbooks/hermes-engine.md#running-setup)
and the [MCP contract](../src/mcp/README.md) for operating instructions.

## Open implementation details

The time target and D4 measurement boundaries, D1 UTM identity/lifecycle, corrected D2 CTA catalog, D5 provider independence, source responsibilities and owner-only design exception are settled above. The deployed publication contract is documented in the [MCP adapter](../src/mcp/README.md#persistent-utm-requests). The full product-level orchestration, provider selection, general CTA integrations and performance acceptance remain separate from that contract. The [implementation plan](implementation-plan.md) records the original proposals and acceptance conditions.
