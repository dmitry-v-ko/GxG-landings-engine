import { createHash } from "node:crypto";
export function validateLead(body, versions) {
  if (!body || typeof body !== "object") throw Error("invalid_request");
  const email = String(body.email || "")
    .trim()
    .toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw Error("invalid_email");
  if (body.consent !== true) throw Error("consent_required");
  if (!Object.hasOwn(versions, body.version)) throw Error("invalid_version");
  if (!["hero", "closing"].includes(body.source)) throw Error("invalid_source");
  if (body.website) throw Error("invalid_request");
  const utm = {};
  for (const k of [
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_content",
    "utm_term",
  ])
    if (typeof body.utm?.[k] === "string") utm[k] = body.utm[k].slice(0, 150);
  const adId = typeof body.ad_id === "string" && /^\d{16,20}$/.test(body.ad_id) ? body.ad_id : undefined;
  return {
    email,
    version: body.version,
    campaign: versions[body.version],
    source: body.source,
    consent: true,
    utm,
    ...(adId ? { ad_id: adId } : {}),
    created_at: new Date().toISOString(),
  };
}
export async function deliverLead(lead, settings, fetcher = fetch) {
  if (!settings.url) throw Error("Lead receiver not configured");
  const u = new URL(settings.url);
  if (u.protocol !== "https:") throw Error("Lead receiver requires HTTPS");
  const key = createHash("sha256")
    .update(lead.email.toLowerCase().trim() + "|" + lead.version)
    .digest("hex");
  const r = await fetcher(u.href, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": key,
      ...(settings.token ? { Authorization: "Bearer " + settings.token } : {}),
    },
    body: JSON.stringify(lead),
  });
  if (!r.ok) throw Error("Lead delivery failed");
}
