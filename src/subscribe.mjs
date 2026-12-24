import { validateLead, deliverLead } from "./_lib/leads.mjs";
import { deliverToLoops } from "./_lib/loops.mjs";
import runtime from "./_lib/runtime.json" with { type: "json" };

import pages from "./_lib/pages.json" with { type: "json" };

// Hub: every published page is recorded at publication as "<build>/<version>" with its campaign and the
// consent text version shown on it. Unknown pages are refused. Local builds pin their version list.
function pageFor(body) {
  if (runtime.source !== "hub") return { versions: runtime.versions, consentTextVersion: runtime.leadDelivery?.consentTextVersion };
  const key = `${body?.build}/${body?.version}`;
  if (typeof body?.build !== "string" || typeof body?.version !== "string" || !Object.hasOwn(pages, key)) return null;
  return { versions: { [body.version]: pages[key].campaign }, consentTextVersion: pages[key].consentTextVersion };
}
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  const origin = req.headers.origin;
  let host = req.headers.host;
  if (origin) {
    try {
      const from = new URL(origin).host;
      if (from !== req.headers.host && !(runtime.allowedHosts ?? []).includes(from))
        return res.status(403).json({ error: "invalid_origin" });
      host = from;
    } catch {
      return res.status(403).json({ error: "invalid_origin" });
    }
  }
  if (!req.headers["content-type"]?.startsWith("application/json"))
    return res.status(415).json({ error: "json_required" });
  if (Number(req.headers["content-length"] || 0) > 8192)
    return res.status(413).json({ error: "too_large" });
  let lead, page;
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    if (JSON.stringify(body || {}).length > 8192)
      return res.status(413).json({ error: "too_large" });
    page = pageFor(body);
    if (!page) return res.status(400).json({ error: "invalid_request" });
    lead = validateLead(body, page.versions);
  } catch {
    return res.status(400).json({ error: "invalid_request" });
  }
  if (runtime.demoMode) return res.status(503).json({error: "demo_mode"});
  // A Hub artifact writes only to the client's own Loops audience: no generic webhook fallback.
  if (runtime.source === "hub" && runtime.leadDelivery?.kind !== "loops")
    return res.status(503).json({ error: "receiver_not_configured" });
  if (runtime.leadDelivery?.kind === "loops") {
    try {
      // Pages published before a consent version was configured recorded none. Their text is fixed in their own
      // immutable HTML (landingVersion and landingCampaign name the page), so the lead says so instead of borrowing
      // today's version.
      await deliverToLoops(lead, { ...runtime.leadDelivery, consentTextVersion: page.consentTextVersion || "as-shown-on-page" }, { host });
      return res.status(200).json({ ok: true, saved: "loops" });
    } catch (e) {
      if (e.code === "loops_not_configured")
        return res.status(503).json({ error: "receiver_not_configured" });
      return res.status(502).json({ error: "delivery_failed" });
    }
  }
  if (!process.env.LEAD_WEBHOOK_URL)
    return res.status(503).json({ error: "receiver_not_configured" });
  try {
    await deliverLead(lead, {
      url: process.env.LEAD_WEBHOOK_URL,
      token: process.env.LEAD_WEBHOOK_TOKEN,
    });
    return res.status(200).json({ ok: true });
  } catch {
    return res.status(502).json({ error: "delivery_failed" });
  }
}
