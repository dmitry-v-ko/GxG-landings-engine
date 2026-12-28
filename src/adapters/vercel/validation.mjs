import { trackingPath } from "../posthog/tracking.mjs";

export class PublisherError extends Error {
  constructor(code, message, outcome = "failed_before_effect") {
    super(message);
    this.name = "PublisherError";
    this.code = code;
    this.outcome = outcome;
    this.retryable = code === "rate_limited" || code === "temporarily_unavailable";
  }
}

export const unknown = () => new PublisherError("outcome_unknown", "Publication outcome is unknown; reconcile the intent without deploying again", "outcome_unknown");

export function tracked(html) {
  const page = html.replace(/<!--[\s\S]*?-->/g, "");
  // Legacy builds load /landing.js; catalogue builds load a content-addressed tracking script. Pages published
  // before a tracker update keep their own version, so any content-addressed path counts, not only the current one.
  const scripts = [...page.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)].map(match => match[1]);
  return scripts.some(src => src === "/landing.js" || src === trackingPath || /^\/_tracking\/[0-9a-f]{64}\.js$/.test(src))
    && /\bdata-posthog-key=["'][^"']+["']/i.test(page)
    && /\bdata-posthog-host=["']https:\/\/eu\.i\.posthog\.com["']/i.test(page)
    && /\bclass=["'][^"']*\banalytics-consent\b[^"']*["']/i.test(page);
}

export function encodeFiles(files) {
  if (!files || typeof files !== "object" || Array.isArray(files)) throw new PublisherError("invalid_input", "Expected a file-path to bytes map");
  const entries = Object.entries(files);
  if (!entries.length) throw new PublisherError("invalid_input", "No publication files");
  return Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b)).map(([path, bytes]) => {
    if (!/^[a-zA-Z0-9_/-][a-zA-Z0-9._/-]*$/.test(path) || path.startsWith("/") || path.split("/").some(p => !p || p.startsWith("."))
      || /(?:^|\/)(?:manifest|live-set|deployment-state|intent-list)\.json$/i.test(path)) {
      throw new PublisherError("invalid_input", "Unsafe or private publication file path");
    }
    if (typeof bytes !== "string" && !(bytes instanceof Uint8Array)) throw new PublisherError("invalid_input", "Publication files must contain strings or bytes");
    return [path, Buffer.from(bytes).toString("base64")];
  }));
}

export const decodeFiles = files => Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, Buffer.from(bytes, "base64")]));

// A landing page file: h/<route>/<variant>/index.html (pages published before short codes) or <code>/index.html.
export const PAGE_FILE = /^(?:h\/[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*|[a-z0-9]{6})\/index\.html$/;

export function pageUrls(files, baseUrl) {
  const pages = Object.keys(files).filter(path => PAGE_FILE.test(path));
  if (!pages.length) throw new PublisherError("invalid_input", "No landing page files");
  for (const path of pages) if (!tracked(Buffer.from(files[path], "base64").toString("utf8"))) throw new PublisherError("invalid_input", "Landing page lacks tracking");
  return pages.map(path => `${baseUrl}/${path.slice(0, -10)}`);
}
