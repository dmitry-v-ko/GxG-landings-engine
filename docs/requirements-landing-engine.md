# Landing engine requirements

Date: 2026-12-14. The owner agreed to the product-level responsibility split explained below and instructed: «Согласуем. Сохрани в файле спек». This records agreed behavior, not an approved implementation design or evidence that it is implemented. Purpose and scope remain in [intent.md](intent.md).

## Inputs and responsibilities

The universal tool serves agents via MCP across different clients, products and marketing hypotheses. The agent supplies the task, hypothesis description, offer, what is being tested on the landing, client and product. Prepared page text and section definitions are not mandatory product-level inputs.

The tool turns that context into page content and section choices, then assembles a complete landing for the specified product and offer in the client's design. It uses the existing [constructor model](CATALOG-MIGRATION-PLAN.md#модель): page = theme + sections; section = type + variant + content + options. ReVerse is one theme, not the product boundary. This responsibility does not select a content-generation mechanism or require a new visual editor.

The tool configures working PostHog measurement for the landing and experiment, publishes on the client's configured domain, and returns the confirmed live URL with UTM parameters to the requesting agent. For A/B variants, it returns a distinct working link for each variant. The human campaign manager can use these links to send traffic; the tool does not launch campaigns or judge their results.

## Observable acceptance

- A granted agent covered by Hub's automatic approval policy supplies the product context and gets a complete landing and confirmed live link within minutes, without a designer, developer or other human intervention for each publication.
- The page presents the specified product and offer and supports the stated test. The complete page matches the agreed landing references on mobile and desktop, including accepted deviations. Visual fidelity is checked separately from technical validity or a structural wireframe; [ReVerse decisions](catalogue/design-c.md) apply to that client's comparison.
- The returned link opens the published page on the client's domain and includes UTM parameters. A planned address alone does not establish completion.
- With analytics consent, page visits and supported interactions are observable in the client's PostHog EU project, attributed to the hypothesis and variant with UTM attribution preserved. Existing `landing_view`, `cta_click` and `lead_submitted` semantics apply. No events are sent before consent or after refusal/withdrawal; visitor email is excluded and UTM values are sanitised.
- A/B variants have distinct links and distinguishable events. Publication preserves previously live pages; repeats and uncertain outcomes retain the architecture's idempotency and reconciliation protections.

## Material boundaries

The separate engine remains behind GxG Hub via MCP. Hub owns identity, grants, routing and bounded publication approval; automatic publication applies only within those grants and policy. Client profiles remain in shared storage, read through Hub. Existing Astro catalogue, client-domain binding, publication safeguards and secret handling remain applicable.

Landing and ad styles stay separate, each checked against its own references. Creating agents, inventing hypotheses, writing client profiles, producing ads and managing campaigns remain outside this tool. UTM support introduces neither fixed parameter values nor a campaign-management system. Working analytics does not imply new PostHog dashboards, Experiment objects or feature flags.

## Relationship to the existing architecture

The [2026-12-10 architecture](decisions/landing-tool-architecture.md) retains its mechanics where compatible. This specification governs the agreed product behavior; it does not redesign those mechanics.

| Section | Existing design and alignment needed |
| --- | --- |
| §4: core and ports | Catalogue builds supplied page definitions; Analytics supplies embedded tracking configuration without management API calls in v1. Responsibility for deriving content and section choices must be connected to these boundaries. Working measurement must be demonstrated; a new PostHog management API is not implied. |
| §7: MCP contract | Requires prepared sections/content and has no explicit product or offer input. It returns `planned_urls`, with live confirmation through `effects.status`, while the effect result carries no URLs. Align the product-level request and confirmed UTM-link result; preserve signed propose/approval/execute/reconcile, pinned inputs and idempotency. This does not require a single synchronous MCP call. |
| §8: publication and A/B | Keep the configured client domain, distinct variant paths, private live-set preservation, consent and PostHog EU event attribution. Incoming UTM tracking already exists in the design; constructing and returning live links with UTM still needs specification. Traffic splitting remains with the campaign; no PostHog Experiment object or feature flag is required. |

The [existing acceptance criteria](../intent/landing-tool/criteria.md), including AC-12/13/22–24, do not fully cover the agreed product-level workflow and need alignment. This document records required outcomes, not completed validation.

## Open implementation details

Exact input/output schemas, the content-generation and section-selection mechanism, synchronous versus asynchronous orchestration of the product workflow, and the numeric meaning of “within minutes” remain unsettled. UTM value sourcing and its contract also need definition without invented defaults. These details are not settled by the owner's approval of the behavior, and this specification grants no implementation, merge or deployment authorization.
