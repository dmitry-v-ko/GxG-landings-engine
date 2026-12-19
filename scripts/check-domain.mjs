#!/usr/bin/env node
// Checks a landing published on a client domain: HTTPS, the expected version, UTM labels reaching analytics,
// and that the domain's site and mail records are unchanged. With --gone it checks a rollback instead.
// Usage: node scripts/check-domain.mjs --url https://lp.example.com/ --version budget [--baseline file.json]
//        node scripts/check-domain.mjs --url https://lp.example.com/ --gone
//        node scripts/check-domain.mjs --snapshot example.com > baseline.json
import { resolveCname, resolve4, resolveMx, resolveNs } from "node:dns/promises";
import { readFile } from "node:fs/promises";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]?.startsWith("--") || all[i + 1] === undefined ? true : all[i + 1]]] : acc), []));
const quiet = (p) => p.then((r) => r.map((x) => (typeof x === "string" ? x : x.exchange ? `${x.priority} ${x.exchange}` : JSON.stringify(x))).sort(), () => []);

export async function snapshot(domain) {
  return {
    ns: await quiet(resolveNs(domain)),
    apex: await quiet(resolve4(domain)),
    // www is a CNAME to Vercel; its A records rotate, so only the CNAME is compared.
    www: await quiet(resolveCname("www." + domain)),
    mx: await quiet(resolveMx(domain)),
  };
}

const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok: Boolean(ok), detail });

async function present(url, version) {
  const page = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(20000) });
  const html = await page.text();
  check("HTTPS answers 200", page.ok && new URL(page.url).protocol === "https:", `${page.status} ${page.url}`);
  const plain = await fetch(url.replace(/^https:/, "http:"), { redirect: "manual", signal: AbortSignal.timeout(20000) }).catch((e) => ({ status: 0, headers: new Headers(), error: e }));
  check("HTTP redirects to HTTPS", [301, 302, 307, 308].includes(plain.status) && (plain.headers.get("location") ?? "").startsWith("https://"), `${plain.status} ${plain.headers.get("location") ?? ""}`);
  const found = html.match(/data-version="([^"]+)"/)?.[1];
  check("expected version", found === version, `found ${found ?? "none"}, expected ${version}`);
  const marker = "domaincheck" + Math.random().toString(36).replace(/[^a-z]/g, "").slice(0, 8);
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  try {
    const tab = await browser.newPage();
    const sent = [];
    await tab.route(/posthog/, async (route) => { sent.push(route.request().postData() ?? ""); await route.abort(); });
    const probe = new URL(page.url);
    for (const [k, v] of Object.entries({ utm_source: "qa", utm_medium: "domain-check", utm_campaign: "domain_check", utm_content: marker })) probe.searchParams.set(k, v);
    await tab.goto(probe.toString());
    await tab.locator(".analytics-consent button").first().click({ timeout: 10000 });
    await tab.waitForTimeout(4000);
    check("UTM labels reach analytics (request intercepted, not sent)", sent.some((body) => body.includes(marker)), `${sent.length} analytics request(s)`);
  } finally {
    await browser.close();
  }
}

async function gone(url) {
  const host = new URL(url).hostname;
  const dns = await quiet(resolveCname(host));
  const answer = await fetch(url, { signal: AbortSignal.timeout(15000) }).then((r) => r.status, () => 0);
  check("address no longer serves the landing", answer === 0 || answer === 404, `dns ${dns.join(",") || "none"}, http ${answer}`);
}

if (args.snapshot) {
  console.log(JSON.stringify(await snapshot(args.snapshot), null, 2));
} else {
  if (!args.url || (!args.gone && !args.version)) throw Error("usage: --url <https url> (--version <code> | --gone) [--baseline file]");
  if (args.gone) await gone(args.url);
  else await present(args.url, args.version);
  if (args.baseline) {
    const domain = new URL(args.url).hostname.split(".").slice(-2).join(".");
    const before = JSON.parse(await readFile(args.baseline, "utf8"));
    const now = await snapshot(domain);
    for (const key of ["ns", "apex", "www", "mx"])
      check(`${domain} ${key} records unchanged`, JSON.stringify(before[key]) === JSON.stringify(now[key]), now[key].join(", "));
  }
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}  ${r.detail}`);
  process.exitCode = results.every((r) => r.ok) ? 0 : 1;
}
