// Brand favicons: one PNG for the browser tab and one apple-touch icon per client. The client's files live in
// clients/<id>/landings/assets and are named by clients/<id>/profile.json `favicon` (the one home); the profile
// bundle (scripts/profile-bundle.mjs) carries a copy under favicon/. Engine pages serve each icon content-addressed under
// /_assets/<sha256 of its bytes>/<bundle path>, so a new publication and the operator refresh give the same URL.
import { createHash } from "node:crypto";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const FAVICON_LIMITS = {
  icon: { min: 16, max: 64, bytes: 16 * 1024 },
  apple_touch_icon: { min: 120, max: 512, bytes: 128 * 1024 },
};
export const FAVICON_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.png$/;

// A favicon is a square PNG within its role's size and byte limits; returns its side in pixels.
export function checkFaviconPng(bytes, role, label = role) {
  const limit = FAVICON_LIMITS[role];
  if (!limit) throw Error(`favicon: unknown role ${role}`);
  const data = Buffer.from(bytes ?? []);
  if (data.length > limit.bytes) throw Error(`favicon ${label}: larger than ${limit.bytes} bytes`);
  if (data.length < 33 || !data.subarray(0, 8).equals(SIGNATURE) || data.readUInt32BE(8) !== 13 || data.toString("latin1", 12, 16) !== "IHDR")
    throw Error(`favicon ${label}: not a PNG file`);
  const width = data.readUInt32BE(16), height = data.readUInt32BE(20);
  if (width !== height || width < limit.min || width > limit.max)
    throw Error(`favicon ${label}: expected a square PNG of ${limit.min}-${limit.max} px`);
  return width;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const contentAddressed = (path, bytes) => `/_assets/${sha256(bytes)}/${path}`;

// favicon: { icon, apple_touch_icon } paths; read: path -> bytes; href: where the page finds the file.
// Returns the files to emit (deployment path -> bytes) and the head tags that reference them.
export async function faviconAssets(favicon, read, href = contentAddressed) {
  if (!favicon) return { files: {}, links: [], html: "" };
  const files = {}, links = [];
  for (const role of ["icon", "apple_touch_icon"]) {
    if (!favicon[role]) continue;
    const bytes = Buffer.from(await read(favicon[role]));
    const size = checkFaviconPng(bytes, role, favicon[role]);
    const url = href(favicon[role], bytes);
    files[url.slice(1)] = bytes;
    links.push(role === "icon"
      ? { rel: "icon", type: "image/png", sizes: `${size}x${size}`, href: url }
      : { rel: "apple-touch-icon", href: url });
  }
  const html = links.map((link) => `<link ${Object.entries(link).map(([name, value]) => `${name}="${value}"`).join(" ")}>`).join("");
  return { files, links, html };
}

const EXISTING = /<link\b(?=[^>]*\brel\s*=\s*["']?(?:shortcut\s+)?(?:icon|apple-touch-icon)\b["'\s>\/])[^>]*>[ \t]*\r?\n?[ \t]*/gi;

// Replaces every icon and apple-touch-icon link in the page head with the given tags (placed right before </head>);
// nothing else in the page changes, and applying it twice gives the same page.
export function applyFavicon(page, html) {
  const end = page.search(/<\/head\s*>/i);
  if (end < 0) throw Error("favicon: the page has no </head>");
  const head = page.slice(0, end).replace(EXISTING, "");
  return head + html + page.slice(end);
}

