# Brief: landing engine

Intent of this repository. The design is in [`decisions/landing-tool-architecture.md`](decisions/landing-tool-architecture.md); the acceptance criteria are in [`../intent/landing-tool/criteria.md`](../intent/landing-tool/criteria.md).

## Why

We are building a system for testing marketing hypotheses. To test a hypothesis, an agent needs a landing page that is live, looks like the client's brand and records what visitors do, within minutes and without a designer or a developer. The landing engine is one module of that system: a tool that agents call to get such a page.

## For whom

- **Agents** that formulate and test hypotheses: they call the tool and receive a link.
- **The human manager** who launches the ad campaign: they point each ad at one of the links.
- **The owner**, who adds clients and decides which agents may publish for which client.

## Checkable result

An agent passes the tool a hypothesis (for example, "a finance assistant that tells you how much you spent on your ex"), the texts it wants on the page and the current client. The tool assembles a landing from pre-built blocks and layouts, applies the client's design, includes analytics set up for A/B testing when asked, and publishes it to a site that is ready for an ad campaign. The agent gets back the link to each published version.

## Success check

1. An agent passes one hypothesis, texts and a client and, with no human involved, gets a link to a published landing in the client's design.
2. Opening that link sends a `landing_view` event to the client's analytics.
3. Two versions of one hypothesis have different links, so an A/B test can send traffic to each.

## Non-goals

- The agents themselves, and how they invent hypotheses or texts.
- Storing the client's profile (design, tone of voice, audience): it lives in one shared place outside the engine, which the engine only reads.
- Ad creatives and banners: a separate sibling service that shares the client profile and the hypothesis.
- Launching ad campaigns: a human manager does it.
- Collecting results and judging whether a hypothesis worked.

## Open questions

The owner's questions for the architecture discussion, each with a recommended answer, are in [the design, section 11](decisions/landing-tool-architecture.md#11-questions-for-the-owner): where the client profile lives, whether each client is its own tenant, when publication needs a human, whether to create analytics experiments, the fate of the local studio, the block format, the public domain and where the engine runs.
