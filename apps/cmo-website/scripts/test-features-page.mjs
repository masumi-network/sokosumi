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
    open: initial.open ?? false,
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

function makeTabGroup(prefix, ids) {
  const tabs = ids.map((id, index) =>
    makeEl("button", {
      dataset: { tab: id },
      attrs: { "aria-selected": index === 0 ? "true" : "false" },
    }),
  );
  const panels = ids.map((id, index) =>
    makeEl("div", {
      id: `${prefix}-${id}`,
      dataset: { tabPanel: id },
      hidden: index === 0 ? false : "until-found",
    }),
  );
  const group = {
    querySelectorAll: (sel) => {
      if (sel === '[role="tab"][data-tab]') return tabs;
      if (sel === '[role="tabpanel"][data-tab-panel]') return panels;
      return [];
    },
  };
  return { group, tabs, panels };
}

test("features.js switches phase & capability tabs by click, arrow keys, beforematch, URL hash, and opens channel reference", () => {
  const phases = makeTabGroup("phase", [
    "first-15",
    "daily",
    "weekly",
    "anywhere",
  ]);
  const caps = makeTabGroup("cap", ["brand", "social", "autopilot", "growth"]);
  const channelDetails = makeEl("details", {
    id: "channel-reference-details",
    open: false,
  });
  const openChannelTrigger = makeEl("a");

  const replacedHashes = [];
  const windowHandlers = new Map();
  const location = { hash: "#cap-social" };

  const document = {
    querySelectorAll: (sel) => {
      if (sel === "[data-tab-group]") return [phases.group, caps.group];
      if (sel === "[data-open-channel-ref]") return [openChannelTrigger];
      return [];
    },
    getElementById: (id) =>
      id === "channel-reference-details" ? channelDetails : null,
  };

  vm.runInNewContext(featuresSource, {
    document,
    location,
    history: {
      replaceState: (_state, _title, url) => replacedHashes.push(url),
    },
    window: {
      addEventListener: (name, fn) => windowHandlers.set(name, fn),
    },
  });

  // Initial state: phases defaults to first-15; capabilities syncs from #cap-social hash
  assert.equal(phases.tabs[0].getAttribute("aria-selected"), "true");
  assert.equal(phases.panels[0].hidden, false);
  assert.equal(phases.panels[1].hidden, "until-found");

  assert.equal(caps.tabs[1].getAttribute("aria-selected"), "true");
  assert.equal(caps.panels[1].hidden, false);
  assert.equal(caps.panels[0].hidden, "until-found");

  // Click phase tab 2 ("daily") updates panel and replaces URL hash
  phases.tabs[1].click();
  assert.equal(phases.tabs[1].getAttribute("aria-selected"), "true");
  assert.equal(phases.tabs[0].getAttribute("aria-selected"), "false");
  assert.equal(phases.panels[1].hidden, false);
  assert.equal(phases.panels[0].hidden, "until-found");
  assert.equal(replacedHashes.at(-1), "#phase-daily");

  // ArrowRight moves selection and focus to phase tab 3 ("weekly")
  let prevented = false;
  phases.tabs[1].dispatch("keydown", {
    key: "ArrowRight",
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(phases.tabs[2].getAttribute("aria-selected"), "true");
  assert.equal(phases.tabs[2].isFocused, true);
  assert.equal(phases.panels[2].hidden, false);

  // Find-in-page beforematch on phase panel 4 ("anywhere") syncs tab 4
  phases.panels[3].dispatch("beforematch");
  assert.equal(phases.tabs[3].getAttribute("aria-selected"), "true");
  assert.equal(phases.panels[3].hidden, false);

  // hashchange to #cap-growth switches capability tab 4
  location.hash = "#cap-growth";
  windowHandlers.get("hashchange")?.();
  assert.equal(caps.tabs[3].getAttribute("aria-selected"), "true");
  assert.equal(caps.panels[3].hidden, false);

  // Clicking channel reference trigger opens the collapsed <details>
  assert.equal(channelDetails.open, false);
  openChannelTrigger.click();
  assert.equal(channelDetails.open, true);

  // hashchange to #channel-reference also opens <details>
  channelDetails.open = false;
  location.hash = "#channel-reference";
  windowHandlers.get("hashchange")?.();
  assert.equal(channelDetails.open, true);
});

test("/features page has valid metadata, calm progressive layout, verified flows, no Sokosumi, no em dashes, no sparkles, and no buzzwords", () => {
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

  assert.equal(
    /sokosumi/i.test(combined),
    false,
    "/features must never mention Sokosumi",
  );
  assert.equal(
    combined.includes("\u2014"),
    false,
    "/features must not contain em dashes",
  );
  assert.equal(
    combined.includes("\u2728"),
    false,
    "/features must not contain sparkles emoji",
  );
  assert.equal(
    /\b(unlock|elevate|seamless|game-changer|supercharge)\b/i.test(html),
    false,
    "/features must stay free of AI-slop buzzwords",
  );

  // Structural calm layout assertions
  assert.equal(
    html.includes("data-jump-nav"),
    false,
    "/features must not render the cluttered sticky jump bar",
  );
  assert.match(html, /class="ft-anchor-strip"/);
  assert.match(html, /data-tab-group="phases"/);
  assert.match(html, /data-tab-group="capabilities"/);
  assert.match(
    html,
    /<details class="ft-disclosure" id="channel-reference-details">/,
    "full channel reference must be collapsed by default",
  );

  assert.match(
    html,
    /rel="canonical" href="https:\/\/www\.cmo\.xyz\/features"/,
  );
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
    assert.match(
      html,
      /href="\/features"/,
      `${rel} footer must link to /features`,
    );
  }

  const sitemap = fs.readFileSync(
    path.resolve(process.cwd(), "public/sitemap.xml"),
    "utf8",
  );
  assert.match(sitemap, /https:\/\/www\.cmo\.xyz\/features/);
});
