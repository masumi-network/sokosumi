(() => {
  const REF_COOKIE_NAME = "cmo_ref";
  const REF_CODE_PATTERN = /^[a-z0-9_-]{3,80}$/i;
  const REF_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
  const SIGNUP_BASE = "https://app.cmo.xyz/signup";

  const buttons = Array.from(document.querySelectorAll("[data-billing-btn]"));
  const cards = Array.from(document.querySelectorAll("[data-plan-card]"));
  if (!buttons.length || !cards.length) return;

  function normalizeRefCode(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    return REF_CODE_PATTERN.test(trimmed) ? trimmed : null;
  }

  function readCookie(name) {
    const raw = document.cookie || "";
    const parts = raw.split(";");
    for (const part of parts) {
      const idx = part.indexOf("=");
      if (idx === -1) continue;
      const key = part.slice(0, idx).trim();
      if (key === name) {
        try {
          return decodeURIComponent(part.slice(idx + 1).trim());
        } catch {
          return part.slice(idx + 1).trim();
        }
      }
    }
    return null;
  }

  function persistRefCookie(code) {
    const host = (window.location.hostname || "").toLowerCase();
    const parts = [
      `${REF_COOKIE_NAME}=${encodeURIComponent(code)}`,
      `Max-Age=${REF_MAX_AGE_SECONDS}`,
      "Path=/",
      "SameSite=Lax",
    ];
    if (host === "cmo.xyz" || host.endsWith(".cmo.xyz")) {
      parts.push("Domain=.cmo.xyz");
    }
    if (window.location.protocol === "https:") {
      parts.push("Secure");
    }
    document.cookie = parts.join("; ");
  }

  const params = new URLSearchParams(window.location.search);
  const queryRef = normalizeRefCode(params.get("ref"));
  const refCode = queryRef || normalizeRefCode(readCookie(REF_COOKIE_NAME));
  const signupUrl = refCode
    ? `${SIGNUP_BASE}?ref=${encodeURIComponent(refCode)}`
    : null;

  if (queryRef) {
    persistRefCookie(queryRef);
  }

  const refBanner = document.querySelector("[data-ref-banner]");
  const refCopy = document.querySelector("[data-ref-copy]");
  const monthlyVipBadge = document.querySelector("[data-monthly-vip-badge]");
  const closingTitle = document.querySelector("[data-closing-title]");
  const closingSub = document.querySelector("[data-closing-sub]");
  const closingWaitlist = document.querySelector("[data-closing-waitlist]");
  const closingRefWrap = document.querySelector("[data-closing-ref]");
  const closingRefCta = document.querySelector("[data-closing-ref-cta]");

  if (refCode) {
    if (refBanner) refBanner.hidden = false;
    if (monthlyVipBadge) monthlyVipBadge.hidden = false;
    if (closingTitle) closingTitle.textContent = "Your friend gave you 1 month free";
    if (closingSub) {
      closingSub.textContent =
        "Skip the waitlist and start with $0 for your first month. Auto-renews monthly, cancel any time.";
    }
    if (closingWaitlist) closingWaitlist.hidden = true;
    if (closingRefWrap) closingRefWrap.hidden = false;
    if (closingRefCta && signupUrl) {
      closingRefCta.setAttribute("href", signupUrl);
    }
  }

  function applyBilling(cycle) {
    const isYearly = cycle === "yearly";
    const isRefMonthly = Boolean(refCode && !isYearly);

    buttons.forEach((btn) => {
      const active = btn.dataset.billingBtn === cycle;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    if (refCode && refCopy) {
      refCopy.textContent = isYearly
        ? "Your free first month applies to Monthly plans. Yearly saves 2 months every year."
        : "Invited by a friend — your first month is $0. Auto-renews monthly, cancel anytime.";
    }

    cards.forEach((card) => {
      const priceEl = card.querySelector("[data-plan-price]");
      const strikeEl = card.querySelector("[data-plan-strike]");
      const unitEl = card.querySelector("[data-plan-unit]");
      const noteEl = card.querySelector("[data-plan-note]");
      const ctaEl = card.querySelector(".pr-card__cta");
      if (!priceEl || !unitEl || !noteEl) return;

      const monthly = card.dataset.monthlyPrice || "";
      const yearlyEquiv = card.dataset.yearlyEquiv || "";
      const yearlyTotal = card.dataset.yearlyTotal || "";
      const yearlySave = card.dataset.yearlySave || "";

      unitEl.classList.toggle("pr-card__unit--vip", isRefMonthly);

      if (isRefMonthly) {
        priceEl.textContent = "$0";
        unitEl.textContent = "first month";
        if (strikeEl) {
          strikeEl.textContent = `${monthly}/mo`;
          strikeEl.hidden = false;
        }
        noteEl.textContent = "";
        const strong = document.createElement("strong");
        strong.textContent = `Then ${monthly}/mo`;
        noteEl.append(
          strong,
          document.createElement("br"),
          "Auto-renews monthly · Cancel anytime",
        );
      } else if (isYearly) {
        priceEl.textContent = yearlyEquiv;
        unitEl.textContent = "/mo";
        if (strikeEl) {
          strikeEl.textContent = monthly;
          strikeEl.hidden = false;
        }
        noteEl.textContent = "";
        const strong = document.createElement("strong");
        strong.textContent = `Billed ${yearlyTotal}/yr`;
        noteEl.append(
          strong,
          refCode
            ? ` · Save ${yearlySave} · Cancel anytime`
            : ` · Save ${yearlySave}`,
        );
      } else {
        priceEl.textContent = monthly;
        unitEl.textContent = "/mo";
        if (strikeEl) {
          strikeEl.textContent = "";
          strikeEl.hidden = true;
        }
        noteEl.textContent = `Billed monthly · Save ${yearlySave}/yr on yearly`;
      }

      if (ctaEl && refCode && signupUrl) {
        ctaEl.setAttribute("href", signupUrl);
        ctaEl.textContent = isYearly
          ? "Start with 2 months free →"
          : "Claim 1 month free →";
      }
    });
  }

  const billingParam = params.get("billing");
  const initial =
    billingParam === "yearly"
      ? "yearly"
      : billingParam === "monthly" || refCode
        ? "monthly"
        : "yearly";
  applyBilling(initial);

  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const cycle = btn.dataset.billingBtn === "monthly" ? "monthly" : "yearly";
      applyBilling(cycle);
    });
  });
})();
