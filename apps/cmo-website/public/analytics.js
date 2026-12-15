// GA4 + GTM events for the marketing site. gtag and dataLayer load only after
// consent (cookie-consent.js). Early events queue and flush only if granted,
// except for town clicks, which are discarded before consent.
(() => {
  const APP = "app.cmo.xyz";

  function track(name, params) {
    if (typeof window.gtag === "function") {
      window.gtag("event", name, params);
      if (Array.isArray(window.dataLayer)) {
        window.dataLayer.push({ event: name, ...(params || {}) });
      }
      return;
    }
    window.cmoAnalyticsQueue = window.cmoAnalyticsQueue || [];
    if (window.cmoAnalyticsQueue.length < 50) {
      window.cmoAnalyticsQueue.push([name, params]);
    }
  }

  function townClick(action, business, channel, metric) {
    if (typeof window.gtag !== "function") return;
    const params = { town_action: action, business, channel };
    if (metric) params.metric = metric;
    track("cuso_town_click", params);
  }

  // What a link click means, or null for clicks GA's enhanced measurement already counts.
  function linkEvent(href, cta) {
    let url;
    try { url = new URL(href, "https://www.cmo.xyz/"); } catch { return null; }
    const location = cta || "inline";
    if (url.hostname === APP && url.pathname === "/signup") return ["sign_up_start", { cta_location: location }];
    if (url.hostname === APP && url.pathname === "/login") return ["login_start", { cta_location: location }];
    if (url.hostname === "cal.com") return ["schedule_call", { cta_location: location }];
    if (url.protocol === "mailto:") return ["contact_click", { cta_location: location }];
    if (url.origin === "https://www.cmo.xyz" && url.pathname === "/waitlist") {
      return ["waitlist_click", { cta_location: location }];
    }
    if (url.origin === "https://www.cmo.xyz" && url.pathname === "/pricing") {
      return ["pricing_click", { cta_location: location }];
    }
    if (url.hash && url.origin === "https://www.cmo.xyz" && url.pathname === "/") {
      return ["nav_click", { nav_target: url.hash.slice(1), cta_location: location }];
    }
    return null;
  }

  function plans() {
    const cards = [...document.querySelectorAll(".pr-card")];
    if (cards.length) {
      const activeBilling = document.querySelector?.('[data-billing-btn][aria-pressed="true"]');
      const variant = activeBilling?.dataset?.billingBtn === "monthly" ? "month" : "year";
      return cards.map((card, index) => {
        const nameEl = card.querySelector(".pr-card__name");
        const priceEl = card.querySelector("[data-plan-price]") || card.querySelector(".pr-card__price");
        const name = (nameEl?.textContent || "").trim();
        const priceText = (priceEl?.textContent || "").replace(/[^0-9.]/g, "");
        return {
          item_id: name.toLowerCase(),
          item_name: name,
          item_category: "plan",
          item_variant: variant,
          price: Number(priceText),
          index,
        };
      });
    }
    return [...document.querySelectorAll(".tier")].map((tier, index) => ({
      item_id: tier.querySelector(".tier__name").textContent.trim().toLowerCase(),
      item_name: tier.querySelector(".tier__name").textContent.trim(),
      item_category: "plan",
      item_variant: "month",
      price: Number(tier.querySelector(".tier__price").firstChild.textContent.replace(/[^0-9.]/g, "")),
      index,
    }));
  }

  function onceVisible(element, callback) {
    if (!element || !("IntersectionObserver" in window)) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      callback();
    }, { rootMargin: "0px 0px -50% 0px" });
    observer.observe(element);
  }

  function trackScrollDepth() {
    const marks = [25, 50, 75];
    addEventListener("scroll", () => {
      const scrollable = document.documentElement.scrollHeight - innerHeight;
      if (scrollable <= 0) return;
      const percent = (scrollY / scrollable) * 100;
      while (marks.length && percent >= marks[0]) track("scroll_depth", { percent_scrolled: marks.shift() });
    }, { passive: true });
  }

  function start() {
    document.addEventListener("click", (event) => {
      const link = event.target.closest?.("a[href]");
      if (!link) return;
      const cta = link.dataset.cta;
      if (cta) track("cta_click", { cta_location: cta, cta_text: link.textContent.trim(), link_url: link.href });
      const mapped = linkEvent(link.getAttribute("href"), cta);
      if (mapped) track(...mapped);
    });
    for (const details of document.querySelectorAll(".pr-faq-item, .faq details")) {
      details.addEventListener("toggle", () => {
        if (details.open) track("faq_open", { faq_question: details.querySelector("summary").textContent.trim() });
      });
    }
    const pricingEl = document.getElementById("pricing") || document.querySelector?.(".pr-cards");
    onceVisible(pricingEl, () =>
      track("view_item_list", { item_list_id: "plans", item_list_name: "Pricing", items: plans() }));
    for (const id of ["how-it-works", "day-in-life", "channels", "waitlist", "month", "faq"]) {
      onceVisible(document.getElementById(id), () => track("section_view", { section: id }));
    }
    trackScrollDepth();
  }

  window.cmoAnalytics = { linkEvent, plans, townClick };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
