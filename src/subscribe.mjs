import { validateLead, deliverLead } from "./_lib/leads.mjs";
import { deliverToLoops } from "./_lib/loops.mjs";
import runtime from "./_lib/runtime.json" with { type: "json" };

// Hub publications have no fixed version list: the page's own version and campaign are accepted when well-formed.
function versionsFor(body) {
  if (runtime.versions) return runtime.versions;
  const { version, campaign } = body ?? {};
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(version ?? "") && version.length <= 120 && /^[A-Za-z0-9_.-]{1,150}$/.test(campaign ?? "")
    ? { [version]: campaign }
    : {};
}
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host)
        return res.status(403).json({ error: "invalid_origin" });
    } catch {
      return res.status(403).json({ error: "invalid_origin" });
    }
  }
  if (!req.headers["content-type"]?.startsWith("application/json"))
    return res.status(415).json({ error: "json_required" });
  if (Number(req.headers["content-length"] || 0) > 8192)
    return res.status(413).json({ error: "too_large" });
  let lead;
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    if (JSON.stringify(body || {}).length > 8192)
      return res.status(413).json({ error: "too_large" });
    lead = validateLead(body, versionsFor(body));
  } catch {
    return res.status(400).json({ error: "invalid_request" });
  }
  if (runtime.demoMode) return res.status(503).json({error: "demo_mode"});
  if (runtime.leadDelivery?.kind === "loops") {
    try {
      await deliverToLoops(lead, runtime.leadDelivery, { host: req.headers.host });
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
