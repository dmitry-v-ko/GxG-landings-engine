import { createHash } from "node:crypto";
export const FIELDS = [
  "enabled",
  "code",
  "name",
  "eyebrow",
  "title",
  "offer",
  "promise",
  "cta",
  "utm_campaign",
  "hero_image",
  "hero_video",
  "section_image",
  "blocks",
  "section_title",
  "section_body",
  "example",
  "benefit_1",
  "benefit_2",
  "benefit_3",
  "closing_title",
  "seo_title",
  "seo_description",
];
export const BLOCKS = [
  "hero",
  "time",
  "how",
  "intent",
  "benefits",
  "control",
  "faq",
  "closing",
];
export const EU_HOST = "https://eu.i.posthog.com";
const POSTHOG_HOSTS = [EU_HOST, "https://us.i.posthog.com"];
export const hash = (text) => createHash("sha256").update(text).digest("hex");
export function parseCSV(input) {
  const text = String(input)
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n");
  const lines = [];
  let row = [],
    cell = "",
    quoted = false,
    closed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else cell += c;
      continue;
    }
    if (c === '"') {
      if (cell || closed) throw Error("CSV: unexpected quote");
      quoted = true;
    } else if (c === "," || c === "\n") {
      row.push(cell);
      cell = "";
      closed = false;
      if (c === "\n") {
        lines.push(row);
        row = [];
      }
    } else {
      if (closed) throw Error("CSV: characters after closing quote");
      cell += c;
    }
  }
  if (quoted) throw Error("CSV: unclosed quote");
  if (cell || row.length || closed) {
    row.push(cell);
    lines.push(row);
  }
  const headers = lines.shift();
  if (!headers?.length || new Set(headers).size !== headers.length)
    throw Error("CSV: empty or duplicate headers");
  if (headers.some((h) => !FIELDS.includes(h)))
    throw Error(
      "CSV: unknown columns: " +
        headers.filter((h) => !FIELDS.includes(h)).join(", "),
    );
  return lines
    .filter((r) => r.some(Boolean))
    .map((r, i) => {
      if (r.length !== headers.length)
        throw Error(
          `CSV: row ${i + 2} has ${r.length} cells, expected ${headers.length}`,
        );
      return Object.fromEntries(headers.map((h, j) => [h, r[j]]));
    });
}
export function toCSV(rows) {
  const quote = (s) => '"' + String(s ?? "").replaceAll('"', '""') + '"';
  return (
    FIELDS.join(",") +
    "\r\n" +
    rows.map((r) => FIELDS.map((k) => quote(r[k])).join(",")).join("\r\n") +
    "\r\n"
  );
}
export function safeAsset(value) {
  return (
    (/^\/assets\/[a-zA-Z0-9_./-]+$/.test(value) &&
      !value.split("/").some((p) => p === "." || p === "..")) ||
    (/^https:\/\//.test(value) &&
      (() => {
        try {
          const u = new URL(value);
          return !u.username && !u.password;
        } catch {
          return false;
        }
      })())
  );
}
export function validateRows(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 500)
    throw Error("Таблица должна содержать от 1 до 500 версий");
  const codes = new Set();
  for (const [i, r] of rows.entries()) {
    const fail = (msg) => {
      throw Error(`Строка ${i + 2} (${r?.code || "?"}): ${msg}`);
    };
    if (!r || typeof r !== "object") fail("ожидается строка таблицы");
    for (const k of FIELDS)
      if (typeof r[k] !== "string" || r[k].length > 8000)
        fail(`поле ${k}: требуется текст до 8000 символов`);
    for (const k of Object.keys(r))
      if (!FIELDS.includes(k)) fail(`неизвестное поле ${k}`);
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(r.code) || codes.has(r.code))
      fail("code должен быть уникальным: a-z, 0-9, дефис, до 48 символов");
    codes.add(r.code);
    if (!["true", "false"].includes(r.enabled)) fail("enabled: true или false");
    for (const k of [
      "name",
      "title",
      "offer",
      "cta",
      "utm_campaign",
      "seo_title",
      "seo_description",
      "closing_title",
    ])
      if (!r[k].trim()) fail(`${k} не заполнено`);
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(r.utm_campaign))
      fail("utm_campaign: буквы, цифры, дефис, подчёркивание");
    for (const k of ["hero_image", "section_image"])
      if (!safeAsset(r[k])) fail(`${k}: нужен /assets/файл или https URL`);
    if (r.hero_video && !safeAsset(r.hero_video))
      fail("hero_video: небезопасный URL");
    const blocks = r.blocks.split("|");
    if (
      blocks[0] !== "hero" ||
      blocks.at(-1) !== "closing" ||
      blocks.some((b) => !BLOCKS.includes(b)) ||
      new Set(blocks).size !== blocks.length
    )
      fail(
        "blocks: hero первым, closing последним, без повторов и неизвестных блоков",
      );
  }
  return rows;
}
export function selectRows(rows, codes) {
  validateRows(rows);
  if (codes !== undefined && (!Array.isArray(codes) || !codes.length))
    throw Error("Выберите хотя бы одну версию");
  if (codes)
    for (const code of codes)
      if (!rows.some((r) => r.code === code && r.enabled === "true"))
        throw Error(`Версия ${code} отсутствует или выключена`);
  const selected = rows.filter(
    (r) => r.enabled === "true" && (!codes || codes.includes(r.code)),
  );
  if (!selected.length) throw Error("Нет включённых версий");
  return selected;
}
export const escapeHTML = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export function render(
  template,
  row,
  settings = {},
  { target = "local", buildId = "local" } = {},
) {
  const blocks = new Map();
  let marker = false;
  let html = template.replace(
    /<!-- block:([a-z]+) -->([\s\S]*?)<!-- \/block:\1 -->/g,
    (_, name, body) => {
      if (blocks.has(name)) throw Error("Повтор блока " + name);
      blocks.set(name, body);
      if (!marker) {
        marker = true;
        return "\u0000BLOCKS\u0000";
      }
      return "";
    },
  );
  if (blocks.size) {
    const selected = row.blocks.split("|");
    for (const b of selected)
      if (!blocks.has(b)) throw Error("Нет блока в шаблоне: " + b);
    html = html.replace(
      "\u0000BLOCKS\u0000",
      selected.map((b) => blocks.get(b)).join("\n"),
    );
  }
  const base = (settings.demoMode ? "" : settings.baseUrl || "").replace(/\/$/, "");
  const vars = {
    ...row,
    canonical: base ? `${base}/v/${row.code}/` : "",
    robots: base ? "index,follow" : "noindex,nofollow",
    preview: settings.preview ? "true" : "false",
    demo: settings.demoMode ? "true" : "false",
    environment: target,
    build_id: buildId,
    design_variant: settings.designVariant || "base",
    analytics_id: settings.analyticsId || "",
    posthog_key: settings.posthogKey || "",
    posthog_host: settings.posthogHost || EU_HOST,
    year: new Date().getFullYear(),
  };
  return html.replace(/{{\s*([a-zA-Z0-9_]+)\s*}}/g, (_, key) => {
    if (!(key in vars)) throw Error("Неизвестная переменная: " + key);
    return escapeHTML(vars[key]);
  });
}
export function validateSettings(s) {
  if (s.demoMode !== undefined && typeof s.demoMode !== "boolean") throw Error("demoMode должен быть boolean");
  if (s.baseUrl) {
    const u = new URL(s.baseUrl);
    if (
      u.protocol !== "https:" ||
      u.pathname !== "/" ||
      u.search ||
      u.hash ||
      u.username ||
      u.password
    )
      throw Error("baseUrl: HTTPS origin без пути");
  }
  if (s.analyticsId && !/^G-[A-Z0-9]+$/.test(s.analyticsId))
    throw Error("analyticsId: ожидается GA4 G-…");
  if (s.posthogKey && !/^phc_[A-Za-z0-9]+$/.test(s.posthogKey))
    throw Error("posthogKey: ожидается PostHog Project API Key phc_…");
  // Any other host, including eu.posthog.com, accepts nothing or loses events silently.
  if (s.posthogHost && !POSTHOG_HOSTS.includes(s.posthogHost))
    throw Error("posthogHost: допустимы только " + POSTHOG_HOSTS.join(" и "));
  if (s.designVariant && !/^[a-z0-9-]{1,20}$/.test(s.designVariant))
    throw Error("designVariant: a-z, 0-9, дефис, до 20 символов");
  for (const [k, prefix] of [
    ["projectId", "prj_"],
    ["orgId", "team_"],
  ])
    if (s[k] && !new RegExp("^" + prefix + "[A-Za-z0-9]+$").test(s[k]))
      throw Error("Неверный " + k);
  return s;
}
