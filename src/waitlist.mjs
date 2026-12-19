import { readFile } from "node:fs/promises";

const source = (name) => readFile(new URL(name, import.meta.url));

export const PAGES_PATH = "api/_lib/pages.json";
export const UTM_VALUE = /^[a-z0-9_.-]{1,64}$/;

// The /api/subscribe function and the client config it reads, for every published artifact.
// A local build pins its version list (`versions`). A Hub publication (`source: "hub"`) records each page it
// publishes in `pages` ("<build>/<version>" → campaign and consent text version); the publisher keeps earlier
// pages' entries when a newer publication replaces api/.
export async function waitlistFiles({ leadDelivery, demoMode, source: origin = "local", versions = null, pages = {} }) {
  if (typeof demoMode !== "boolean") throw Error("waitlist demoMode must be a boolean");
  return {
    "api/subscribe.mjs": await source("./subscribe.mjs"),
    "api/_lib/leads.mjs": await source("./leads.mjs"),
    "api/_lib/loops.mjs": await source("./loops.mjs"),
    "api/_lib/runtime.json": Buffer.from(JSON.stringify({ source: origin, demoMode, leadDelivery, versions })),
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
  return { demoMode: settings.demoMode !== false, utmKnown: known };
}
