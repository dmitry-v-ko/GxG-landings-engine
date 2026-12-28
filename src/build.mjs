import { readFile, mkdir, writeFile, cp, stat } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  parseCSV,
  selectRows,
  render,
  hash,
  escapeHTML,
  validateSettings,
} from "./engine.mjs";
import { assertTracking, resolvePosthogKey } from "./analytics.mjs";
import { loadProfile } from "./profiles.mjs";
import { trackerScript } from "./tracker.mjs";
import { validateClientAnalytics, analyticsAttributes } from "./client-analytics.mjs";
import { waitlistFiles, UTM_VALUE } from "./waitlist.mjs";
import { applyFavicon } from "./favicon.mjs";
export async function readProject(root, env = process.env) {
  const profile = await loadProfile(root, env);
  const [csv, template, settingsText] = await Promise.all(
    [profile.versions, profile.template, join(root, "data/settings.json")].map(
      (p) => readFile(p, "utf8"),
    ),
  );
  const settings = validateSettings(JSON.parse(settingsText));
  return {
    // Third-party analytics ids come from the client's profile, never from the shared settings.
    clientAnalytics: validateClientAnalytics(profile.profile.analytics),
    // The client's favicon tags (src/favicon.mjs) replace any icon link a template carries.
    faviconHtml: profile.favicon.html,
    profileRevision: hash(await readFile(join(profile.directory, "profile.json"), "utf8")),
    rows: parseCSV(csv),
    csv,
    template,
    settings,
    revision: hash(csv),
    templateRevision: hash(template),
    settingsRevision: hash(settingsText),
  };
}
export async function build({
  root,
  codes,
  outputRoot = join(root, "builds"),
  target = "local",
  env = process.env,
}) {
  if (!["local", "staging", "production"].includes(target))
    throw Error("Неизвестное окружение " + target);
  const { rows, template, settings, csv, clientAnalytics, faviconHtml } = await readProject(root, env);
  const profile = await loadProfile(root, env);
  const selected = selectRows(rows, codes);
  const tracked = validateSettings({
    ...settings,
    posthogKey: await resolvePosthogKey({ settings, target, env }),
  });
  tracked.clientAnalytics = clientAnalytics;
  const id =
    new Date().toISOString().replace(/[:.]/g, "-") +
    "-" +
    randomUUID().slice(0, 8);
  const rendered = selected.map((r) => {
    let html = render(template, r, tracked, { target, buildId: id });
    if (faviconHtml) html = applyFavicon(html, faviconHtml);
    if (!settings.baseUrl || settings.demoMode)
      html = html
        .replace(/<link\s+rel="canonical"\s+href=""\s*\/?>/g, "")
        .replace(/<meta\s+property="og:url"\s+content=""\s*\/?>/g, "");
    else
      html = html.replace(
        /(<meta property="og:image" content=")\//,
        `$1${settings.baseUrl.replace(/\/$/, "")}/`,
      );
    return html;
  });
  // Analytics repeats utm_source and utm_medium only from the settings list; utm_campaign also from the
  // versions' campaigns.
  const utmList = (values) => [...new Set(values)].filter((v) => UTM_VALUE.test(v ?? "")).join(" ");
  const vendorAttributes = analyticsAttributes(clientAnalytics);
  const utmAttributes = `${vendorAttributes ? vendorAttributes + " " : ""}data-utm-known="${escapeHTML(utmList(settings.analyticsUtmValues ?? []))}" data-utm-campaigns="${escapeHTML(utmList(rows.map((r) => r.utm_campaign)))}"`;
  for (let i = 0; i < rendered.length; i++)
    rendered[i] = rendered[i].replace(/<body\b/, `<body ${utmAttributes}`);
  const warnings = assertTracking(
    selected.map((row, i) => ({ row, html: rendered[i] })),
    { settings: tracked, target },
  );
  const styles = await readFile(profile.styles, "utf8");
  const assets = new Set(
    [
      ...rendered.join("\n").matchAll(/\/assets\/([a-zA-Z0-9_./-]+)/g),
      ...styles.matchAll(/\/assets\/([a-zA-Z0-9_./-]+)/g),
    ].map((m) => m[1]),
  );
  for (const asset of assets) {
    if (asset.split("/").some((s) => s === ".." || s === "."))
      throw Error("Unsafe asset");
    if (!(await stat(join(profile.assets, asset))).isFile())
      throw Error("Missing asset " + asset);
  }
  const directory = join(outputRoot, id);
  await mkdir(directory, { recursive: true });
  await Promise.all(
    ["public/assets", "public/v"].map((d) =>
      mkdir(join(directory, d), { recursive: true }),
    ),
  );
  for (const asset of assets) {
    await mkdir(join(directory, "public/assets", asset, ".."), {
      recursive: true,
    });
    await cp(
      join(profile.assets, asset),
      join(directory, "public/assets", asset),
    );
  }
  await Promise.all([
    cp(profile.styles, join(directory, "public/landing.css")),
    writeFile(join(directory, "public/landing.js"), trackerScript()),
  ]);
  for (let i = 0; i < selected.length; i++) {
    await mkdir(join(directory, "public/v", selected[i].code));
    await writeFile(
      join(directory, "public/v", selected[i].code, "index.html"),
      rendered[i],
      { flag: "wx" },
    );
  }
  const waitlist = await waitlistFiles({
    leadDelivery: profile.profile.leadDelivery,
    demoMode: settings.demoMode === true,
    versions: Object.fromEntries(selected.map((r) => [r.code, r.utm_campaign])),
  });
  for (const [path, bytes] of Object.entries(waitlist)) {
    await mkdir(join(directory, path, ".."), { recursive: true });
    await writeFile(join(directory, path), bytes);
  }
  const manifest = {
    id,
    createdAt: new Date().toISOString(),
    target,
    analytics: { status: tracked.posthogKey ? "tracked" : "no_key", warnings },
    templateHash: hash(template),
    tableHash: hash(csv),
    versions: selected.map((r) => ({
      code: r.code,
      name: r.name,
      path: `/v/${r.code}/`,
      campaign: r.utm_campaign,
    })),
    settings,
  };
  await writeFile(
    join(directory, "manifest.json"),
    JSON.stringify(manifest, null, 2),
  );
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      private: true,
      type: "module",
      engines: { node: "22.x" },
    }),
  );
  await writeFile(
    join(directory, "vercel.json"),
    JSON.stringify(
      {
        framework: null,
        buildCommand: "",
        installCommand: "",
        outputDirectory: "public",
        cleanUrls: true,
        trailingSlash: true,
        // Pages the Hub marketer publishes live in their own Vercel project; served here so one domain holds both.
        ...(settings.hubPagesOrigin
          ? {
              // trailingSlash is on here: a page path ends with "/", which :path* alone does not match.
              rewrites: [
                { source: "/h/:path*/", destination: `${settings.hubPagesOrigin.replace(/\/$/, "")}/h/:path*/` },
                // Short page addresses (src/core/publish.mjs PAGE_CODE): the address bar keeps /<code>/.
                { source: "/:code([a-z0-9]{6})/", destination: `${settings.hubPagesOrigin.replace(/\/$/, "")}/:code/` },
                // Hub pages send their sign-ups to the Hub's own handler; this site's /api/subscribe stays for its pages.
                { source: "/api/hub-subscribe/", destination: `${settings.hubPagesOrigin.replace(/\/$/, "")}/api/hub-subscribe/` },
                ...["_astro", "_assets", "_tracking"].map((prefix) => ({
                  source: `/${prefix}/:path*`,
                  destination: `${settings.hubPagesOrigin.replace(/\/$/, "")}/${prefix}/:path*`,
                })),
              ],
            }
          : {}),
        redirects: [
          {
            source: "/",
            destination: `/v/${selected[0].code}/`,
            permanent: false,
          },
        ],
        headers: [
          {
            source: "/(.*)",
            headers: [
              { key: "X-Content-Type-Options", value: "nosniff" },
              {
                key: "Referrer-Policy",
                value: "strict-origin-when-cross-origin",
              },
            ],
          },
        ],
      },
      null,
      2,
    ),
  );
  await writeFile(
    join(directory, "public/index.html"),
    `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="robots" content="noindex"><title>re:verse</title><a href="/v/${selected[0].code}/">Открыть re:verse</a></html>`,
  );
  await writeFile(
    join(directory, "public/404.html"),
    '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Страница не найдена — re:verse</title><link rel="stylesheet" href="/landing.css"><main class="wrap section"><h1>Этой версии нет</h1><p>Она могла быть снята с публикации.</p><a class="button" href="/">На главную</a></main></html>',
  );
  const base = (settings.demoMode ? "" : settings.baseUrl || "").replace(/\/$/, "");
  await writeFile(
    join(directory, "public/robots.txt"),
    base
      ? `User-agent: *\nAllow: /\nSitemap: ${base}/sitemap.xml\n`
      : "User-agent: *\nDisallow: /\n",
  );
  await writeFile(
    join(directory, "public/sitemap.xml"),
    '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      (base
        ? selected
            .map(
              (r) =>
                `<url><loc>${escapeHTML(base + "/v/" + r.code + "/")}</loc></url>`,
            )
            .join("")
        : "") +
      "</urlset>",
  );
  return { id, directory, manifest };
}
