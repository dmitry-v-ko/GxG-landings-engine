// Renderer port on headless Chromium. The page gets no scripts and no network: everything is inlined as data URLs.
import { CoreError } from '../../core/errors.mjs';

// Chromium gets only what it needs to start and find fonts; never the engine's secrets from process.env.
const BROWSER_ENV = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ', 'FONTCONFIG_PATH', 'FONTCONFIG_FILE', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME'];
export const browserEnv = (source = process.env) => Object.fromEntries(BROWSER_ENV.filter(name => typeof source[name] === 'string').map(name => [name, source[name]]));

export function playwrightRenderer({ load = () => import('playwright'), env = process.env } = {}) {
  return {
    async render({ html, width, height }) {
      let browser;
      try {
        const { chromium } = await load();
        browser = await chromium.launch({ args: ['--font-render-hinting=none'], env: browserEnv(env) });
        const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, javaScriptEnabled: false, offline: true });
        await context.route('**/*', route => route.abort());
        const page = await context.newPage();
        await page.setContent(html, { waitUntil: 'load', timeout: 10000 });
        const overflow = await page.evaluate(async () => {
          await document.fonts.ready;
          return [...document.querySelectorAll('[data-fit]')]
            .filter(e => e.scrollWidth > e.clientWidth + 1
              || (getComputedStyle(e).overflowY !== 'visible' && e.scrollHeight > e.clientHeight + 1)).map(e => e.dataset.fit);
        });
        const png = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width, height }, timeout: 10000 });
        return { png, overflow };
      } catch {
        throw new CoreError('temporarily_unavailable', 'Creative renderer unavailable');
      } finally {
        await browser?.close().catch(() => {});
      }
    },
  };
}
