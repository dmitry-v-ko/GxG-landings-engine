(() => {
  const body = document.body,
    version = body.dataset.version,
    campaign = body.dataset.campaign,
    preview = body.dataset.preview === "true";
  const utm = {};
  const params = new URLSearchParams(location.search);
  for (const k of [
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_content",
    "utm_term",
  ])
    if (params.has(k)) utm[k] = params.get(k).slice(0, 150);
  const analyticsId = body.dataset.analytics;
  const phKey = body.dataset.posthogKey,
    phHost = body.dataset.posthogHost;
  const phValid = /^phc_[A-Za-z0-9]+$/.test(phKey || "") && !!phHost;
  let analytics = false,
    posthog = false,
    viewSent = false;
  const phId = () => {
    let id;
    try {
      id = localStorage.getItem("reverse-ph-id");
      if (!id) localStorage.setItem("reverse-ph-id", (id = crypto.randomUUID()));
    } catch {}
    return id || crypto.randomUUID();
  };
  const phCapture = (event, props) => {
    try {
      fetch(phHost.replace(/\/$/, "") + "/i/v0/e/", {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "text/plain" },
        body: JSON.stringify({
          api_key: phKey,
          event,
          distinct_id: phId(),
          properties: {
            ...props,
            ...utm,
            $current_url: location.origin + location.pathname,
            $lib: "reverse-landing",
            $process_person_profile: false,
          },
          timestamp: new Date().toISOString(),
        }),
      }).catch(() => {});
    } catch {}
  };
  const track = (event, source = "") => {
    const payload = { event, version, campaign, source };
    window.dispatchEvent(
      new CustomEvent("reverse:analytics", { detail: payload }),
    );
    if (analytics) window.gtag("event", event, { version, campaign, source });
    if (posthog) phCapture(event, { version, campaign, source });
  };
  const sendView = () => {
    if (!viewSent) {
      track("landing_view");
      viewSent = true;
    }
  };
  const enablePosthog = () => {
    if (posthog || preview || !phValid) return;
    posthog = true;
  };
  const enableAnalytics = () => {
    if (analytics || preview || !/^G-[A-Z0-9]+$/.test(analyticsId)) return;
    analytics = true;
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
    enableAnalytics();
    enablePosthog();
    if (analytics || posthog) sendView();
  };
  if ((analyticsId || phValid) && !preview) {
    let consent;
    try {
      consent = localStorage.getItem("reverse-analytics");
    } catch {}
    if (consent === "yes") enableAll();
    else if (consent !== "no")
      document.querySelector(".analytics-consent").hidden = false;
  }
  document.querySelectorAll("[data-analytics-choice]").forEach((b) =>
    b.addEventListener("click", () => {
      try {
        localStorage.setItem("reverse-analytics", b.dataset.analyticsChoice);
      } catch {}
      document.querySelector(".analytics-consent").hidden = true;
      if (b.dataset.analyticsChoice === "yes") enableAll();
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
  document.querySelectorAll(".signup").forEach((form) =>
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (
        !form.reportValidity() ||
        form.dataset.submitting === "true" ||
        form.dataset.done === "true"
      )
        return;
      const status = form.querySelector(".form-status");
      if (preview) {
        status.textContent =
          "Демонстрация: приём заявок пока не включён. Email никуда не отправлен.";
        return;
      }
      const button = form.querySelector("button[type=submit]");
      button.disabled = true;
      form.dataset.submitting = "true";
      status.textContent = "Отправляем…";
      try {
        const r = await fetch("/api/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(15000),
          body: JSON.stringify({
            email: form.elements.email.value,
            consent: form.elements.consent.checked,
            website: form.elements.website.value,
            source: form.dataset.source,
            version,
            campaign,
            utm,
          }),
        });
        const result = await r.json();
        if (!r.ok || result.ok !== true)
          throw Error(result.error || "delivery_failed");
        status.textContent = result.local
          ? "Тестовая заявка сохранена локально. Письмо не отправлялось."
          : "Вы в списке. Мы свяжемся с вами по email.";
        form.dataset.done = "true";
        form.querySelector(".form-row").hidden = true;
        form.querySelector(".consent").hidden = true;
        track("lead_submitted", form.dataset.source);
      } catch (err) {
        status.textContent =
          err.message === "receiver_not_configured"
            ? "Приём заявок пока не подключён. Пожалуйста, вернитесь позже."
            : "Не удалось отправить заявку. Попробуйте ещё раз.";
      } finally {
        button.disabled = false;
        form.dataset.submitting = "false";
      }
    }),
  );
  const video = document.querySelector("video"),
    toggle = document.querySelector(".video-toggle");
  if (
    video?.dataset.src &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    video.src = video.dataset.src;
    video.hidden = false;
    toggle.hidden = false;
    video.play().catch(() => {
      toggle.textContent = "Включить видео";
    });
    toggle.addEventListener("click", () => {
      if (video.paused) {
        video.play().catch(() => {});
        toggle.textContent = "Пауза видео";
      } else {
        video.pause();
        toggle.textContent = "Включить видео";
      }
    });
  }
})();
