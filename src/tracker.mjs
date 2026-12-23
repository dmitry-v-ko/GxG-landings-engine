import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

// The one tracking script of every published page: the CookieConsent library (unmodified, with its MIT header)
// followed by public/landing.js, which receives the library's CSS as CONSENT_CSS and uses both only when the
// client's analytics settings ask for the banner.
export function trackerScript() {
  const library = read("../vendor/cookieconsent/cookieconsent.umd.js");
  const css = read("../vendor/cookieconsent/cookieconsent.css");
  return Buffer.from(`${library}\n;(function (CONSENT_CSS) {\n${read("../public/landing.js")}\n})(${JSON.stringify(css)});\n`);
}
