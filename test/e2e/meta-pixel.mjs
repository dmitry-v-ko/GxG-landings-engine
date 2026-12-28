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

const own = {
  shown: page => page.$eval('.analytics-consent', b => !b.hidden),
  refuse: page => page.click('[data-analytics-choice="no"]'),
  statisticsOnly: page => page.click('[data-analytics-choice="yes"]'),
  acceptAll: async page => { await page.check('[data-marketing-choice]'); await page.click('[data-analytics-choice="yes"]'); },
  settings: page => page.click('[data-analytics-settings]'),
};
const visible = (page, selector) => page.locator(`${selector}:visible`).first().click();
// The bundled CookieConsent bar and its preferences dialog, found by their button texts.
const inBanner = async (page, label) => {
  const scope = await page.locator('#cc-main .pm').isVisible() ? '.pm' : '.cm';
  await page.locator(`#cc-main ${scope} button:has-text("${label}")`).click();
};
const banner = {
  shown: page => page.locator('#cc-main .cm').isVisible(),
  refuse: page => inBanner(page, 'Reject all'),
  statisticsOnly: async page => {
    await inBanner(page, 'Manage preferences');
    await page.locator('#cc-main .pm').waitFor({ state: 'visible' });
    await page.locator('#cc-main .pm input.section__toggle[value="analytics"]').evaluate(e => { if (!e.checked) e.click(); });
    await inBanner(page, 'Save preferences');
  },
  acceptAll: page => inBanner(page, 'Accept all'),
  settings: async page => {
    await page.click('[data-analytics-settings]');
    await page.locator('#cc-main .pm').waitFor({ state: 'visible' });
  },
};

// route(request) answers every non-Meta request: { status, headers, body } or null to abort it.
// consent "own": the page's prompt with its advertising box; "banner": the bundled CookieConsent bar.
export async function checkMetaPixel(browser, url, { route, fbevents = simulatedFbevents, signalsConfig = '', pixelId, settle = 1500, consent = 'own', contextOptions = {} }) {
  const ui = consent === 'banner' ? banner : own;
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
  // CookieConsent and Meta's script both ignore automated browsers; present an ordinary one.
  const newContext = async () => {
    const context = await browser.newContext(contextOptions);
    await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }));
    return context;
  };
  const result = {};

  // 1. Before any answer, then after a refusal (and on the next view): nothing reaches Meta.
  let context = await newContext();
  let page = await open(context);
  await page.goto(url, { waitUntil: 'load' });
  await wait(page);
  result.promptShown = await ui.shown(page);
  result.ownPromptShown = await page.$eval('.analytics-consent', b => !b.hidden);
  if (consent === 'banner') {
    result.bannerActions = await page.locator('#cc-main .cm button').evaluateAll(buttons =>
      buttons.map(button => [button.textContent.trim(), getComputedStyle(button).backgroundColor, Math.round(button.getBoundingClientRect().width), Math.round(button.getBoundingClientRect().height)]));
  }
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
