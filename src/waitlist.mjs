import { readFile } from "node:fs/promises";

const source = (name) => readFile(new URL(name, import.meta.url));

// The /api/subscribe function and the client config it reads, for every published artifact.
// A local build pins its version list. A Hub publication shares one handler across all landings of
// the client, so `versions: null` accepts any well-formed page version and its campaign.
export async function waitlistFiles({ leadDelivery, demoMode = false, versions = null }) {
  return {
    "api/subscribe.mjs": await source("./subscribe.mjs"),
    "api/_lib/leads.mjs": await source("./leads.mjs"),
    "api/_lib/loops.mjs": await source("./loops.mjs"),
    "api/_lib/runtime.json": Buffer.from(JSON.stringify({ demoMode, leadDelivery, versions })),
  };
}
