# Intent

## Why

Agents and marketing teams need to test hypotheses for different clients and products without commissioning a landing page each time. The goal is a universal tool for agents via MCP: a repeatable way to get a complete, measurable landing live within minutes, without a designer or developer for each publication.

## Result

An agent supplies the task, hypothesis description, offer, what is being tested on the landing, client and product. From that context, the tool assembles a complete landing from the shared constructor in the specified client's design, featuring the specified product and offer. The agent need not supply ready-made page text or section definitions. The established [catalogue model](CATALOG-MIGRATION-PLAN.md#модель) applies: page = theme + sections; section = type + variant + content + options. ReVerse is one client theme.

The tool configures PostHog analytics for the landing and experiment, publishes on the client's domain, and returns the confirmed live link to the agent, including UTM parameters. The human campaign manager can use that link to send advertising traffic, with UTM attribution preserved in analytics.

## Done when

1. A granted agent covered by Hub's automatic approval policy supplies those inputs and receives working links on the client's domain within minutes, without human intervention. Each complete page presents the specified product and offer and supports the stated test.
2. The complete landing matches the agreed landing references on mobile and desktop, including accepted deviations. Visual fidelity is checked independently of technical validity and the structural wireframe; [ReVerse design decisions](catalogue/design-c.md) apply to that client's comparison.
3. Opening the returned UTM link and accepting analytics consent produces an observable `landing_view` in the client's PostHog EU project, attributable to the hypothesis, variant and UTM source. Refusal or withdrawal stops analytics; visitor email is excluded and UTM values are sanitised.
4. A/B variants have distinct working links and distinguishable events. Publishing a new hypothesis preserves existing live pages.

## Boundaries

The engine is a separate module accessed through GxG Hub via MCP. Hub owns access, routing and bounded publication approval; the engine reads client profiles from shared storage. Credentials stay out of public output. The shared constructor is reused without a new visual editor.

Landing and ad styles are separate, each checked against its own references. Creating agents, inventing hypotheses, writing client profiles, producing ad creatives, launching campaigns and judging experiment results are outside this tool. Ad creatives belong to a sibling service; campaign launch remains with the human manager.

Agreed product behavior and architecture alignment needs are recorded in the [requirements](requirements-landing-engine.md). The [existing architecture](decisions/landing-tool-architecture.md) and [acceptance criteria](../intent/landing-tool/criteria.md) still need alignment; they do not yet fully specify or demonstrate this goal.
