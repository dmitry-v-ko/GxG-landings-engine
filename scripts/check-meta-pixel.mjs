// Checks the Meta Pixel consent rules on published landing pages with synthetic visits:
//   node scripts/check-meta-pixel.mjs <pixel id> <page url>...
// Only the page itself and the CookieYes banner files are loaded from the network. Meta, PostHog, Google and the
// CookieYes consent log are simulated inside the browser, so no event, consent record or pageview of these visits
// reaches them. The real fbevents.js and the pixel's signals config are fetched once and served from memory, so
// Meta's own script behaviour is measured. Runs each page on a desktop and a phone viewport; exits 1 on a failure.
import { chromium } from 'playwright';
import { checkMetaPixel } from '../test/e2e/meta-pixel.mjs';

const [pixelId, ...urls] = process.argv.slice(2);
if (!/^[1-9][0-9]{14,15}$/.test(pixelId ?? '') || !urls.length) {
  console.error('usage: check-meta-pixel.mjs <pixel id> <page url>...');
  process.exit(2);
}
const vendor = async url => {
  const response = await fetch(url);
  if (!response.ok) throw Error(`${url}: ${response.status}`);
  return response.text();
};
const fbevents = await vendor('https://connect.facebook.net/en_US/fbevents.js');
// The config must match the script's version: fetched once at the version the page asks for, without page details.
const configs = new Map();
const signalsConfig = address => {
  const url = new URL(address), key = `${url.pathname}?v=${url.searchParams.get('v')}&r=stable`;
  if (!configs.has(key)) configs.set(key, vendor(`https://connect.facebook.net${key}`));
  return configs.get(key);
};
const simulated = {
  'log.cookieyes.com': { status: 200, contentType: 'application/json', body: '{}' },
  'directory.cookieyes.com': { status: 200, contentType: 'application/json', body: JSON.stringify({ ip: '192.0.2.1', country: 'DE', region_code: 'BE', in_eu: true, continent: 'EU' }) },
  'eu.i.posthog.com': { status: 200, contentType: 'application/json', body: '{}' },
  'us.i.posthog.com': { status: 200, contentType: 'application/json', body: '{}' },
};
const passthrough = new Set([...urls.map(u => new URL(u).hostname), 'cdn-cookieyes.com']);
async function route(request) {
  const { hostname } = new URL(request.url());
  if (simulated[hostname]) return simulated[hostname];
  if (!passthrough.has(hostname) || !['GET', 'HEAD'].includes(request.method())) return null;
  const response = await fetch(request.url(), { headers: { 'user-agent': request.headers()['user-agent'] ?? 'landing-check' } });
  return { status: response.status, headers: { 'content-type': response.headers.get('content-type') ?? 'application/octet-stream' }, body: Buffer.from(await response.arrayBuffer()) };
}

const expected = { beforeConsent: 0, afterRefusal: 0, promptAfterRefusal: false, statisticsOnly: 0, firstView: 1, afterSecondYes: 1, secondView: 2, afterWithdrawal: 0, afterWithdrawalReload: 2, otherEvents: [], noscript: 0 };
const browser = await chromium.launch();
// Meta's script drops events from automated browsers; present an ordinary one so its real behaviour is measured.
const wrapped = { newContext: async options => {
  const context = await browser.newContext(options);
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }));
  return context;
} };
const devices = {
  desktop: { viewport: { width: 1280, height: 800 }, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36' },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' },
};
let failed = false;
for (const url of urls) for (const [device, contextOptions] of Object.entries(devices)) {
  const result = await checkMetaPixel(wrapped, url, { route, fbevents, signalsConfig, pixelId, settle: 3000, consent: 'cookieyes', contextOptions });
  const wrong = Object.entries(expected).filter(([key, value]) => JSON.stringify(result[key]) !== JSON.stringify(value)).map(([key]) => key);
  if (!result.promptShown) wrong.unshift('promptShown');
  if (result.ownPromptShown) wrong.unshift('ownPromptShown');
  failed ||= wrong.length > 0;
  console.log(JSON.stringify({ url, device, ok: wrong.length === 0, wrong, ...result }));
}
await browser.close();
process.exitCode = failed ? 1 : 0;
