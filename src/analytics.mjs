import { EU_HOST } from "./engine.mjs";
import { vercelIds } from "./deploy.mjs";

// The public capture key lives in the Vercel project, so every deploy (local, studio or CI)
// picks it up with the token it already has. A local variable or the studio field wins.
export async function resolvePosthogKey({
  settings,
  target = "local",
  env = process.env,
  request = fetch,
}) {
  const explicit = env.POSTHOG_PROJECT_KEY || settings.posthogKey;
  if (explicit) return explicit;
  if (target === "local" || !env.VERCEL_TOKEN) return "";
  const { projectId, orgId } = vercelIds(env);
  const vercelTarget = target === "production" ? "production" : "preview";
  const get = async (path) => {
    const response = await request(
      `https://api.vercel.com${path}?teamId=${encodeURIComponent(orgId)}`,
      {
        headers: { Authorization: "Bearer " + env.VERCEL_TOKEN },
        signal: AbortSignal.timeout(20000),
      },
    );
    if (!response.ok)
      throw Error(
        `Не удалось прочитать POSTHOG_PROJECT_KEY из Vercel: HTTP ${response.status}`,
      );
    return response.json();
  };
  const project = encodeURIComponent(projectId);
  const { envs = [] } = await get(`/v10/projects/${project}/env`);
  const found = envs.find(
    (e) =>
      e.key === "POSTHOG_PROJECT_KEY" &&
      !e.gitBranch &&
      [e.target].flat().includes(vercelTarget),
  );
  if (!found) return "";
  const { value } = await get(
    `/v1/projects/${project}/env/${encodeURIComponent(found.id)}`,
  );
  return value || "";
}

const attribute = (tag, name) =>
  tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];

// Regex checks are enough here: the template is trusted code, the gate catches omissions.
export function inspectTracking({ html, row, settings, target }) {
  const errors = [],
    warnings = [];
  const page = html.replace(/<!--[\s\S]*?-->/g, "");
  const tags = page.match(/<[a-z][^>]*>/gi) || [];
  const has = (test) => tags.some(test);
  if (!has((t) => /^<script\s/i.test(t) && attribute(t, "src") === "/landing.js"))
    errors.push('нет <script src="/landing.js">');
  const body = tags.find((t) => /^<body[\s>]/i.test(t)) || "";
  const expected = {
    "data-version": row.code,
    "data-campaign": row.utm_campaign,
    "data-preview": "false",
    "data-demo": settings.demoMode ? "true" : "false",
    "data-environment": target,
    "data-design": settings.designVariant || "base",
    "data-posthog-key": settings.posthogKey || "",
    "data-posthog-host": settings.posthogHost || EU_HOST,
  };
  for (const [name, value] of Object.entries(expected))
    if (attribute(body, name) !== value)
      errors.push(`у <body> нет правильного ${name}`);
  if (!attribute(body, "data-build")) errors.push("у <body> нет data-build");
  if (!has((t) => /(^|\s)analytics-consent(\s|$)/.test(attribute(t, "class") || "")))
    errors.push("нет блока согласия .analytics-consent");
  for (const choice of ["yes", "no"])
    if (!has((t) => attribute(t, "data-analytics-choice") === choice))
      errors.push(`нет кнопки data-analytics-choice="${choice}"`);
  if (!has((t) => /\sdata-analytics-settings[\s>=]/.test(t)))
    errors.push("нет кнопки отзыва согласия data-analytics-settings");
  if (!has((t) => /\sdata-consent-ga[\s>=]/.test(t)))
    errors.push("нет текста о Google Analytics data-consent-ga");
  if (!has((t) => attribute(t, "data-cta")))
    errors.push("нет кнопки с data-cta");
  if (
    !has(
      (t) =>
        /^<form\s/i.test(t) &&
        /(^|\s)signup(\s|$)/.test(attribute(t, "class") || "") &&
        attribute(t, "data-source"),
    )
  )
    errors.push("нет формы .signup с data-source");
  if (!settings.posthogKey)
    (target === "production" ? errors : warnings).push(
      "не задан ключ PostHog (POSTHOG_PROJECT_KEY), события не отправляются",
    );
  return { errors, warnings };
}

export function assertTracking(pages, { settings, target, tracking }) {
  // Legacy CLI checks remain synchronous and need no catalogue dependencies.
  if (tracking) return import("./adapters/posthog/assert-tracking.mjs").then(({ assertCatalogueTracking }) => assertCatalogueTracking(pages, tracking));
  const errors = [],
    warnings = new Set();
  for (const { html, row } of pages) {
    const result = inspectTracking({ html, row, settings, target });
    if (result.errors.length)
      errors.push(`${row.code}: ${result.errors.join("; ")}`);
    result.warnings.forEach((w) => warnings.add(w));
  }
  if (errors.length)
    throw Error("Аналитика не подключена. " + errors.join("\n"));
  return [...warnings];
}
