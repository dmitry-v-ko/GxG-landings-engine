// Creatives: one square Meta image rendered from short texts over a fixed style, with the client's logo and heading font.
// Rendering and storage are ports, so this logic knows nothing about the browser or the bucket behind them.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { CoreError, invalidInput } from "./core/errors.mjs";

export const CREATIVE_STYLES = Object.freeze({
  "glow-violet-square-1": { width: 1080, height: 1080, template: new URL("../catalogue/creatives/glow-violet-square-1/template.html", import.meta.url) },
});
export const MAX_CREATIVE_BYTES = 5 * 1024 * 1024;

// Letters, digits, spaces and ordinary punctuation only: no markup, control, bidi or emoji characters reach the page.
const TEXT = /^[\p{L}\p{M}\p{N} .,!?:;«»„“”"'’()%₽€$+\-–—/&№]*$/u;
const LIMITS = { headline: [1, 70], subline: [0, 110], cta: [0, 24] };

export function creativeInput({ headline, subline = "", cta = "", style }) {
  if (!Object.hasOwn(CREATIVE_STYLES, style ?? "")) invalidInput("style", "unknown creative style");
  const fields = { headline, subline, cta };
  for (const [name, [min, max]] of Object.entries(LIMITS)) {
    const value = fields[name];
    if (typeof value !== "string" || !value.isWellFormed()) invalidInput(name, "expected text");
    const text = value.normalize("NFC");
    const lines = text.split("\n");
    if (lines.length > (name === "headline" ? 4 : 1) || lines.some(line => !TEXT.test(line) || line !== line.trim() || /\s{2}/.test(line)))
      invalidInput(name, "only letters, digits, single spaces and basic punctuation are allowed");
    const length = [...text].length;
    if (length < min || length > max) invalidInput(name, "text length outside allowed range");
    fields[name] = text;
  }
  return { style, ...fields };
}

export const creativeId = input =>
  "cr-" + createHash("sha256").update(JSON.stringify([input.style, input.headline, input.subline, input.cta])).digest("hex").slice(0, 16);
export const creativePath = (client, creativeIdValue, sha256) => `${client}/${creativeIdValue}/${sha256}.png`;
export const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

const escape = text => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const dataUrl = (mime, bytes) => `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;

// Brand assets come only from the pinned client profile: heading font files and the logo for dark backgrounds.
export async function creativeBrand(snapshot) {
  const { profile } = snapshot;
  const logoPath = profile.logo?.on_dark ?? profile.logo?.primary;
  if (!logoPath) throw new CoreError("invalid_input", "The client profile has no logo", "client_ref");
  const mime = /\.svg$/i.test(logoPath) ? "image/svg+xml" : "image/png";
  const fonts = await Promise.all((profile.tokens?.font?.heading?.files ?? []).map(async file =>
    `@font-face{font-family:'BrandHeading';font-weight:${file.weight};font-style:${file.style ?? "normal"};src:url('${dataUrl("font/woff2", await snapshot.files(file.path))}') format('woff2')}`));
  return { logo: dataUrl(mime, await snapshot.files(logoPath)), fontFaces: fonts.join("\n") };
}

export async function creativeHtml(input, brand) {
  const template = await readFile(CREATIVE_STYLES[input.style].template, "utf8");
  const values = { font_faces: brand.fontFaces, logo: brand.logo, headline: escape(input.headline), subline: escape(input.subline), cta: escape(input.cta) };
  // One pass: a value containing "{{x}}" is never expanded again.
  return template.replace(/\{\{([a-z_]+)\}\}/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw new CoreError("internal_error", "Unknown creative template variable");
    return values[key];
  });
}

// renderer.render({html, width, height}) -> {png, overflow: [field names whose text does not fit]}
export async function renderCreative(input, { renderer, brand }) {
  const { width, height } = CREATIVE_STYLES[input.style];
  const { png, overflow } = await renderer.render({ html: await creativeHtml(input, brand), width, height });
  if (overflow?.length) invalidInput(["headline", "subline", "cta"].find(f => overflow.includes(f)) ?? "headline", "text does not fit the creative");
  if (!Buffer.isBuffer(png) || png.length > MAX_CREATIVE_BYTES || !png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    throw new CoreError("internal_error", "Renderer returned an invalid image");
  return { png, sha256: sha256(png) };
}

export class MemoryCreativeStorage {
  objects = new Map();
  async put(path, bytes) {
    if (!this.objects.has(path)) this.objects.set(path, Buffer.from(bytes));
  }
}
