import test from "node:test";
import assert from "node:assert/strict";
const mod = await import("../src/leads.mjs").catch(() => ({}));
const valid = {
  email: " Person@Example.com ",
  version: "budget",
  campaign: "reverse_budget",
  source: "hero",
  consent: true,
  utm: { utm_source: "test", utm_campaign: "visitor" },
  website: "",
};
test("lead validates consent and email; campaign is fixed by version manifest", () => {
  assert.equal(typeof mod.validateLead, "function");
  const lead = mod.validateLead(valid, { budget: "reverse_budget" });
  assert.equal(lead.email, "person@example.com");
  assert.equal(lead.campaign, "reverse_budget");
  assert.equal(
    mod.validateLead(
      { ...valid, campaign: "spoofed" },
      { budget: "reverse_budget" },
    ).campaign,
    "reverse_budget",
  );
  for (const patch of [
    { email: "bad" },
    { consent: false },
    { version: "unknown" },
    { source: "bad" },
  ])
    assert.throws(() =>
      mod.validateLead({ ...valid, ...patch }, { budget: "reverse_budget" }),
    );
});
test("missing webhook and failed delivery never report success", async () => {
  assert.equal(typeof mod.deliverLead, "function");
  await assert.rejects(() => mod.deliverLead(valid, {}), /not configured/);
  await assert.rejects(
    () =>
      mod.deliverLead(
        valid,
        { url: "https://example.test" },
        async () => new Response("fail", { status: 500 }),
      ),
    /delivery failed/,
  );
  const payloads = [];
  await mod.deliverLead(
    valid,
    { url: "https://example.test" },
    async (url, options) => {
      payloads.push(JSON.parse(options.body));
      return new Response("{}", { status: 200 });
    },
  );
  assert.equal(payloads[0].email, " Person@Example.com ");
});
