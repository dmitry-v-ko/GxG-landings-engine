import { readFile } from "node:fs/promises";

const source = (name) => readFile(new URL(name, import.meta.url));

export const PAGES_PATH = "api/_lib/pages.json";
export const UTM_VALUE = /^[a-z0-9_.-]{1,64}$/;

// The /api/subscribe function and the client config it reads, for every published artifact.
// A local build pins its version list (`versions`). A Hub publication (`source: "hub"`) records each page it
// publishes in `pages` ("<build>/<version>" → campaign and consent text version); the publisher keeps earlier
// pages' entries when a newer publication replaces api/.
// A Hub page posts to /api/hub-subscribe/ (the same handler): the client domain serves its own /api/subscribe and
// rewrites only this path to the Hub project, so both kinds of page work on one domain. `allowedHosts` are the
// public hosts that reach the function through such a rewrite (their Origin differs from the function's host).
export async function waitlistFiles({ leadDelivery, demoMode, source: origin = "local", versions = null, pages = {}, allowedHosts = [] }) {
  if (typeof demoMode !== "boolean") throw Error("waitlist demoMode must be a boolean");
  return {
    "api/subscribe.mjs": await source("./subscribe.mjs"),
    "api/_lib/leads.mjs": await source("./leads.mjs"),
    "api/_lib/loops.mjs": await source("./loops.mjs"),
    ...(origin === "hub" ? { "api/hub-subscribe.mjs": Buffer.from('export { default } from "./subscribe.mjs";\n') } : {}),
    "api/_lib/runtime.json": Buffer.from(JSON.stringify({ source: origin, demoMode, leadDelivery, versions, ...(allowedHosts.length ? { allowedHosts } : {}) })),
    [PAGES_PATH]: Buffer.from(JSON.stringify(pages)),
  };
}

// Landing settings that published pages need: demo mode and the short list of known UTM identifiers.
// Anything but an explicit `demoMode: false` keeps demo mode on.
export function landingSettings(text) {
  const settings = JSON.parse(text);
  const list = settings.analyticsUtmValues ?? [];
  if (!Array.isArray(list) || list.some((v) => typeof v !== "string" || !UTM_VALUE.test(v)))
    throw Error("analyticsUtmValues: values of a-z, 0-9, _ . -");
  const known = [...new Set(list)];
  if (known.length > 50) throw Error("analyticsUtmValues: up to 50 distinct values");
  let baseHost;
  try { baseHost = settings.baseUrl ? new URL(settings.baseUrl).host : undefined; } catch {}
  return { demoMode: settings.demoMode !== false, utmKnown: known, ...(baseHost ? { allowedHosts: [baseHost] } : {}) };
}
