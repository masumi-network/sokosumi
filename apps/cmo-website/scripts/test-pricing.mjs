import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "vitest";
import pricingSource from "../public/pricing.js?raw";

const pricingPage = readFileSync(new URL("../public/pricing/index.html", import.meta.url), "utf8");

test("prices individual Muse generations, including versions and slides", () => {
  assert.match(pricingPage, /1 credit per Muse image/);
  assert.match(pricingPage, /Each counts separately\. Other models cost more\./);
});

test("shows identical channel icons across all 3 tiers and updated volume counts without misleading feature gates", () => {
  const networkBlocks = [
    ...pricingPage.matchAll(/<div class="pr-card__networks"[^>]*>([\s\S]*?)<\/div>/g),
  ].map((match) =>
    [...match[1].matchAll(/title="([^"]+)"/g)].map((icon) => icon[1]),
  );
  assert.equal(networkBlocks.length, 3);
  assert.deepEqual(networkBlocks[0], networkBlocks[1]);
  assert.deepEqual(networkBlocks[1], networkBlocks[2]);
  assert.equal(networkBlocks[0].length, 8);
  assert.match(pricingPage, /~210 posts\/mo on 6 networks/);
  assert.match(pricingPage, /~320 posts\/mo on 6 networks/);
  assert.match(pricingPage, /All 528 posts\/mo on 6 networks/);
  assert.match(pricingPage, /1 commercial video \/ week/);
  assert.match(pricingPage, /10 short videos \/ week/);
  assert.match(pricingPage, /2 commercial videos \/ week/);
  assert.match(pricingPage, /16 short videos \/ week/);
  assert.match(pricingPage, /3 commercial videos \/ week/);
  assert.match(pricingPage, /28 short videos \/ week/);
});

test("each tier ends with the Alexa review bonus below its signup link", () => {
  const [intro, ...plans] = pricingPage.split("data-plan-card");
  assert.doesNotMatch(intro, /Alexa-In-The-Loop/);
  assert.equal(plans.length, 3);
  for (const plan of plans) {
    const cta = plan.indexOf("pr-card__cta");
    const bonus = plan.indexOf("pr-card__bonus");
    assert(cta > 0 && bonus > cta);
    assert.doesNotMatch(plan.slice(0, bonus), /Alexa-In-The-Loop/);
    assert.match(plan.slice(bonus, plan.indexOf("</li>", bonus)), /Alexa-In-The-Loop.*Bonus/s);
  }
});

function makeEl(tag, initial = {}) {
  const attrs = new Map();
  const classes = new Set();
  const handlers = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    hidden: Boolean(initial.hidden),
    dataset: { ...(initial.dataset || {}) },
    children: [],
    textContent: initial.textContent || "",
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (name, force) =>
        force === undefined
          ? classes.has(name)
            ? classes.delete(name)
            : classes.add(name)
          : force
            ? classes.add(name)
            : classes.delete(name),
      contains: (name) => classes.has(name),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    addEventListener: (name, fn) => handlers.set(name, fn),
    click: () => handlers.get("click")?.(),
    append(...nodes) {
      for (const node of nodes) {
        this.textContent +=
          typeof node === "string" ? node : node.textContent || "";
      }
    },
  };
  return el;
}

function runPricingHarness({
  search = "",
  cookie = "",
  hostname = "www.cmo.xyz",
  protocol = "https:",
} = {}) {
  const yearlyBtn = makeEl("button", { dataset: { billingBtn: "yearly" } });
  const monthlyBtn = makeEl("button", { dataset: { billingBtn: "monthly" } });
  const refBanner = makeEl("div", { hidden: true });
  const refCopy = makeEl("span");
  const monthlyVipBadge = makeEl("span", { hidden: true });
  const closingTitle = makeEl("h2", { textContent: "Get early access to CMO.XYZ" });
  const closingSub = makeEl("p", { textContent: "Waitlist copy" });
  const closingWaitlist = makeEl("div", { hidden: false });
  const closingRefWrap = makeEl("div", { hidden: true });
  const closingRefCta = makeEl("a");

  const makeCard = (dataset) => {
    const priceEl = makeEl("span");
    const strikeEl = makeEl("span");
    const unitEl = makeEl("span");
    const noteEl = makeEl("p");
    const ctaEl = makeEl("a", { textContent: "Join the waitlist" });
    ctaEl.setAttribute("href", "/#waitlist");

    const card = makeEl("li", { dataset });
    card.querySelector = (sel) => {
      if (sel === "[data-plan-price]") return priceEl;
      if (sel === "[data-plan-strike]") return strikeEl;
      if (sel === "[data-plan-unit]") return unitEl;
      if (sel === "[data-plan-note]") return noteEl;
      if (sel === ".pr-card__cta") return ctaEl;
      return null;
    };
    return { card, priceEl, strikeEl, unitEl, noteEl, ctaEl };
  };

  const starter = makeCard({
    monthlyPrice: "$200",
    yearlyEquiv: "$167",
    yearlyTotal: "$2,000",
    yearlySave: "$400",
  });
  const growth = makeCard({
    monthlyPrice: "$500",
    yearlyEquiv: "$417",
    yearlyTotal: "$5,000",
    yearlySave: "$1,000",
  });

  const cookieWrites = [];
  let cookieJar = cookie;
  const document = {
    get cookie() {
      return cookieJar;
    },
    set cookie(val) {
      cookieWrites.push(val);
      cookieJar = val;
    },
    createElement: (tag) => makeEl(tag),
    querySelectorAll: (sel) => {
      if (sel === "[data-billing-btn]") return [yearlyBtn, monthlyBtn];
      if (sel === "[data-plan-card]") return [starter.card, growth.card];
      return [];
    },
    querySelector: (sel) => {
      switch (sel) {
        case "[data-ref-banner]":
          return refBanner;
        case "[data-ref-copy]":
          return refCopy;
        case "[data-monthly-vip-badge]":
          return monthlyVipBadge;
        case "[data-closing-title]":
          return closingTitle;
        case "[data-closing-sub]":
          return closingSub;
        case "[data-closing-waitlist]":
          return closingWaitlist;
        case "[data-closing-ref]":
          return closingRefWrap;
        case "[data-closing-ref-cta]":
          return closingRefCta;
        default:
          return null;
      }
    },
  };

  const window = {
    location: { search, hostname, protocol },
  };

  vm.runInNewContext(pricingSource, {
    window,
    document,
    URLSearchParams,
  });

  return {
    yearlyBtn,
    monthlyBtn,
    refBanner,
    refCopy,
    monthlyVipBadge,
    closingTitle,
    closingSub,
    closingWaitlist,
    closingRefWrap,
    closingRefCta,
    starter,
    growth,
    cookieWrites,
  };
}

test("defaults to yearly pricing with no referral banner when ?ref is absent", () => {
  const h = runPricingHarness();
  assert.equal(h.yearlyBtn.getAttribute("aria-pressed"), "true");
  assert.equal(h.monthlyBtn.getAttribute("aria-pressed"), "false");
  assert.equal(h.refBanner.hidden, true);
  assert.equal(h.monthlyVipBadge.hidden, true);
  assert.equal(h.starter.priceEl.textContent, "$167");
  assert.equal(h.starter.unitEl.textContent, "/mo");
  assert.equal(h.starter.strikeEl.textContent, "$200");
  assert.equal(h.starter.ctaEl.getAttribute("href"), "/#waitlist");
  assert.equal(h.starter.ctaEl.textContent, "Join the waitlist");
  assert.equal(h.closingWaitlist.hidden, false);
  assert.equal(h.closingRefWrap.hidden, true);
  assert.equal(h.cookieWrites.length, 0);
});

test("shows immediate $0 first month pricing, persists cmo_ref cookie, and points CTAs to signup for ?ref links", () => {
  const h = runPricingHarness({ search: "?ref=cmo_friend42" });

  assert.equal(h.monthlyBtn.getAttribute("aria-pressed"), "true");
  assert.equal(h.yearlyBtn.getAttribute("aria-pressed"), "false");
  assert.equal(h.refBanner.hidden, false);
  assert.equal(h.monthlyVipBadge.hidden, false);
  assert.match(h.refCopy.textContent, /First month \$0/i);

  assert.equal(h.starter.priceEl.textContent, "$0");
  assert.equal(h.starter.unitEl.textContent, "first month");
  assert.equal(h.starter.unitEl.classList.contains("pr-card__unit--vip"), true);
  assert.equal(h.starter.strikeEl.textContent, "$200/mo");
  assert.equal(h.starter.strikeEl.hidden, false);
  assert.equal(
    h.starter.noteEl.textContent,
    "Then $200/moAuto-renews monthly · Cancel anytime",
  );
  assert.equal(
    h.starter.ctaEl.getAttribute("href"),
    "https://app.cmo.xyz/signup?ref=cmo_friend42",
  );
  assert.equal(h.starter.ctaEl.textContent, "Claim 1 month free →");

  assert.equal(h.closingWaitlist.hidden, true);
  assert.equal(h.closingRefWrap.hidden, false);
  assert.equal(
    h.closingRefCta.getAttribute("href"),
    "https://app.cmo.xyz/signup?ref=cmo_friend42",
  );

  assert.equal(h.cookieWrites.length, 1);
  assert.match(h.cookieWrites[0], /^cmo_ref=cmo_friend42;/);
  assert.match(h.cookieWrites[0], /Domain=\.cmo\.xyz/);
  assert.match(h.cookieWrites[0], /Secure/);

  // Switching to Yearly keeps $0 first month + 2 + 1 months free
  h.yearlyBtn.click();
  assert.equal(h.yearlyBtn.getAttribute("aria-pressed"), "true");
  assert.equal(h.starter.priceEl.textContent, "$0");
  assert.equal(h.starter.unitEl.textContent, "first month");
  assert.equal(h.starter.unitEl.classList.contains("pr-card__unit--vip"), true);
  assert.equal(
    h.starter.noteEl.textContent,
    "Then $2,000/yr ($167/mo)2 + 1 months free · Auto-renews, cancel anytime",
  );
  assert.equal(
    h.starter.ctaEl.getAttribute("href"),
    "https://app.cmo.xyz/signup?ref=cmo_friend42",
  );
  assert.equal(h.starter.ctaEl.textContent, "Claim 2 + 1 months free →");
  assert.match(h.refCopy.textContent, /2 months free on yearly/i);
});

test("reads existing cmo_ref cookie when returning to /pricing and rejects malformed ?ref values", () => {
  const fromCookie = runPricingHarness({ cookie: "other=1; cmo_ref=cmo_saved99" });
  assert.equal(fromCookie.monthlyBtn.getAttribute("aria-pressed"), "true");
  assert.equal(fromCookie.growth.priceEl.textContent, "$0");
  assert.equal(
    fromCookie.growth.ctaEl.getAttribute("href"),
    "https://app.cmo.xyz/signup?ref=cmo_saved99",
  );
  assert.equal(fromCookie.cookieWrites.length, 0);

  const invalid = runPricingHarness({ search: "?ref=../bad<script>" });
  assert.equal(invalid.refBanner.hidden, true);
  assert.equal(invalid.yearlyBtn.getAttribute("aria-pressed"), "true");
  assert.equal(invalid.starter.ctaEl.getAttribute("href"), "/#waitlist");
  assert.equal(invalid.cookieWrites.length, 0);
});
