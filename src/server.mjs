import http from "node:http";
import {
  readFile,
  writeFile,
  mkdir,
  appendFile,
  rename,
  stat,
} from "node:fs/promises";
import { join, resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID } from "node:crypto";
import {
  parseCSV,
  toCSV,
  validateRows,
  validateSettings,
  render,
  hash,
  FIELDS,
  BLOCKS,
} from "./engine.mjs";
import { loadProfile } from "./profiles.mjs";
import { applyFavicon } from "./favicon.mjs";
import { validateClientAnalytics } from "./client-analytics.mjs";
import { build, readProject } from "./build.mjs";
import { assertTracking } from "./analytics.mjs";
import { deploy, vercelIds } from "./deploy.mjs";
import { validateLead } from "./leads.mjs";
import { deliverToLoops, loopsReceipt } from "./loops.mjs";
const defaultRoot = fileURLToPath(new URL("../", import.meta.url));
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
  ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8",
};
async function readBody(req) {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (Buffer.byteLength(text) > 2_000_000)
      throw Object.assign(Error("Слишком большой запрос"), { status: 413 });
  }
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(Error("Некорректный JSON"), { status: 400 });
  }
}
async function fileResponse(res, base, path, prefix = "") {
  const full = resolve(base, "." + path);
  if (!full.startsWith(resolve(base) + sep)) return false;
  try {
    const s = await stat(full);
    const file = s.isDirectory() ? join(full, "index.html") : full;
    let data = await readFile(file);
    if (prefix && [".html", ".css"].includes(extname(file)))
      data = Buffer.from(
        data
          .toString("utf8")
          .replace(
            /(["'(])\/(assets\/|landing\.(?:css|js))/g,
            (_, quote, path) => quote + prefix + "/" + path,
          ),
      );
    res.setHeader(
      "Content-Type",
      mime[extname(file)] || "application/octet-stream",
    );
    res.end(data);
    return true;
  } catch {
    return false;
  }
}
export async function startServer({
  root = defaultRoot,
  port = 4317,
  quiet = false,
  env = process.env,
} = {}) {
  // One client per stand, fixed at start: later changes to the environment cannot switch it.
  env = Object.freeze({ ...env });
  await loadProfile(root, env);
  const token = randomBytes(32).toString("hex"),
    jobs = new Map();
  let busy = false;
  let latest = null;
  await mkdir(join(root, "state"), { recursive: true });
  const send = (res, status, data) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
    });
    res.end(JSON.stringify(data));
  };
  async function save(path, text, revision) {
    const original = await readFile(path, "utf8");
    if (hash(original) !== revision)
      throw Object.assign(
        Error("Файл изменён снаружи. Перезагрузите таблицу перед сохранением."),
        { status: 409 },
      );
    const temporary = path + "." + randomUUID() + ".tmp";
    await writeFile(temporary, text, { flag: "wx" });
    if ((await readFile(path, "utf8")) !== original)
      throw Object.assign(Error("Конфликт записи"), { status: 409 });
    await rename(temporary, path);
    return hash(text);
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    const host = req.headers.host || "";
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) {
      return send(res, 403, { error: "Invalid host" });
    }
    const origin = "http://" + host;
    let url;
    try {
      url = new URL(req.url, origin);
    } catch {
      return send(res, 400, { error: "Invalid URL" });
    }
    const publicAsset =
      req.method === "GET" &&
      (/^\/assets\//.test(url.pathname) ||
        /^\/builds\/[A-Za-z0-9-]+\/assets\//.test(url.pathname));
    if (req.headers.origin && req.headers.origin !== origin && !publicAsset)
      return send(res, 403, { error: "Cross-origin request rejected" });
    if (publicAsset) res.setHeader("Access-Control-Allow-Origin", "*");
    try {
      if (req.method === "GET" && url.pathname === "/api/session")
        return send(res, 200, { token });
      if (url.pathname === "/api/subscribe" && req.method === "POST") {
        if (!req.headers["content-type"]?.startsWith("application/json"))
          return send(res, 415, { error: "json_required" });
        const project = await readProject(root, env);
        if(project.settings.demoMode) return send(res,503,{error:"demo_mode"});
        const versions = Object.fromEntries(
          project.rows
            .filter((r) => r.enabled === "true")
            .map((r) => [r.code, r.utm_campaign]),
        );
        const lead = validateLead(await readBody(req), versions);
        // With LOCAL_LEAD_CLIENT set, leads go to that client's Loops; the page and versions come from the same profile.
        if (env.LOCAL_LEAD_CLIENT) {
          const delivery = (await loadProfile(root, env)).profile.leadDelivery;
          if (delivery?.kind !== "loops") return send(res, 503, { error: "receiver_not_configured" });
          try {
            const result = await deliverToLoops(lead, delivery, { env, host: req.headers.host });
            return send(res, 200, loopsReceipt(result));
          } catch (e) {
            return send(res, e.code === "loops_not_configured" ? 503 : 502, {
              error: e.code === "loops_not_configured" ? "receiver_not_configured" : "delivery_failed",
            });
          }
        }
        await appendFile(
          join(root, "state/leads.jsonl"),
          JSON.stringify({ ...lead, local: true }) + "\n",
          { mode: 0o600 },
        );
        return send(res, 200, { ok: true, local: true });
      }
      if (url.pathname.startsWith("/api/")) {
        if (req.headers["x-studio-token"] !== token)
          return send(res, 403, {
            error: "Откройте редактор заново: токен сессии недействителен",
          });
        if (url.pathname === "/api/project" && req.method === "GET") {
          const p = await readProject(root, env);
          return send(res, 200, {
            ...p,
            fields: FIELDS,
            blocks: BLOCKS,
            deployReady: Boolean(process.env.VERCEL_TOKEN && process.env.VERCEL_PROJECT_ID && process.env.VERCEL_ORG_ID),
            latest,
          });
        }
        if (url.pathname === "/api/jobs" && req.method === "GET")
          return send(res, 200, { jobs: [...jobs.values()] });
        if (req.method !== "POST")
          return send(res, 405, { error: "Method not allowed" });
        const body = await readBody(req);
        if (url.pathname === "/api/preview") {
          validateRows([body.row]);
          const p = await readProject(root, env);
          const html = render(body.template ?? p.template, body.row, {
            ...p.settings,
            preview: true,
          });
          return send(res, 200, {
            html: p.faviconHtml && /<\/head\s*>/i.test(html) ? applyFavicon(html, p.faviconHtml) : html,
          });
        }
        if (url.pathname === "/api/import") {
          const rows = parseCSV(body.csv);
          validateRows(rows);
          return send(res, 200, { rows });
        }
        if (url.pathname === "/api/export") {
          validateRows(body.rows);
          return send(res, 200, { csv: "\uFEFF" + toCSV(body.rows) });
        }
        if (busy)
          return send(res, 409, {
            error: "Дождитесь завершения текущей операции",
          });
        if (url.pathname === "/api/save") {
          busy = true;
          try {
            validateRows(body.rows);
            const revision = await save(
              (await loadProfile(root, env)).versions,
              toCSV(body.rows),
              body.revision,
            );
            return send(res, 200, { revision });
          } finally {
            busy = false;
          }
        }
        if (url.pathname === "/api/settings") {
          busy = true;
          try {
            const allowed = ["baseUrl", "hubPagesOrigin", "posthogKey", "posthogHost", "designVariant", "demoMode", "analyticsUtmValues"];
            if (Object.keys(body.settings).some((k) => !allowed.includes(k)))
              throw Error("Неизвестная настройка");
            validateSettings(body.settings);
            const revision = await save(
              join(root, "data/settings.json"),
              JSON.stringify(body.settings, null, 2) + "\n",
              body.revision,
            );
            return send(res, 200, { revision });
          } finally {
            busy = false;
          }
        }
        if (url.pathname === "/api/client-analytics") {
          busy = true;
          try {
            const { profile, directory } = await loadProfile(root, env);
            const analytics = validateClientAnalytics(body.analytics);
            const next = { ...profile, analytics };
            if (!Object.keys(analytics).length) delete next.analytics;
            const revision = await save(
              join(directory, "profile.json"),
              JSON.stringify(next, null, 2) + "\n",
              body.revision,
            );
            return send(res, 200, { revision, analytics });
          } finally {
            busy = false;
          }
        }
        if (url.pathname === "/api/template") {
          busy = true;
          try {
            if (
              typeof body.template !== "string" ||
              body.template.length > 500000
            )
              throw Error("Шаблон слишком большой");
            const p = await readProject(root, env);
            assertTracking(
              p.rows.map((row) => ({
                row,
                html: render(body.template, row, p.settings),
              })),
              { settings: p.settings, target: "local" },
            );
            const revision = await save(
              (await loadProfile(root, env)).template,
              body.template,
              body.revision,
            );
            return send(res, 200, { revision });
          } finally {
            busy = false;
          }
        }
        if (["/api/build", "/api/deploy"].includes(url.pathname)) {
          if (url.pathname === "/api/deploy" && !process.env.VERCEL_TOKEN)
            throw Error(
              "Задайте VERCEL_TOKEN в окружении запуска и перезапустите редактор",
            );
          if (url.pathname === "/api/deploy") vercelIds();
          busy = true;
          try {
            const p = await readProject(root, env);
            if (p.revision !== body.revision)
              throw Object.assign(
                Error("Таблица изменилась. Сначала сохраните изменения."),
                { status: 409 },
              );
            if (!Array.isArray(body.codes) || !body.codes.length)
              throw Error("Выберите версии");
          } catch (e) {
            busy = false;
            throw e;
          }
          const job = {
            id: randomUUID(),
            status: "running",
            message: "Сборка выбранных версий",
            codes: body.codes,
          };
          jobs.set(job.id, job);
          send(res, 202, job);
          (async () => {
            try {
              const result = await build({
                root,
                env,
                codes: body.codes,
                target:
                  url.pathname !== "/api/deploy"
                    ? "local"
                    : body.production === true
                      ? "production"
                      : "staging",
              });
              latest = { id: result.id, manifest: result.manifest };
              job.buildId = result.id;
              job.paths = result.manifest.versions.map(
                (v) => "/builds/" + result.id + v.path,
              );
              if (url.pathname === "/api/deploy") {
                const deployed = await deploy(result, {
                  production: body.production === true,
                  onProgress: (message) => {
                    job.message = message;
                  },
                });
                job.url = deployed.url;
                job.deploymentId = deployed.id;
              }
              job.status = "success";
              job.message = job.url
                ? "Опубликовано на Vercel"
                : "Сборка готова";
              for (const warning of result.manifest.analytics.warnings)
                job.message += ". Внимание: " + warning;
              await appendFile(
                join(root, "state/history.jsonl"),
                JSON.stringify(job) + "\n",
              );
            } catch (e) {
              job.status = "error";
              job.message = e.message;
            } finally {
              busy = false;
            }
          })();
          return;
        }
        return send(res, 404, { error: "Not found" });
      }
      if (req.method !== "GET" && req.method !== "HEAD")
        return send(res, 405, { error: "Method not allowed" });
      if (url.pathname === "/") {
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; frame-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'",
        );
        return await fileResponse(res, join(root, "studio"), "/index.html");
      }
      if (url.pathname.startsWith("/studio/")) {
        if (
          await fileResponse(res, join(root, "studio"), url.pathname.slice(7))
        )
          return;
      }
      if (url.pathname.startsWith("/reference/")) {
        if (
          await fileResponse(
            res,
            join(root, "reference/public"),
            url.pathname.slice(10),
          )
        )
          return;
      }
      if (
        url.pathname.startsWith("/assets/") ||
        ["/landing.css", "/landing.js"].includes(url.pathname)
      ) {
        const profile = await loadProfile(root, env);
        const base = url.pathname.startsWith("/assets/") ? profile.assets
          : url.pathname === "/landing.css" ? join(profile.styles, "..") : join(root, "public");
        const path = url.pathname.startsWith("/assets/") ? url.pathname.slice(7) : url.pathname;
        if (await fileResponse(res, base, path)) return;
      }
      const match = url.pathname.match(/^\/builds\/([A-Za-z0-9-]+)(\/.*)$/);
      if (match) {
        if (
          await fileResponse(
            res,
            join(root, "builds", match[1], "public"),
            match[2],
            "/builds/" + match[1],
          )
        )
          return;
      }
      // Historical pages and CSS resolve assets within their immutable build.
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Страница не найдена");
    } catch (e) {
      send(res, e.status || 400, { error: e.message });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  if (!quiet)
    console.log(`Re:verse Studio: http://127.0.0.1:${server.address().port}`);
  return server;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await startServer({ port: Number(process.env.PORT || 4317) });
