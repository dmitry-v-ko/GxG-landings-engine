// Loops delivery for landing leads. Each client names its own key variable and mailing list;
// there is no shared key and no fallback to another client's key.
const ENDPOINT = "https://app.loops.so/api/v1/contacts/update";
const KEY_ENV = /^LOOPS_API_KEY_[A-Z0-9]+(?:_[A-Z0-9]+)*$/;
const LIST_ENV = /^LOOPS_LIST_[A-Z0-9]+(?:_[A-Z0-9]+)*$/;
const PAIR_ID = /^p[a-p]{16}$/;
const CONTACT_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const UTM = {
  utm_source: "utmSource",
  utm_medium: "utmMedium",
  utm_campaign: "utmCampaign",
  utm_content: "utmContent",
  utm_term: "utmTerm",
};

export class LoopsDeliveryError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// Shape check for profile.json "leadDelivery". The list id is either committed (mailingListId) or read from
// the client's own env variable (mailingListIdEnv). Empty values mean "not switched on yet".
export function validateLeadDelivery(delivery, clientId) {
  if (delivery === undefined) return;
  const where = `Invalid profile.json: ${clientId} leadDelivery`;
  if (delivery?.kind === "webhook") return;
  if (delivery?.kind !== "loops") throw Error(`${where}: kind must be "loops" or "webhook"`);
  if (delivery.client !== clientId) throw Error(`${where}: client must equal the profile id`);
  // Names are derived from the client id, so two clients cannot swap each other's variables.
  const suffix = clientId.toUpperCase().replace(/-/g, "_");
  if (delivery.apiKeyEnv !== "LOOPS_API_KEY_" + suffix)
    throw Error(`${where}: apiKeyEnv must be LOOPS_API_KEY_${suffix}`);
  for (const k of ["userGroup", "consentTextVersion"])
    if (typeof delivery[k] !== "string") throw Error(`${where}: ${k} must be a string`);
  const byEnv = delivery.mailingListIdEnv !== undefined;
  if (byEnv ? delivery.mailingListIdEnv !== "LOOPS_LIST_" + suffix || delivery.mailingListId !== undefined : typeof delivery.mailingListId !== "string")
    throw Error(`${where}: set either mailingListId or mailingListIdEnv LOOPS_LIST_${suffix}`);
  if (!delivery.userGroup) throw Error(`${where}: userGroup is required`);
}

// Two clients must never share one Loops key or list variable.
export function assertSeparateLoopsKeys(profiles) {
  const owners = new Map();
  for (const p of profiles) {
    const d = p?.leadDelivery;
    if (d?.kind !== "loops") continue;
    for (const name of [d.apiKeyEnv, d.mailingListIdEnv].filter(Boolean)) {
      if (owners.has(name)) throw Error(`Loops variable ${name} is shared by ${owners.get(name)} and ${p.id}`);
      owners.set(name, p.id);
    }
  }
}

function listId(delivery, env) {
  if (delivery.mailingListIdEnv !== undefined)
    return LIST_ENV.test(delivery.mailingListIdEnv) ? env[delivery.mailingListIdEnv] : "";
  return delivery.mailingListId;
}

function safeHost(host) {
  const h = String(host || "").toLowerCase();
  return /^[a-z0-9.-]{1,253}(:\d{1,5})?$/.test(h) ? h : "unknown";
}

export function loopsContact(lead, delivery, { host, list, now = new Date() } = {}) {
  const contact = {
    email: lead.email,
    source: `landing:${lead.version}@${safeHost(host)}`,
    userGroup: delivery.userGroup,
    mailingLists: { [list]: true },
    landingVersion: lead.version,
    landingCampaign: lead.campaign,
    landingForm: lead.source,
    waitlistConsent: true,
    waitlistConsentAt: now.toISOString(),
    waitlistConsentVersion: delivery.consentTextVersion,
  };
  for (const [k, prop] of Object.entries(UTM)) if (lead.utm?.[k]) contact[prop] = lead.utm[k];
  if (PAIR_ID.test(lead.utm?.utm_content ?? "")) contact.pairId = lead.utm.utm_content;
  if (lead.ad_id) contact.adId = lead.ad_id;
  return contact;
}

export function loopsReceipt({ id }) {
  return {
    ok: true,
    saved: "loops",
    ...(typeof id === "string" && CONTACT_ID.test(id) ? { waitlist_id: id } : {}),
  };
}

// Upserts one contact. `subscribed` is never sent: Loops subscribes new contacts by default and
// sending it would re-subscribe people who unsubscribed. No retries, so a slow success is never duplicated.
export async function deliverToLoops(lead, delivery, { env = process.env, host, fetcher = fetch, now } = {}) {
  if (delivery?.kind !== "loops" || !KEY_ENV.test(delivery.apiKeyEnv ?? ""))
    throw new LoopsDeliveryError("loops_not_configured");
  const key = env[delivery.apiKeyEnv];
  const list = listId(delivery, env);
  if (!key || !list || !delivery.consentTextVersion || !delivery.userGroup)
    throw new LoopsDeliveryError("loops_not_configured");
  let r;
  try {
    r = await fetcher(ENDPOINT, {
      method: "PUT",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify(loopsContact(lead, delivery, { host, list, now })),
    });
  } catch {
    throw new LoopsDeliveryError("loops_unreachable");
  }
  let result = null;
  try {
    result = await r.json();
  } catch {}
  if (r.ok && result?.success === true) return { id: String(result.id ?? "") };
  if (r.status === 429 || r.status >= 500) throw new LoopsDeliveryError("loops_unavailable");
  throw new LoopsDeliveryError("loops_rejected");
}
