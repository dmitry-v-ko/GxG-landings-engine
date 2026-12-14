# Requirements

Date: 2026-12-14. Canonical product requirements, incorporating the earlier agreement («Согласуем. Сохрани в файле спек») and requirements version 1 approved in Project Lead item 77: proposal e1347, owner's answer «Согласовать требования» e1349, status e1350. The complete version 1 includes both refinements originally labelled proposals: excluding owner design-deviation approval waiting time from the ten-minute interval, and keeping product-card maintenance outside this tool. The later owner clarification recorded in e1354 adds hexagonal architecture (message msg_15d6c6bba7f6, relayed in msg_ff7ff8e0a093).

This records required behavior, not implementation completion or approval of the technical proposals in the [implementation plan](implementation-plan.md). Purpose and scope remain in [intent.md](intent.md). This assignment authorizes assessment and planning documentation only, not implementation, merge or deployment.

## Inputs and responsibilities

The universal tool serves agents via MCP across different clients, products and marketing hypotheses. The agent supplies the task, hypothesis description, offer, what is being tested on the landing, client and product. Prepared page text and section definitions are not mandatory product-level inputs.

The tool reads product facts from the product card in storage and design information from the client's design profile. If mandatory facts are missing or insufficient, it returns a specific missing-data list to the calling agent and does not publish. It must not invent prices, features, testimonials or promises, or treat an unsubstantiated offer as a product fact. Maintaining either source remains outside this flow.

The tool turns that context into page content and section choices, then assembles a complete landing for the specified product and offer in the client's design. It uses the existing [constructor model](CATALOG-MIGRATION-PLAN.md#модель): page = theme + sections; section = type + variant + content + options. ReVerse is one theme, not the product boundary. This responsibility does not select a content-generation mechanism or require a new visual editor.

Only lead/request and waitlist signup forms are supported now. “Registration” means submitting the form, not creating an account in the product. The page shows success only after the configured recipient actually accepts the submission; missing configuration, refusal, timeout or delivery failure must not appear as success.

The tool configures working PostHog measurement for the landing and experiment, publishes on the client's configured domain, and returns the confirmed live URL with UTM parameters to the requesting agent. It generates UTM itself; ready-made UTM input from the agent is not required. For A/B variants, it returns a distinct working link for each variant. Exact UTM rules are a design proposal for review, not fixed values approved by the requirements vote; the tool must not silently invent an actual advertising source. The human campaign manager can use these links to send traffic; the tool does not launch campaigns or judge their results.

## Observable acceptance

- In the normal complete, conforming and authorized case, a granted agent covered by Hub's automatic approval policy supplies the product context and receives a complete landing and confirmed live link automatically, without a designer, developer or other human intervention for each publication.
- The target is **at most 10 minutes per landing**, from acceptance of the complete request to the confirmed working URL, including content preparation, build and publication. Client, domain, profile and access prerequisites are connected beforehand. Missing-data waiting time and owner design-deviation approval waiting time are excluded. The plan must define future measurement; this is not a claim of current performance.
- The page presents the specified product and offer and supports the stated test, using facts traceable to the product card. Missing mandatory facts produce a missing-data response and no publication.
- The complete page matches the agreed landing references on mobile and desktop. Visual fidelity is checked separately from technical validity or a structural wireframe; [ReVerse decisions](catalogue/design-c.md) apply to that client's comparison. If available sections cannot satisfy the design, the tool prepares the nearest candidate, explicitly shows its deviations to the **owner**, and waits for the owner's approval before publication. The calling agent cannot approve those deviations.
- Lead and waitlist submissions reach the configured recipient. A success message and a successful-submit event require confirmed acceptance; a broken or absent recipient produces a failure, not simulated delivery.
- The returned link opens the published page on the client's domain and includes UTM parameters. A planned address alone does not establish completion.
- With analytics consent, page visits and supported interactions are observable in the client's PostHog EU project, attributed to the hypothesis and variant with UTM attribution preserved. Existing `landing_view`, `cta_click` and `lead_submitted` semantics apply. No events are sent before consent or after refusal/withdrawal; visitor email is excluded and UTM values are sanitised.
- A/B variants have distinct links and distinguishable events. Publication preserves previously live pages; repeats and uncertain outcomes retain the architecture's idempotency and reconciliation protections.

## Material boundaries

The separate engine remains behind GxG Hub via MCP. Hub owns identity, grants, routing and bounded publication approval; automatic publication applies only within those grants and policy. Product cards and client profiles remain in storage; the engine reads them through the agreed Hub/storage boundary. Existing Astro catalogue, client-domain binding, pinned input versions, publication safeguards, idempotency, reconciliation and secret handling remain applicable. A design-deviation approval does not replace Hub's effect authorization.

Landing and ad styles stay separate, each checked against its own references. Creating agents or hypotheses, maintaining product cards or client profiles, producing ads, managing campaigns and judging experiment results remain outside this tool. UTM support introduces neither fixed parameter values nor a campaign-management system. Working analytics does not imply new PostHog dashboards, Experiment objects or feature flags. Reuse the shared constructor; do not add a new visual editor.

## Hexagonal architecture

The engine must use hexagonal architecture: **ports and adapters**, with domain and application logic independent of external integrations and dependencies directed toward the core. MCP/CLI entry points and infrastructure integrations connect through ports/adapters. Protocol handling, provider SDKs, credentials, network and storage details must not determine the domain/application implementation; a composition boundary wires concrete adapters to the core's contracts.

This is an explicit material requirement, not proof that the present folder structure already satisfies it and not authorization for a refactor. The implementation plan must assess existing boundaries, identify only necessary migration and define observable acceptance of dependency direction and adapter substitution. It does not require creating a new CLI; the earlier decision to retire legacy Studio/CSV/CLI after successful replacement acceptance remains conditional on that acceptance.

## Relationship to the existing architecture

The [2026-12-10 architecture](decisions/landing-tool-architecture.md) retains its mechanics where compatible. This specification governs the agreed product behavior; it does not redesign those mechanics.

| Section | Existing design and alignment needed |
| --- | --- |
| §4: core and ports | Retain and complete the hexagonal boundaries. Catalogue builds supplied page definitions; product-card reads, content preparation and section choice need application use cases behind ports. Analytics supplies embedded tracking configuration without management API calls in v1. Working measurement must be demonstrated; a new PostHog management API is not implied. |
| §7: MCP contract | Requires prepared sections/content and has no explicit product or offer input. It returns `planned_urls`, with live confirmation through `effects.status`, while the effect result carries no URLs. Align the product-level request and confirmed UTM-link result; preserve signed propose/approval/execute/reconcile, pinned inputs and idempotency. This does not require a single synchronous MCP call. |
| §8: publication and A/B | Keep the configured client domain, distinct variant paths, private live-set preservation, consent and PostHog EU event attribution. Generate and return UTM links; integrate actual form-recipient acceptance. Design deviations require owner approval before publication. Traffic splitting remains with the campaign; no PostHog Experiment object or feature flag is required. |

The [existing acceptance criteria](../intent/landing-tool/criteria.md), including AC-12/13/22–24, do not fully cover the agreed product-level workflow and need alignment. This document records required outcomes, not completed validation.

## Open implementation details

The numeric time target, source responsibilities and owner-only design exception are settled above. Exact request/result/status schemas, product-card and recipient contracts, content-generation mechanism, reference-conformity procedure, asynchronous orchestration and UTM value scheme remain technical proposals in the [plan](implementation-plan.md). Its owner decisions and external prerequisites are explicit; approval of the requirements does not approve those proposals or authorize implementation, merge or deployment.
