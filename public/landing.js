(() => {
  // UI messages follow the page language: Russian pages keep Russian, every other locale gets English.
  const text = (document.documentElement?.lang ?? "ru").toLowerCase().startsWith("ru")
    ? {
        demo: "Демонстрация: приём заявок пока не включён. Email никуда не отправлен.",
        sending: "Отправляем…",
        local: "Тестовая заявка сохранена локально. Письмо не отправлялось.",
        done: "Вы в списке. Мы свяжемся с вами по email.",
        noReceiver: "Приём заявок пока не подключён. Пожалуйста, вернитесь позже.",
        failed: "Не удалось отправить заявку. Попробуйте ещё раз.",
        play: "Включить видео",
        pause: "Пауза видео",
        ga: " Также используем Google Analytics.",
        marketing: "Также разрешить рекламные метки ({tools}), чтобы оценивать рекламу.",
      }
    : {
        demo: "Demo: sign-ups are not switched on yet. Your email was not sent anywhere.",
        sending: "Sending…",
        local: "Test sign-up saved locally. No email was sent.",
        done: "You are on the list. We will email you.",
        noReceiver: "Sign-ups are not connected yet. Please come back later.",
        failed: "Could not send your sign-up. Please try again.",
        play: "Play video",
        pause: "Pause video",
        ga: " We also use Google Analytics.",
        marketing: "Also allow advertising tags ({tools}) to measure ads.",
      };
  const body = document.body,
    version = body.dataset.version,
    campaign = body.dataset.campaign,
    preview = body.dataset.preview === "true",
    demo = body.dataset.demo === "true",
    design = body.dataset.design,
    environment = body.dataset.environment;
  const catalogue = body.dataset.catalogueTracking === "true";
  const catalogueProperties = catalogue ? {
    client_id: body.dataset.clientId,
    hypothesis_key: body.dataset.hypothesisKey,
    variant: body.dataset.variant,
    landing_id: body.dataset.landingId,
    build_id: body.dataset.build,
    intent_id: body.dataset.intentId,
    ab: body.dataset.ab === "true",
    theme: body.dataset.theme,
    section_variants: JSON.parse(body.dataset.sectionVariants),
  } : null;
  // Links can carry an email, a phone, a name or other free text. Analytics gets utm_source, utm_medium
  // only from the trusted settings list (data-utm-known), utm_campaign also from this page's own campaign
  // identifiers (data-utm-campaigns); anything else is "other";
  // utm_term and utm_content never. A bundle pair id is a generated token and goes as pair_id; a Meta ad id
  // (ad_id, digits only) goes as ad_id.
  // The lead form still sends the full UTM to the lead receiver.
  const list = (value) => (value || "").split(" ").filter(Boolean);
  const known = new Set(list(body.dataset.utmKnown)),
    campaigns = new Set([...known, ...list(body.dataset.utmCampaigns)]);
  const utm = {},
    safeUtm = {};
  // Attribution survives moves inside the site within one tab: the link's own parameters win; a page opened
  // without any keeps the ones the tab arrived with. Stored only in this tab (sessionStorage), never sent elsewhere.
  const ATTRIBUTION = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "ad_id"];
  const params = new URLSearchParams(location.search);
  try {
    const own = ATTRIBUTION.filter((k) => params.has(k));
    if (own.length) {
      if (!sessionStorage.getItem("reverse-attribution"))
        sessionStorage.setItem("reverse-attribution", JSON.stringify(Object.fromEntries(own.map((k) => [k, params.get(k).slice(0, 150)]))));
    } else {
      const saved = JSON.parse(sessionStorage.getItem("reverse-attribution") || "{}");
      for (const k of ATTRIBUTION) if (typeof saved[k] === "string") params.set(k, saved[k]);
    }
  } catch {}
  for (const k of [
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_content",
    "utm_term",
  ])
    if (params.has(k)) {
      utm[k] = params.get(k).slice(0, 150);
      if (["utm_source", "utm_medium", "utm_campaign"].includes(k))
        safeUtm[k] = (k === "utm_campaign" ? campaigns : known).has(params.get(k)) ? params.get(k) : "other";
    }
  if (/^p[a-p]{16}$/.test(params.get("utm_content") || "")) safeUtm.pair_id = params.get("utm_content");
  // Meta ad id from the ad's URL parameters (ad_id={{ad.id}}): 16-20 digits, longer than any phone number
  // (E.164 has at most 15), so free text and phone numbers never pass.
  if (/^\d{16,20}$/.test(params.get("ad_id") || "")) safeUtm.ad_id = params.get("ad_id");
  const analyticsId = body.dataset.analytics;
  const phKey = body.dataset.posthogKey,
    phHost = body.dataset.posthogHost;
  const phValid =
    /^phc_[A-Za-z0-9]+$/.test(phKey || "") &&
    (catalogue ? phHost === "https://eu.i.posthog.com" : ["https://eu.i.posthog.com", "https://us.i.posthog.com"].includes(phHost)) &&
    ["staging", "production"].includes(environment) &&
    !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const gaValid = /^G-[A-Z0-9]+$/.test(analyticsId || "");
  // Advertising tags (client analytics settings: Meta Pixel, Google Tag Manager) load only after marketing consent,
  // a separate choice from statistics. Only the vendors' own scripts by verified id; no noscript fallback.
  const pixelId = /^[1-9][0-9]{14,15}$/.test(body.dataset.metaPixel || "") ? body.dataset.metaPixel : "",
    gtmId = /^GTM-[A-Z0-9]{4,10}$/.test(body.dataset.gtm || "") ? body.dataset.gtm : "";
  const live = ["staging", "production"].includes(environment) && !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const marketingValid = Boolean(pixelId || gtmId) && live;
  // consentBanner "cookieconsent" (client analytics settings): the bundled CookieConsent bar is the only consent
  // prompt; statistics follow its "analytics" category, advertising tags its "marketing" category.
  const cmp = body.dataset.consentBanner === "cookieconsent" && live && !preview &&
    typeof CookieConsent !== "undefined" && typeof CONSENT_CSS === "string";
  const consentBox = document.querySelector(".analytics-consent"),
    consentSettings = document.querySelector("[data-analytics-settings]");
  let referrerHost = "direct";
  try {
    referrerHost = new URL(document.referrer).hostname || "direct";
  } catch {}
  let analytics = false,
    phOn = false,
    viewSent = false,
    marketing = false,
    pixelReady = false,
    pixelViewSent = false,
    pixelLeadSent = false,
    gtmLoaded = false;
  // The saved answer is shared by all tabs. Without storage a refusal could not reach them,
  // so storage that cannot be read or written counts as a refusal.
  const storageCheck = "reverse-storage-check";
  const savedConsent = () => {
    try {
      if (localStorage.getItem("reverse-analytics") === "yes") {
        localStorage.setItem(storageCheck, "1");
        localStorage.removeItem(storageCheck);
      }
      return localStorage.getItem("reverse-analytics");
    } catch {
      return "no";
    }
  };
  const savedMarketing = () => {
    try {
      if (localStorage.getItem("reverse-marketing") === "yes") {
        localStorage.setItem(storageCheck, "1");
        localStorage.removeItem(storageCheck);
      }
      return localStorage.getItem("reverse-marketing");
    } catch {
      return "no";
    }
  };
  const script = (src, id) => {
    const s = document.createElement("script");
    s.async = true;
    s.src = src;
    if (id) s.id = id;
    document.head.append(s);
  };
  // One PageView per page view: a later re-consent on the same page grants again but never repeats it.
  const enableMarketing = () => {
    if (marketing || preview || !marketingValid || savedMarketing() !== "yes") return;
    marketing = true;
    if (pixelId) {
      if (!window.fbq) {
        const f = (window.fbq = function () {
          f.callMethod ? f.callMethod.apply(f, arguments) : f.queue.push(arguments);
        });
        window._fbq = f;
        f.push = f;
        f.loaded = true;
        f.version = "2.0";
        f.queue = [];
        // In-page links change the address hash; Meta's script would count each change as another PageView.
        f.disablePushState = true;
        script("https://connect.facebook.net/en_US/fbevents.js");
      }
      window.fbq("consent", "grant");
      if (!pixelReady) {
        // No automatic button and page-data events: Meta gets the PageView only.
        window.fbq("set", "autoConfig", false, pixelId);
        window.fbq("init", pixelId);
        pixelReady = true;
      }
      if (!pixelViewSent) {
        window.fbq("track", "PageView");
        pixelViewSent = true;
      }
    }
    if (gtmId) {
      window.dataLayer = window.dataLayer || [];
      if (gtmLoaded) window.dataLayer.push(["consent", "update", { ad_storage: "granted", ad_user_data: "granted", ad_personalization: "granted" }]);
      else {
        window.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
        script("https://www.googletagmanager.com/gtm.js?id=" + encodeURIComponent(gtmId));
        gtmLoaded = true;
      }
    }
  };
  const disableMarketing = () => {
    if (!marketing) return;
    marketing = false;
    if (pixelReady) window.fbq("consent", "revoke");
    if (gtmLoaded) window.dataLayer.push(["consent", "update", { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" }]);
  };
  // PostHog through its official browser SDK (posthog-js), loaded with PostHog's documented snippet only after
  // consent. The SDK keeps no data and sends nothing until opt_in_capturing(); autocapture, page views, replay,
  // surveys, heatmaps, flags and extra scripts are off, so it sends only the events below. URLs lose their query
  // and fragment and a referrer keeps only its origin, so no email or free text from a link reaches PostHog.
  // The SDK also copies the link's campaign parameters into session and first-visit properties
  // ($session_entry_utm_content, $initial_utm_term …); those are dropped: the sanitised UTM above is sent instead.
  const sdkEntry = /^\$(?:session_entry_|initial_)/,
    sdkEntryKept = /^\$(?:session_entry_|initial_)(?:url|current_url|referrer|referring_domain|host|pathname)$/;
  const scrubUrls = (data) => {
    for (const key in data) {
      const value = data[key];
      if (sdkEntry.test(key) && !sdkEntryKept.test(key)) delete data[key];
      else if (value && typeof value === "object") scrubUrls(value);
      else if (typeof value === "string" && /^https?:\/\//i.test(value))
        data[key] = /referrer/i.test(key) ? value.replace(/^(https?:\/\/[^/?#]*).*$/is, "$1") : value.replace(/[?#].*$/s, "");
    }
    return data;
  };
  const phOptions = {
    api_host: phHost,
    ui_host: phHost === "https://us.i.posthog.com" ? "https://us.posthog.com" : "https://eu.posthog.com",
    defaults: "2026-08-30",
    persistence: "localStorage",
    person_profiles: "identified_only",
    opt_out_capturing_by_default: true,
    opt_out_persistence_by_default: true,
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_exceptions: false,
    capture_performance: false,
    rageclick: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_conversations: true,
    disable_web_experiments: true,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,
    save_campaign_params: false,
    save_referrer: false,
    before_send: (event) => event && scrubUrls(event),
  };
  let phStarted = false;
  // Everything the SDK keeps in the browser starts with "ph_" or "__ph_"; "reverse-ph-id" is the ID of the
  // earlier hand-written transport.
  const clearPosthogStorage = () => {
    for (const storage of ["localStorage", "sessionStorage"])
      try {
        const store = window[storage];
        for (let i = store.length; i--; ) {
          const key = store.key(i);
          if (/^(?:__)?ph_|^reverse-ph-id$/.test(key || "")) store.removeItem(key);
        }
      } catch {}
  };
  const startPosthog = () => {
    if (!phStarted) {
      // prettier-ignore
      !function(t,e){var o,n,p,r;e.__SV||(window.posthog && window.posthog.__loaded)||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}p||((p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.js",p.onerror=function(){p=null},(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r));var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],Object.defineProperty(u,"toString",{configurable:!0,enumerable:!0,writable:!0,value:function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e}}),Object.defineProperty(u.people,"toString",{configurable:!0,enumerable:!0,writable:!0,value:function(){return u.toString(1)+".people (stub)"}}),o="init capture register register_once register_for_session unregister unregister_for_session getFeatureFlag getFeatureFlagResult isFeatureEnabled reloadFeatureFlags updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures on onFeatureFlags onSessionId getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey getNextSurveyStep identify setPersonProperties group resetGroups setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset get_distinct_id getGroups get_session_id get_session_replay_url alias set_config startSessionRecording stopSessionRecording sessionRecordingStarted captureException loadToolbar get_property getSessionProperty createPersonProfile opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing clear_opt_in_out_capturing debug".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);
      window.posthog.init(phKey, phOptions);
      phStarted = true;
    }
    try {
      localStorage.removeItem("reverse-ph-id");
    } catch {}
    window.posthog.opt_in_capturing({ captureEventName: false });
  };
  const stopPosthog = () => {
    const ph = window.posthog;
    if (phStarted && !ph.__loaded) {
      // The SDK has not arrived yet: drop the queued init and calls, so it starts nothing when it does.
      // The dropped landing_view never left the browser, so a later acceptance may send it.
      ph.length = 0;
      ph._i.length = 0;
      phStarted = false;
      if (!analytics) viewSent = false;
    } else if (phOn) {
      ph.opt_out_capturing();
      ph.reset();
    }
    phOn = false;
    clearPosthogStorage();
  };
  const phCapture = (event, props) => {
    try {
      window.posthog.capture(event, {
        ...safeUtm,
        ...props,
        ...(catalogue ? catalogueProperties : { variant_id: version + "." + design, design_variant: design }),
        environment,
        build_id: body.dataset.build,
        referrer_host: referrerHost,
        device_type: innerWidth < 768 ? "mobile" : "desktop",
        $geoip_disable: true,
      });
    } catch {}
  };
  const track = (event, source = "", extra = {}) => {
    const payload = { event, version, campaign, source };
    window.dispatchEvent(
      new CustomEvent("reverse:analytics", { detail: payload }),
    );
    stopIfWithdrawn();
    if (analytics) window.gtag("event", event, { version, campaign, source });
    if (phOn) phCapture(event, { ...(catalogue ? {} : { version, campaign }), source, ...extra });
  };
  const sendView = () => {
    if (!viewSent) {
      track("landing_view");
      viewSent = true;
    }
  };
  const enablePosthog = () => {
    if (phOn || preview || !phValid) return;
    phOn = true;
    startPosthog();
  };
  const enableAnalytics = () => {
    if (analytics || preview || !gaValid) return;
    analytics = true;
    window["ga-disable-" + analyticsId] = false;
    if (window.gtag) return;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () {
      window.dataLayer.push(arguments);
    };
    window.gtag("js", new Date());
    window.gtag("config", analyticsId, {
      send_page_view: false,
      page_location: location.origin + location.pathname,
      page_referrer: "",
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
    });
    const s = document.createElement("script");
    s.async = true;
    s.src =
      "https://www.googletagmanager.com/gtag/js?id=" +
      encodeURIComponent(analyticsId);
    document.head.append(s);
  };
  const enableAll = () => {
    if (savedConsent() !== "yes") return;
    enableAnalytics();
    enablePosthog();
    if (analytics || phOn) sendView();
  };
  const disableAll = () => {
    stopPosthog();
    analytics = false;
    if (gaValid) window["ga-disable-" + analyticsId] = true;
  };
  const stopIfWithdrawn = () => {
    if (savedConsent() !== "yes") disableAll();
    if (savedMarketing() !== "yes") disableMarketing();
  };
  // Google Analytics also sends on its own, so react at once; pageshow covers a page
  // restored from the back/forward cache, which gets no storage events.
  window.addEventListener("storage", (e) => {
    // The check writes too: reacting to it would make open tabs wake each other forever.
    if (e.key !== storageCheck) stopIfWithdrawn();
  });
  window.addEventListener("pageshow", stopIfWithdrawn);
  let marketingBox;
  if (marketingValid && !preview && consentBox && !cmp) {
    const tools = [pixelId && "Meta Pixel", gtmId && "Google Tag Manager"].filter(Boolean).join(", ");
    const label = document.createElement("label");
    label.className = "marketing-consent";
    label.style.cssText = "flex:1 1 100%;display:flex;gap:.5em;align-items:flex-start;margin:.5em 0;cursor:pointer";
    marketingBox = document.createElement("input");
    marketingBox.type = "checkbox";
    marketingBox.dataset.marketingChoice = "";
    const caption = document.createElement("span");
    caption.textContent = text.marketing.replace("{tools}", tools);
    label.append(marketingBox);
    label.append(caption);
    consentBox.insertBefore(label, consentBox.querySelector("[data-analytics-choice]"));
  }
  // The banner keeps its answer in its own cookie; mirror it into the page's keys so tabs and checks share one answer.
  const syncBanner = () => {
    const statistics = CookieConsent.acceptedCategory("analytics") ? "yes" : "no",
      advertising = CookieConsent.acceptedCategory("marketing") ? "yes" : "no";
    try {
      localStorage.setItem("reverse-analytics", statistics);
      localStorage.setItem("reverse-marketing", advertising);
    } catch {}
    if (statistics === "yes") enableAll();
    else disableAll();
    if (advertising === "yes") enableMarketing();
    else disableMarketing();
  };
  if (cmp) {
    // The page's own colours, font and button shape, so the bar looks like the landing.
    const style = getComputedStyle(body),
      button = document.querySelector("[data-cta]"),
      background = style.backgroundColor && !/rgba\(0, 0, 0, 0\)|transparent/.test(style.backgroundColor) ? style.backgroundColor : "#111",
      ink = style.color || "#eee",
      radius = (button && getComputedStyle(button).borderRadius) || "8px";
    const css = document.createElement("style");
    css.textContent = CONSENT_CSS + `#cc-main{--cc-font-family:${style.fontFamily};--cc-bg:${background};--cc-primary-color:${ink};` +
      `--cc-secondary-color:${ink};--cc-btn-primary-bg:${ink};--cc-btn-primary-color:${background};--cc-btn-primary-border-color:${ink};` +
      `--cc-btn-primary-hover-bg:${background};--cc-btn-primary-hover-color:${ink};--cc-btn-primary-hover-border-color:${ink};` +
      `--cc-btn-secondary-bg:${background};--cc-btn-secondary-color:${ink};--cc-btn-secondary-border-color:${ink};` +
      `--cc-btn-secondary-hover-bg:${ink};--cc-btn-secondary-hover-color:${background};--cc-btn-secondary-hover-border-color:${ink};` +
      `--cc-btn-border-radius:${radius};--cc-separator-border-color:${ink}33;--cc-toggle-on-bg:${ink};--cc-toggle-on-knob-bg:${background};` +
      `--cc-cookie-category-block-bg:${background};--cc-cookie-category-block-border:${ink}33;--cc-cookie-category-block-hover-bg:${background};` +
      `--cc-footer-bg:${background};--cc-footer-color:${ink};--cc-footer-border-color:${ink}33;--cc-link-color:${ink}}` +
      `#cc-main .cm--bar{border-top:1px solid ${ink}33}` +
      // Owner layout: Accept All full width on top; Reject and Preferences below as two equal buttons in one row.
      `#cc-main .cm .cm__btns{display:grid!important;grid-template-columns:1fr 1fr;gap:10px;min-width:min(100%,420px)}` +
      `#cc-main .cm .cm__btn-group{display:contents!important}` +
      `#cc-main .cm .cm__btn{margin:0!important;width:auto!important;min-width:0!important;flex:none!important;font-size:15px;font-weight:600;min-height:46px;padding:12px 16px}` +
      `#cc-main .cm .cm__btn[data-role=all]{grid-column:1/-1;order:1;font-size:17px;min-height:56px}` +
      `#cc-main .cm .cm__btn[data-role=necessary]{grid-column:1;order:2}#cc-main .cm .cm__btn[data-role=show]{grid-column:2;order:3}` +
      // Reopening the choice: a text link in the footer, styled like the footer links, not a separate button.
      `[data-analytics-settings].consent-link{all:unset;display:inline!important;cursor:pointer;color:inherit;font:inherit;text-decoration:inherit}` +
      `[data-analytics-settings].consent-link:focus-visible{outline:2px solid currentColor;outline-offset:2px}`;
    document.head.append(css);
    const statisticsTools = ["PostHog (EU servers, a random browser ID, no email)", gaValid && "Google Analytics"].filter(Boolean).join(" and "),
      marketingTools = [pixelId && "Meta Pixel", gtmId && "Google Tag Manager"].filter(Boolean).join(" and ");
    const sections = [
      { title: "Strictly necessary", description: "Stores your cookie choice in this browser.", linkedCategory: "necessary" },
      { title: "Analytics", description: `Counts visits and clicks with ${statisticsTools}, so we can see which pages work.`, linkedCategory: "analytics" },
    ];
    if (marketingTools) sections.push({ title: "Marketing", linkedCategory: "marketing",
      description: `Measures our ads with ${marketingTools}. Meta receives the fact of this page view, the page address, your IP address and browser details, and may link them to your Facebook or Instagram account.` });
    sections.push({ title: "Change or withdraw", description: "Use “Cookie Settings” at the bottom of the page at any time." });
    consentSettings.textContent = "Cookie Settings";
    // Right after the cookie policy link of the footer disclosure when the page has one, in the same style.
    const policy = [...document.querySelectorAll("footer a")].find((a) => /cookie/i.test(a.textContent));
    const footer = consentSettings.closest("footer") || document.querySelector("footer");
    if (policy) policy.after(document.createTextNode(" · "), consentSettings);
    else if (footer && !consentSettings.closest("footer")) footer.append(consentSettings);
    if (!consentSettings.classList.contains("footer-link")) {
      consentSettings.classList.add("consent-link");
      const look = getComputedStyle(policy || footer || document.body);
      Object.assign(consentSettings.style, policy
        ? { color: look.color, textDecoration: look.textDecoration, fontSize: look.fontSize, fontFamily: look.fontFamily, letterSpacing: look.letterSpacing }
        : { color: look.color, opacity: "0.75", textDecoration: "underline", fontSize: "13px" });
    }
    consentSettings.hidden = false;
    CookieConsent.run({
      guiOptions: {
        consentModal: { layout: "bar inline", position: "bottom", equalWeightButtons: false, flipButtons: false },
        preferencesModal: { layout: "box", equalWeightButtons: true, flipButtons: false },
      },
      disablePageInteraction: false,
      categories: {
        necessary: { enabled: true, readOnly: true },
        analytics: {},
        ...(marketingTools ? { marketing: { autoClear: { cookies: [{ name: /^_fb[pc]$/ }] } } } : {}),
      },
      onConsent: syncBanner,
      onChange: syncBanner,
      language: {
        default: "en",
        translations: {
          en: {
            consentModal: {
              title: "We use cookies",
              description: `We use analytics${marketingTools ? " and marketing" : ""} cookies only with your consent. You can change your choice at any time in “Cookie Settings”.`,
              acceptAllBtn: "Accept All",
              acceptNecessaryBtn: "Reject",
              showPreferencesBtn: "Preferences",
            },
            preferencesModal: {
              title: "Cookie preferences",
              acceptAllBtn: "Accept all",
              acceptNecessaryBtn: "Reject all",
              savePreferencesBtn: "Save preferences",
              closeIconLabel: "Close",
              sections,
            },
          },
        },
      },
    });
  } else if ((gaValid || phValid || marketingValid) && !preview) {
    // data-consent-prompt="off" (engine client config consentPrompt: false): the consent question is not
    // shown, so nobody consents and tracking stays off unless this browser said yes before.
    const prompt = body.dataset.consentPrompt !== "off";
    consentSettings.hidden = !prompt;
    const gaNotice = consentBox.querySelector("[data-consent-ga]");
    if (gaNotice) gaNotice.hidden = !gaValid;
    else if (gaValid) consentBox.querySelector("p")?.append(text.ga);
    const consent = savedConsent(),
      marketingConsent = savedMarketing();
    if (consent === "yes") enableAll();
    if (marketingConsent === "yes") enableMarketing();
    // Asked again when advertising tags were added after an earlier yes to statistics.
    if (prompt && (!["yes", "no"].includes(consent) || (marketingBox && consent === "yes" && !["yes", "no"].includes(marketingConsent))))
      consentBox.hidden = false;
  }
  consentSettings?.addEventListener("click", () => {
    if (cmp) return CookieConsent.showPreferences();
    if (marketingBox) marketingBox.checked = savedMarketing() === "yes";
    consentBox.hidden = false;
    consentBox.querySelector("button").focus();
  });
  document.querySelectorAll("[data-analytics-choice]").forEach((b) =>
    b.addEventListener("click", () => {
      try {
        // If the write fails, an old acceptance must not survive a refusal.
        if (b.dataset.analyticsChoice === "no")
          localStorage.removeItem("reverse-analytics");
        localStorage.setItem("reverse-analytics", b.dataset.analyticsChoice);
      } catch {}
      // Marketing is yes only with statistics allowed and the box ticked; a refusal refuses both.
      const marketingChoice = b.dataset.analyticsChoice === "yes" && marketingBox?.checked ? "yes" : "no";
      try {
        if (marketingChoice === "no") localStorage.removeItem("reverse-marketing");
        if (marketingBox) localStorage.setItem("reverse-marketing", marketingChoice);
      } catch {}
      consentBox.hidden = true;
      if (b.dataset.analyticsChoice === "yes") enableAll();
      else disableAll();
      if (marketingChoice === "yes") enableMarketing();
      else disableMarketing();
    }),
  );
  document.querySelectorAll("[data-nav-block]").forEach((a) => {
    if (!document.getElementById(a.dataset.navBlock)) a.remove();
  });
  document.querySelectorAll("[data-cta]").forEach((b) =>
    b.addEventListener("click", () => {
      track("cta_click", b.dataset.cta);
      if (b.dataset.open) {
        const form = document.getElementById(b.dataset.open);
        form.hidden = false;
        b.hidden = true;
        form.querySelector("input[type=email]").focus();
      }
    }),
  );
  [...new Set([...document.querySelectorAll(".signup"), ...document.querySelectorAll("[data-lead-form]")])].forEach((form) =>
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (
        !form.reportValidity() ||
        form.dataset.submitting === "true" ||
        form.dataset.done === "true"
      )
        return;
      let status = form.querySelector(".form-status");
      if (!status) {
        status = document.createElement("p");
        status.className = "form-status";
        status.role = "status";
        form.append(status);
      }
      const source = catalogue ? "closing" : form.dataset.source;
      if (preview || demo) {
        status.textContent =
          text.demo;
        track("lead_failed", source, {
          failure_reason: "demo_mode",
        });
        return;
      }
      const button = form.querySelector("button[type=submit]");
      button.disabled = true;
      form.dataset.submitting = "true";
      status.textContent = text.sending;
      try {
        const r = await fetch(catalogue ? "/api/hub-subscribe/" : "/api/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(15000),
          body: JSON.stringify({
            email: form.elements.email.value,
            consent: form.elements.consent.checked,
            website: form.elements.website?.value || "",
            source,
            version,
            campaign,
            build: body.dataset.build,
            utm,
            ...(safeUtm.ad_id ? { ad_id: safeUtm.ad_id } : {}),
          }),
        });
        const result = await r.json();
        if (!r.ok || result.ok !== true)
          throw Error(result.error || "delivery_failed");
        status.textContent = result.local
          ? text.local
          : text.done;
        form.dataset.done = "true";
        const fields = form.querySelector(catalogue ? ".email-label" : ".form-row");
        if (fields) fields.hidden = true;
        const consent = form.querySelector(".consent");
        if (consent) consent.hidden = true;
        track("lead_submitted", source);
        if (result.saved === "loops") {
          const waitlistId = result.waitlist_id;
          const properties = typeof waitlistId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(waitlistId)
            ? { waitlist_id: waitlistId }
            : {};
          track("lead_saved", source, properties);
          // Meta Lead only for a confirmed write, once per page, with marketing consent; never the email.
          if (marketing && pixelReady && !pixelLeadSent) {
            window.fbq("track", "Lead", { content_name: version });
            pixelLeadSent = true;
          }
        }
      } catch (err) {
        track("lead_failed", source, {
          failure_reason: [
            "demo_mode",
            "receiver_not_configured",
            "delivery_failed",
          ].includes(err.message)
            ? err.message
            : ["TypeError", "TimeoutError", "AbortError"].includes(err.name)
              ? "network"
              : "other",
        });
        status.textContent =
          err.message === "receiver_not_configured"
            ? text.noReceiver
            : text.failed;
      } finally {
        button.disabled = false;
        form.dataset.submitting = "false";
      }
    }),
  );
  // The second sentence of the promise is the accent, as in the source design.
  const promise = document.querySelector(".promise"),
    sentence = promise?.textContent.match(/^(.+?[.!?]\s)(.+)$/s);
  if (sentence) {
    const accent = document.createElement("span");
    accent.textContent = sentence[2];
    promise.replaceChildren(sentence[1], accent);
  }
  const video = document.querySelector("video"),
    toggle = document.querySelector(".video-toggle");
  if (
    video?.dataset.src &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    video.src = video.dataset.src;
    video.hidden = false;
    toggle.hidden = false;
    for (const type of ["play", "pause"])
      video.addEventListener(type, () =>
        toggle.toggleAttribute("data-playing", !video.paused),
      );
    video.play().catch(() => {
      toggle.textContent = text.play;
    });
    toggle.addEventListener("click", () => {
      if (video.paused) {
        video.play().catch(() => {});
        toggle.textContent = text.pause;
      } else {
        video.pause();
        toggle.textContent = text.play;
      }
    });
  }
})();
