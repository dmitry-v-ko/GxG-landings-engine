# Brief: landing engine

Intent of this repository. The design is in [`decisions/landing-tool-architecture.md`](decisions/landing-tool-architecture.md); the acceptance criteria are in [`../intent/landing-tool/criteria.md`](../intent/landing-tool/criteria.md).

## Why

We are building a system for testing marketing hypotheses. To test a hypothesis, an agent needs a landing page that is live, looks like the client's brand and records what visitors do, within minutes and without a designer or a developer for each publication. The landing engine is one module of that system: a tool that agents call to get such a page. Its value is a repeatable path from a prepared hypothesis to a page ready for advertising traffic, without rebuilding the page or losing the client's visual identity.

## For whom

- **Agents** that formulate and test hypotheses: they call the tool and receive links with a verifiable publication status.
- **The human manager** who launches the ad campaign: they point each ad at one of the links.
- **The owner**, who adds clients, accepts their visual references and decides which agents may publish for which client.

## Checkable result

An agent passes the tool a hypothesis, the texts it wants on the page and the current client. The tool assembles a landing from pre-built blocks and layouts, applies the client's landing design, includes analytics set up for A/B testing when asked, and publishes it to the client's configured site. The agent gets a link to each version and confirmation that publication succeeded; a planned address alone is not the result.

## Success check

1. An agent with the required client grant and automatic approval under Hub's policy passes a hypothesis, texts and a client and, with no human involved, gets confirmed live links within minutes.
2. The rendered landing matches the agreed landing references on mobile and desktop, including the owner's accepted deviations. Visual fidelity is checked separately from technical validity and the structural wireframe; [current ReVerse design decisions](catalogue/design-c.md) govern its reference comparison.
3. Opening a published link and accepting analytics consent sends a `landing_view` to the client's analytics, where it can be observed and attributed to the hypothesis and version.
4. Two versions of one hypothesis have different working links and distinguishable events, so an A/B test can send traffic to each.

Detailed evidence and existing acceptance limits remain in the linked criteria.

## Boundaries and dependencies

The engine uses client profiles read through Hub, the shared catalogue, the client's configured publication target and analytics. Autonomous publication depends on the required grants and Hub approval policy; other requests follow that policy. Publishing a new hypothesis must preserve previously live pages. Analytics respects consent and excludes visitor email; credentials stay out of public output.

Landing and ad styles remain separate, and each is judged against its own references. Shared client context does not make the landing's design the ad design.

## Non-goals

- The agents themselves, and how they invent hypotheses or texts.
- Storing the client's profile (design, tone of voice, audience): it lives as one folder per client in shared file storage outside the engine, which the engine only reads through GxG Hub.
- Access control and routing: GxG Hub does that; the engine is a separate module connected through it.
- Ad creatives and banners: a separate sibling service that shares the client profile and the hypothesis.
- Launching ad campaigns: a human manager does it.
- Collecting results and judging whether a hypothesis worked.
