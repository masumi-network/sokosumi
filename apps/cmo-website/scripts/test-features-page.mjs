import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { test } from "vitest";
import featuresSource from "../public/features/features.js?raw";

function makeEl(tag, initial = {}) {
  const attrs = new Map(Object.entries(initial.attrs || {}));
  const classes = new Set();
  const handlers = new Map();
  let focused = false;
  return {
    tagName: tag.toUpperCase(),
    id: initial.id || "",
    hidden: initial.hidden ?? false,
    dataset: { ...(initial.dataset || {}) },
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
    removeAttribute: (k) => attrs.delete(k),
    addEventListener: (name, fn) => handlers.set(name, fn),
    dispatch: (name, event = {}) => handlers.get(name)?.(event),
    click: () => handlers.get("click")?.(),
    focus: () => {
      focused = true;
    },
    get isFocused() {
      return focused;
    },
    scrollIntoView: () => {},
  };
}

test("features.js switches user-flow tabs by click, arrow keys, beforematch, and runs scrollspy fallback", () => {
  const flowIds = ["first-15", "daily", "weekly", "anywhere"];
  const tabs = flowIds.map((id, index) =>
    makeEl("button", {
      dataset: { flowTab: id },
      attrs: { "aria-selected": index === 0 ? "true" : "false" },
    }),
  );
  const panels = flowIds.map((id, index) =>
    makeEl("div", {
      dataset: { flowPanel: id },
      hidden: index === 0 ? false : "until-found",
    }),
  );

  const sectionIds = ["user-flows", "guardrails", "brand-strategy"];
  const sections = new Map(sectionIds.map((id) => [id, makeEl("section", { id })]));
  const jumpLinks = sectionIds.map((id) =>
    makeEl("a", { attrs: { href: `#${id}` } }),
  );
  const jumpNav = {
    querySelectorAll: (sel) => (sel === 'a[href^="#"]' ? jumpLinks : []),
    querySelector: () => null,
  };

  let observerCallback = null;
  class FakeIntersectionObserver {
    constructor(cb) {
      observerCallback = cb;
    }
    observe() {}
  }

  const document = {
    querySelector: (sel) => {
      if (sel === "[data-flow-tablist]") return {};
      if (sel === "[data-jump-nav]") return jumpNav;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === "[data-flow-tab]") return tabs;
      if (sel === "[data-flow-panel]") return panels;
      return [];
    },
    getElementById: (id) => sections.get(id) || null,
    addEventListener: () => {},
  };

  vm.runInNewContext(featuresSource, {
    document,
    CSS: { supports: () => false },
    IntersectionObserver: FakeIntersectionObserver,
  });

  // Initial state: Flow 1 active, others hidden="until-found"
  assert.equal(tabs[0].getAttribute("aria-selected"), "true");
  assert.equal(panels[0].hidden, false);
  assert.equal(panels[1].hidden, "until-found");

  // Click tab 2 ("daily")
  tabs[1].click();
  assert.equal(tabs[1].getAttribute("aria-selected"), "true");
  assert.equal(tabs[0].getAttribute("aria-selected"), "false");
  assert.equal(panels[1].hidden, false);
  assert.equal(panels[0].hidden, "until-found");

  // ArrowRight moves selection and focus to tab 3 ("weekly")
  let prevented = false;
  tabs[1].dispatch("keydown", {
    key: "ArrowRight",
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(tabs[2].getAttribute("aria-selected"), "true");
  assert.equal(tabs[2].isFocused, true);
  assert.equal(panels[2].hidden, false);

  // Find-in-page beforematch on panel 4 ("anywhere") syncs tab 4
  panels[3].dispatch("beforematch");
  assert.equal(tabs[3].getAttribute("aria-selected"), "true");
  assert.equal(panels[3].hidden, false);

  // Scrollspy fallback marks intersecting section link active
  observerCallback([{ isIntersecting: true, target: sections.get("guardrails") }]);
  assert.equal(jumpLinks[1].classList.contains("target-current"), true);
  assert.equal(jumpLinks[1].getAttribute("aria-current"), "true");
  assert.equal(jumpLinks[0].classList.contains("target-current"), false);
});

test("/features page has valid metadata, verified flows, no Sokosumi, no em dashes, no sparkles, and no buzzwords", () => {
  const html = fs.readFileSync(
    path.resolve(process.cwd(), "public/features/index.html"),
    "utf8",
  );
  const css = fs.readFileSync(
    path.resolve(process.cwd(), "public/features/features.css"),
    "utf8",
  );
  const js = fs.readFileSync(
    path.resolve(process.cwd(), "public/features/features.js"),
    "utf8",
  );
  const combined = `${html}\n${css}\n${js}`;

  assert.equal(/sokosumi/i.test(combined), false, "/features must never mention Sokosumi");
  assert.equal(combined.includes("\u2014"), false, "/features must not contain em dashes");
  assert.equal(combined.includes("\u2728"), false, "/features must not contain sparkles emoji");
  assert.equal(/\b(unlock|elevate|seamless|game-changer|supercharge)\b/i.test(html), false, "/features must stay free of AI-slop buzzwords");

  assert.match(html, /rel="canonical" href="https:\/\/www\.cmo\.xyz\/features"/);
  assert.match(html, /href="\/home\.css"/);
  assert.match(html, /href="\/features\/features\.css"/);
  assert.match(html, /src="\/features\/features\.js"/);
  assert.match(html, /data-gtm="GTM-PH85H6XS"/);
  assert.match(html, /<noscript>/);

  // Grounded product flows and capabilities
  for (const expected of [
    /Brand Brain/,
    /rolling 7-day/i,
    /Every day on autopilot/,
    /NEWS:/,
    /BREAKING:/,
    /Meme Composer/,
    /Trend Radar/,
    /Marketing Council/,
    /Google Search Ads/,
    /Meta Ads/,
    /Email Newsletter/,
    /Email Cuso/,
    /https:\/\/mcp\.cmo\.xyz/,
    /Sumico, Inc\./,
  ]) {
    assert.match(html, expected);
  }
});

test("primary marketing pages and sitemap wire /features cleanly", () => {
  for (const rel of [
    "public/index.html",
    "public/pricing/index.html",
    "public/cli/index.html",
    "public/features/index.html",
  ]) {
    const html = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
    assert.match(html, /href="\/features"/, `${rel} must link to /features`);
    assert.match(html, /href="\/cli"/, `${rel} must link to /cli`);
    assert.match(html, /href="\/pricing"/, `${rel} must link to /pricing`);
  }

  for (const rel of ["public/waitlist/index.html", "public/invite/index.html"]) {
    const html = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
    assert.match(html, /href="\/features"/, `${rel} footer must link to /features`);
  }

  const sitemap = fs.readFileSync(
    path.resolve(process.cwd(), "public/sitemap.xml"),
    "utf8",
  );
  assert.match(sitemap, /https:\/\/www\.cmo\.xyz\/features/);
});
