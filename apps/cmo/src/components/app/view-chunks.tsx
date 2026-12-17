"use client";

import { lazyChunk } from "@sokosumi/lazy-chunk";
import dynamic from "next/dynamic";
import type { View } from "../../lib/views";

// Today and the chat stay in the app's chunk; every other page loads on its own. The page an address opens still
// renders on the server and preloads its chunk; the rest warm once the app is idle, or when the owner points at,
// touches or tabs to a link to them (`ViewLink`).
// Each `dynamic` keeps its `import()` inline, where Next reads it to preload a server-rendered page's chunk.
const calendar = lazyChunk(
  dynamic(() =>
    import("./calendar-page").then((module) => module.CalendarPage),
  ),
  () => import("./calendar-page").then((module) => module.CalendarPage),
);
const strategy = lazyChunk(
  dynamic(() =>
    import("./strategy-page").then((module) => module.StrategyPage),
  ),
  () => import("./strategy-page").then((module) => module.StrategyPage),
);
const seo = lazyChunk(
  dynamic(() => import("./seo-page").then((module) => module.SeoPage)),
  () => import("./seo-page").then((module) => module.SeoPage),
);
const newsletter = lazyChunk(
  dynamic(() =>
    import("./newsletter-page").then((module) => module.NewsletterPage),
  ),
  () => import("./newsletter-page").then((module) => module.NewsletterPage),
);
const ads = lazyChunk(
  dynamic(() => import("./ads-page").then((module) => module.AdsPage)),
  () => import("./ads-page").then((module) => module.AdsPage),
);
const budget = lazyChunk(
  dynamic(() => import("./budget-page").then((module) => module.BudgetPage)),
  () => import("./budget-page").then((module) => module.BudgetPage),
);
const pictures = lazyChunk(
  dynamic(() =>
    import("./pictures-page").then((module) => module.PicturesPage),
  ),
  () => import("./pictures-page").then((module) => module.PicturesPage),
);
const competitors = lazyChunk(
  dynamic(() =>
    import("./competitors-page").then((module) => module.CompetitorsPage),
  ),
  () => import("./competitors-page").then((module) => module.CompetitorsPage),
);
const trends = lazyChunk(
  dynamic(() => import("./trends-page").then((module) => module.TrendsPage)),
  () => import("./trends-page").then((module) => module.TrendsPage),
);
// Results, Brand Brain, Channels and Settings share one module, so one chunk.
const results = lazyChunk(
  dynamic(() => import("./pages").then((module) => module.ResultsPage)),
  () => import("./pages").then((module) => module.ResultsPage),
);
const resultsLead = lazyChunk(
  dynamic(() => import("./pages").then((module) => module.ResultsLead)),
  () => import("./pages").then((module) => module.ResultsLead),
);
const brain = lazyChunk(
  dynamic(() => import("./pages").then((module) => module.BrandBrainPage)),
  () => import("./pages").then((module) => module.BrandBrainPage),
);
const channels = lazyChunk(
  dynamic(() =>
    import("./channels-page").then((module) => module.ChannelsPage),
  ),
  () => import("./channels-page").then((module) => module.ChannelsPage),
);
const settings = lazyChunk(
  dynamic(() =>
    import("./settings-page").then((module) => module.SettingsPage),
  ),
  () => import("./settings-page").then((module) => module.SettingsPage),
);

export const CalendarPage = calendar.Component;
export const StrategyPage = strategy.Component;
export const SeoPage = seo.Component;
export const NewsletterPage = newsletter.Component;
export const AdsPage = ads.Component;
export const BudgetPage = budget.Component;
export const PicturesPage = pictures.Component;
export const CompetitorsPage = competitors.Component;
export const TrendsPage = trends.Component;
export const ResultsPage = results.Component;
export const ResultsLead = resultsLead.Component;
export const BrandBrainPage = brain.Component;
export const ChannelsPage = channels.Component;
export const SettingsPage = settings.Component;

type Chunk = {
  preload: () => Promise<void>;
  ready: () => boolean;
  reset: () => void;
};

/** The chunks each page renders; Today and the chat have none of their own. */
export const VIEW_CHUNKS = {
  today: [],
  chat: [],
  calendar: [calendar],
  strategy: [strategy],
  seo: [seo],
  newsletter: [newsletter],
  results: [results, resultsLead],
  pictures: [pictures],
  ads: [ads],
  budget: [budget],
  competitors: [competitors],
  trends: [trends],
  brain: [brain],
  channels: [channels],
  settings: [settings],
} satisfies Record<View, readonly Chunk[]>;

/** Warms a page's chunks; resolves once they are in, or once a load failed (the page then shows it). */
export function preloadView(view: View): Promise<void> {
  return Promise.all(VIEW_CHUNKS[view].map((chunk) => chunk.preload())).then(
    () => undefined,
  );
}

/** Every chunk the page needs is in, so it opens in the same pass. */
export function viewReady(view: View): boolean {
  return VIEW_CHUNKS[view].every((chunk) => chunk.ready());
}

/**
 * Handlers that warm a page's chunks when the owner reaches for a control that opens it: the pointer arriving or
 * pressing, a finger touching, keyboard focus.
 */
export function viewIntent(view: View) {
  const warm = () => void preloadView(view);
  return {
    onPointerEnter: warm,
    onPointerDown: warm,
    onTouchStart: warm,
    onFocus: warm,
  };
}

/** The pages owners open most from Today first, then the rest. */
const IDLE_ORDER: readonly View[] = [
  "calendar",
  "results",
  "strategy",
  "seo",
  "newsletter",
  "brain",
  "channels",
  "settings",
  "competitors",
  "trends",
  "pictures",
  "ads",
  "budget",
];

/** Warms every page once the app is idle, one at a time, so they don't crowd the network. */
export async function preloadViewsInTurn() {
  for (const view of IDLE_ORDER) {
    for (const chunk of VIEW_CHUNKS[view]) await chunk.preload();
  }
}
