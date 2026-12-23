// One place per client for third-party analytics: the "analytics" object of clients/<id>/profile.json.
// Only verified identifiers are accepted, never code: pages load the vendors' own scripts by id after consent.
// Meta Pixel and Google Tag Manager need marketing consent; Google Analytics needs analytics consent.
// With a CookieYes site key, CookieYes categories are that consent (advertisement and analytics).
export const CLIENT_ANALYTICS = {
  metaPixelId: { pattern: /^[1-9][0-9]{14,15}$/, label: "Meta Pixel ID: 15-16 digits", attribute: "data-meta-pixel", bundle: "meta_pixel_id" },
  gaMeasurementId: { pattern: /^G-[A-Z0-9]{4,12}$/, label: "Google Analytics 4 ID: G-…", attribute: "data-analytics", bundle: "ga_measurement_id" },
  gtmContainerId: { pattern: /^GTM-[A-Z0-9]{4,10}$/, label: "Google Tag Manager ID: GTM-…", attribute: "data-gtm", bundle: "gtm_container_id" },
  // The consent banner itself: with it, the CookieYes banner replaces the page's own consent prompt.
  cookieYesSiteKey: { pattern: /^[a-f0-9]{24,32}$/, label: "CookieYes site key: 24-32 hex characters from the CookieYes install code", attribute: "data-cookieyes", bundle: "cookieyes_site_key" },
};

// Empty strings mean "not set" and are dropped, so a cleared Studio field removes the id.
export function validateClientAnalytics(value, where = "analytics") {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error(`${where}: an object is required`);
  const result = {};
  for (const [key, id] of Object.entries(value)) {
    const rule = CLIENT_ANALYTICS[key];
    if (!rule) throw Error(`${where}: unknown setting ${key}; allowed: ${Object.keys(CLIENT_ANALYTICS).join(", ")}`);
    if (id === "") continue;
    if (typeof id !== "string" || !rule.pattern.test(id)) throw Error(`${where}.${key}: ${rule.label}`);
    result[key] = id;
  }
  return result;
}

// Body attributes for the page; ids are pattern-checked, so they need no escaping.
export function analyticsAttributes(value) {
  const ids = validateClientAnalytics(value);
  return Object.entries(ids).filter(([key]) => key !== "gaMeasurementId")
    .map(([key, id]) => `${CLIENT_ANALYTICS[key].attribute}="${id}"`).join(" ");
}

// Client profile bundle form (snake_case), merged into profile.analytics next to posthog_region.
export function bundleAnalytics(value) {
  return Object.fromEntries(Object.entries(validateClientAnalytics(value)).map(([key, id]) => [CLIENT_ANALYTICS[key].bundle, id]));
}

export function fromBundleAnalytics(analytics = {}) {
  const result = {};
  for (const [key, rule] of Object.entries(CLIENT_ANALYTICS))
    if (analytics[rule.bundle] !== undefined) result[key] = analytics[rule.bundle];
  return validateClientAnalytics(result, "profile.analytics");
}
