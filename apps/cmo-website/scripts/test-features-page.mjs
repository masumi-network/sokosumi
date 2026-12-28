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

function assertActiveTab(tabs, panels, activeIndex) {
  tabs.forEach((tab, idx) => {
    const selected = idx === activeIndex;
    assert.equal(tab.getAttribute("aria-selected"), selected ? "true" : "false");
    assert.equal(tab.getAttribute("tabindex"), selected ? "0" : "-1");
  });
  panels.forEach((panel, idx) => {
    assert.equal(panel.hidden, idx === activeIndex ? false : "until-found");
  });
}

test("features.js switches phase & capability tabs by click, arrow/Home/End/wrap keys, beforematch, URL hash, and opens channel reference", () => {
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
  assertActiveTab(phases.tabs, phases.panels, 0);
  assertActiveTab(caps.tabs, caps.panels, 1);

  // Click phase tab 2 ("daily") updates panel, tabindex, and URL hash
  phases.tabs[1].click();
  assertActiveTab(phases.tabs, phases.panels, 1);
  assert.equal(replacedHashes.at(-1), "#phase-daily");

  // ArrowRight moves selection and focus to tab 3 ("weekly")
  const dispatchKey = (el, key) => {
    let prevented = false;
    el.dispatch("keydown", {
      key,
      preventDefault: () => {
        prevented = true;
      },
    });
    return prevented;
  };

  assert.equal(dispatchKey(phases.tabs[1], "ArrowRight"), true);
  assertActiveTab(phases.tabs, phases.panels, 2);
  assert.equal(phases.tabs[2].isFocused, true);

  // End jumps to last tab ("anywhere")
  assert.equal(dispatchKey(phases.tabs[2], "End"), true);
  assertActiveTab(phases.tabs, phases.panels, 3);
  assert.equal(phases.tabs[3].isFocused, true);

  // ArrowRight wraps from last tab back to first tab ("first-15")
  assert.equal(dispatchKey(phases.tabs[3], "ArrowRight"), true);
  assertActiveTab(phases.tabs, phases.panels, 0);
  assert.equal(phases.tabs[0].isFocused, true);

  // ArrowLeft wraps from first tab to last tab ("anywhere")
  assert.equal(dispatchKey(phases.tabs[0], "ArrowLeft"), true);
  assertActiveTab(phases.tabs, phases.panels, 3);

  // ArrowLeft moves from last tab to tab 3 ("weekly")
  assert.equal(dispatchKey(phases.tabs[3], "ArrowLeft"), true);
  assertActiveTab(phases.tabs, phases.panels, 2);

  // Home jumps to first tab ("first-15")
  assert.equal(dispatchKey(phases.tabs[2], "Home"), true);
  assertActiveTab(phases.tabs, phases.panels, 0);

  // Find-in-page beforematch on phase panel 4 ("anywhere") syncs tab 4 and tabindex
  phases.panels[3].dispatch("beforematch");
  assertActiveTab(phases.tabs, phases.panels, 3);

  // hashchange to #cap-growth switches capability tab 4
  location.hash = "#cap-growth";
  windowHandlers.get("hashchange")?.();
  assertActiveTab(caps.tabs, caps.panels, 3);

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

test("/features page has valid metadata, ARIA wiring, guarded CSS scroll animations, no Sokosumi, no dashes, no sparkles, and no buzzwords", () => {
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
    combined.includes("\u2013"),
    false,
    "/features must not contain en dashes",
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
  assert.equal(
    /\bCore\b/.test(html),
    false,
    "/features must not expose internal service name Core in user-facing copy",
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
    /Join the waitlist/,
    "/features pre-launch CTAs must use Join the waitlist",
  );

  // Every <button role="tab"> must pair aria-controls <-> panel id and aria-labelledby <-> tab id
  const tabMatches = [
    ...html.matchAll(
      /<button\b[^>]*role="tab"[^>]*id="([^"]+)"[^>]*aria-controls="([^"]+)"[^>]*>/g,
    ),
  ];
  const panelMatches = [
    ...html.matchAll(
      /<div\b[^>]*role="tabpanel"[^>]*id="([^"]+)"[^>]*aria-labelledby="([^"]+)"[^>]*>/g,
    ),
  ];
  assert.equal(tabMatches.length, 8, "expected 8 tabs with id and aria-controls");
  assert.equal(
    panelMatches.length,
    8,
    "expected 8 tabpanels with id and aria-labelledby",
  );

  const panelById = new Map(
    panelMatches.map(([, panelId, labelledBy]) => [panelId, labelledBy]),
  );
  for (const [, tabId, controlsId] of tabMatches) {
    assert.equal(
      panelById.get(controlsId),
      tabId,
      `tab #${tabId} aria-controls="${controlsId}" must match panel aria-labelledby`,
    );
  }

  // No heading tags inside <summary>
  const summaryBlocks = [...html.matchAll(/<summary\b[^>]*>([\s\S]*?)<\/summary>/g)];
  assert.ok(summaryBlocks.length >= 1, "expected at least one <summary>");
  for (const [, inner] of summaryBlocks) {
    assert.equal(
      /<h[1-6]\b/i.test(inner),
      false,
      "<summary> must not contain heading tags",
    );
  }

  // Channel-reference Instagram icon must use its own self-contained gradient (not #ig-ft in hidden panel)
  assert.match(html, /id="ig-ft-ref"/);
  assert.match(html, /fill="url\(#ig-ft-ref\)"/);

  // Scroll-driven fade animation on .ft-tabs must be guarded behind @supports (animation-timeline: ...)
  assert.match(
    css,
    /@supports\s*\(\s*animation-timeline:\s*scroll\(self inline\)\s*\)\s*\{[\s\S]*?\.ft-tabs\s*\{[\s\S]*?animation-timeline:\s*scroll\(self inline\)/,
    ".ft-tabs scroll-driven mask/animation must be guarded with @supports (animation-timeline: scroll(self inline))",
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
    /Meta Ad Library/,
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
