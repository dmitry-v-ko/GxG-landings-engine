// Browser check of the Meta Pixel consent rules on one landing URL. Meta is simulated: requests to Meta hosts never
// leave the browser. fbevents.js is either a small stand-in that beacons each tracked event (offline tests) or the
// real script fetched once by the test (live check), so its own automatic behaviour is measured too.
const META = /^https:\/\/(?:[a-z0-9-]+\.)*(?:facebook\.net|facebook\.com|fbcdn\.net|meta\.com)\//;

export const simulatedFbevents = `(function () {
  var f = window.fbq, granted = true, ids = [];
  function handle(a) {
    if (a[0] === "consent") granted = a[1] === "grant";
    else if (a[0] === "init") ids.push(a[1]);
    else if (a[0] === "track" && granted) ids.forEach(function (id) { new Image().src = "https://www.facebook.com/tr/?id=" + id + "&ev=" + a[1]; });
  }
  f.callMethod = function () { handle(arguments); };
  f.queue.forEach(handle);
  f.queue = [];
})();`;

// A stand-in for the CookieYes banner with the vendor's classes, events and getCkyConsent(), for offline tests.
export const simulatedCookieYes = `(function () {
  var saved = null;
  try { saved = JSON.parse(localStorage.getItem("sim-cky") || "null"); } catch (e) {}
  var state = saved || { analytics: false, advertisement: false };
  window.getCkyConsent = function () {
    return { activeLaw: "gdpr", isUserActionCompleted: !!saved, languageCode: "en",
      categories: { necessary: true, functional: false, analytics: state.analytics, performance: false, advertisement: state.advertisement } };
  };
  var bar = document.createElement("div");
  bar.className = "cky-consent-container";
  bar.style.cssText = "position:fixed;bottom:0;left:0;right:0;z-index:99;background:#fff;color:#000";
  function button(cls, label, fn) { var b = document.createElement("button"); b.className = cls; b.textContent = label; b.onclick = fn; bar.append(b); }
  function box(id) { var c = document.createElement("input"); c.type = "checkbox"; c.id = id; c.hidden = true; bar.append(c); return c; }
  var a = box("ckySwitchanalytics"), m = box("ckySwitchadvertisement");
  function set(analytics, advertisement) {
    state = { analytics: analytics, advertisement: advertisement }; saved = state;
    localStorage.setItem("sim-cky", JSON.stringify(state)); bar.hidden = true;
    var accepted = ["necessary"], rejected = [];
    (analytics ? accepted : rejected).push("analytics"); (advertisement ? accepted : rejected).push("advertisement");
    document.dispatchEvent(new CustomEvent("cookieyes_consent_update", { detail: { accepted: accepted, rejected: rejected } }));
  }
  button("cky-btn cky-btn-reject", "Reject All", function () { set(false, false); });
  button("cky-btn cky-btn-customize", "Customise", function () { a.hidden = m.hidden = false; });
  button("cky-btn cky-btn-preferences", "Save My Preferences", function () { set(a.checked, m.checked); });
  button("cky-btn cky-btn-accept", "Accept All", function () { set(true, true); });
  bar.hidden = !!saved;
  document.body.append(bar);
  document.body.addEventListener("click", function (e) { if (e.target.closest(".cky-banner-element")) bar.hidden = false; });
  document.dispatchEvent(new CustomEvent("cookieyes_banner_load", { detail: window.getCkyConsent() }));
})();`;

const own = {
  shown: page => page.$eval('.analytics-consent', b => !b.hidden),
  refuse: page => page.click('[data-analytics-choice="no"]'),
  statisticsOnly: page => page.click('[data-analytics-choice="yes"]'),
  acceptAll: async page => { await page.check('[data-marketing-choice]'); await page.click('[data-analytics-choice="yes"]'); },
  settings: page => page.click('[data-analytics-settings]'),
};
const visible = (page, selector) => page.locator(`${selector}:visible`).first().click();
const cookieYes = {
  shown: page => page.locator('.cky-consent-container .cky-btn-accept:visible, .cky-consent-bar .cky-btn-accept:visible').count().then(n => n > 0),
  refuse: page => visible(page, '.cky-btn-reject'),
  statisticsOnly: async page => {
    await visible(page, '.cky-btn-customize');
    // The vendor's switch sits in a scrolling dialog; a DOM click toggles it like a tap.
    await page.locator('#ckySwitchanalytics').evaluate(e => { if (!e.checked) e.click(); });
    await visible(page, '.cky-btn-preferences');
  },
  acceptAll: page => visible(page, '.cky-btn-accept'),
  settings: page => page.click('[data-analytics-settings]'),
};

// route(request) answers every non-Meta request: { status, headers, body } or null to abort it.
// consent "own": the page's prompt with its advertising box; "cookieyes": the CookieYes banner (route serves its files).
export async function checkMetaPixel(browser, url, { route, fbevents = simulatedFbevents, signalsConfig = '', pixelId, settle = 1500, consent = 'own', contextOptions = {} }) {
  const ui = consent === 'cookieyes' ? cookieYes : own;
  const log = [];
  async function open(context) {
    const page = await context.newPage();
    await page.route('**/*', async r => {
      const address = r.request().url();
      if (META.test(address)) {
        // A POSTed event carries its parameters in the body; keep them in the query form for counting.
        const posted = r.request().postData();
        log.push(posted && /(?:^|&)ev=/.test(posted) ? `${address.replace(/\?.*/, '')}?${posted}` : address);
        if (address.includes('/fbevents.js')) return r.fulfill({ status: 200, contentType: 'application/javascript', body: fbevents });
        if (/\/signals\/config\//.test(address)) return r.fulfill({ status: 200, contentType: 'application/javascript', body: typeof signalsConfig === 'function' ? await signalsConfig(address) : signalsConfig });
        return r.fulfill({ status: 200, contentType: 'image/gif', body: '' });
      }
      const answer = await route(r.request());
      return answer ? r.fulfill(answer) : r.abort();
    });
    return page;
  }
  const events = () => log.filter(a => /\/tr\/?\?/.test(a)).map(a => new URL(a).searchParams);
  const pageViews = () => events().filter(q => q.get('ev') === 'PageView' && q.get('id') === pixelId).length;
  const wait = page => page.waitForTimeout(settle);
  const newContext = () => browser.newContext(contextOptions);
  const result = {};

  // 1. Before any answer, then after a refusal (and on the next view): nothing reaches Meta.
  let context = await newContext();
  let page = await open(context);
  await page.goto(url, { waitUntil: 'load' });
  await wait(page);
  result.promptShown = await ui.shown(page);
  result.ownPromptShown = await page.$eval('.analytics-consent', b => !b.hidden);
  result.beforeConsent = log.length;
  if (result.promptShown) {
    await ui.refuse(page);
    await page.click('[data-cta]').catch(() => {});
    await wait(page);
    await page.reload({ waitUntil: 'load' });
    await wait(page);
    result.promptAfterRefusal = await ui.shown(page);
  }
  result.afterRefusal = log.length;
  await context.close();

  // 2. Statistics allowed, advertising not: still nothing to Meta.
  context = await newContext();
  page = await open(context);
  await page.goto(url, { waitUntil: 'load' });
  await wait(page);
  if (result.promptShown) {
    await ui.statisticsOnly(page);
    await wait(page);
  }
  result.statisticsOnly = log.length;
  await context.close();

  // 3. Advertising allowed: one PageView per view, none repeated by a second yes, none after withdrawal.
  context = await newContext();
  page = await open(context);
  await page.goto(url, { waitUntil: 'load' });
  await wait(page);
  if (result.promptShown) {
    await ui.acceptAll(page);
    await wait(page);
    result.firstView = pageViews();
    await ui.settings(page);
    await ui.acceptAll(page);
    await page.click('[data-cta]').catch(() => {});
    await wait(page);
    result.afterSecondYes = pageViews();
    await page.reload({ waitUntil: 'load' });
    await wait(page);
    result.secondView = pageViews();
    await ui.settings(page);
    await ui.refuse(page);
    const before = log.length;
    await page.click('[data-cta]').catch(() => {});
    await wait(page);
    result.afterWithdrawal = log.length - before;
    await page.reload({ waitUntil: 'load' });
    await wait(page);
    result.afterWithdrawalReload = pageViews();
  }
  result.otherEvents = events().filter(q => q.get('ev') !== 'PageView').map(q => q.get('ev'));
  result.metaRequests = [...new Set(log.map(a => a.replace(/\?.*/, '')))];
  result.noscript = await page.$$eval('noscript', l => l.filter(n => /facebook/.test(n.outerHTML)).length).catch(() => 0);
  await context.close();
  return result;
}
