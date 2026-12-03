"use client";

import { lazyChunk } from "@sokosumi/lazy-chunk";
import dynamic from "next/dynamic";
import type { View } from "../../lib/views";

// Today and the chat stay in the app's chunk; every other page loads on its own. The page an address opens still
// renders on the server and preloads its chunk; the rest warm once the app is idle, or when the owner points at,
// touches or tabs to a link to them (`ViewLink`).
// Each `dynamic` keeps its `import()` inline, where Next reads it to preload a server-rendered page's chunk.
const loadCalendar = () =>
  import("./calendar-page").then((module) => module.CalendarPage);
const calendar = lazyChunk(
  dynamic(() =>
    import("./calendar-page").then((module) => module.CalendarPage),
  ),
  loadCalendar,
);
const loadStrategy = () =>
  import("./strategy-page").then((module) => module.StrategyPage);
const strategy = lazyChunk(
  dynamic(() =>
    import("./strategy-page").then((module) => module.StrategyPage),
  ),
  loadStrategy,
);
const loadSeo = () => import("./seo-page").then((module) => module.SeoPage);
const seo = lazyChunk(
  dynamic(() => import("./seo-page").then((module) => module.SeoPage)),
  loadSeo,
);
const loadPictures = () =>
  import("./pictures-page").then((module) => module.PicturesPage);
const pictures = lazyChunk(
  dynamic(() =>
    import("./pictures-page").then((module) => module.PicturesPage),
  ),
  loadPictures,
);
const loadCompetitors = () =>
  import("./competitors-page").then((module) => module.CompetitorsPage);
const competitors = lazyChunk(
  dynamic(() =>
    import("./competitors-page").then((module) => module.CompetitorsPage),
  ),
  loadCompetitors,
);
const loadTrends = () =>
  import("./trends-page").then((module) => module.TrendsPage);
const trends = lazyChunk(
  dynamic(() => import("./trends-page").then((module) => module.TrendsPage)),
  loadTrends,
);
// Results, Brand Brain, Channels and Settings share one module, so one chunk.
const loadResults = () =>
  import("./pages").then((module) => module.ResultsPage);
const results = lazyChunk(
  dynamic(() => import("./pages").then((module) => module.ResultsPage)),
  loadResults,
);
const loadResultsLead = () =>
  import("./pages").then((module) => module.ResultsLead);
const resultsLead = lazyChunk(
  dynamic(() => import("./pages").then((module) => module.ResultsLead)),
  loadResultsLead,
);
const loadBrain = () =>
  import("./pages").then((module) => module.BrandBrainPage);
const brain = lazyChunk(
  dynamic(() => import("./pages").then((module) => module.BrandBrainPage)),
  loadBrain,
);
const loadChannels = () =>
  import("./pages").then((module) => module.ChannelsPage);
const channels = lazyChunk(
  dynamic(() => import("./pages").then((module) => module.ChannelsPage)),
  loadChannels,
);
const loadSettings = () =>
  import("./pages").then((module) => module.SettingsPage);
const settings = lazyChunk(
  dynamic(() => import("./pages").then((module) => module.SettingsPage)),
  loadSettings,
);

export const CalendarPage = calendar.Component;
export const StrategyPage = strategy.Component;
export const SeoPage = seo.Component;
export const PicturesPage = pictures.Component;
export const CompetitorsPage = competitors.Component;
export const TrendsPage = trends.Component;
export const ResultsPage = results.Component;
export const ResultsLead = resultsLead.Component;
export const BrandBrainPage = brain.Component;
export const ChannelsPage = channels.Component;
export const SettingsPage = settings.Component;

type Chunk = { preload: () => Promise<void>; reset: () => void };

/** The chunks each page renders; Today and the chat have none of their own. */
export const VIEW_CHUNKS = {
  today: [],
  chat: [],
  calendar: [calendar],
  strategy: [strategy],
  seo: [seo],
  results: [results, resultsLead],
  pictures: [pictures],
  competitors: [competitors],
  trends: [trends],
  brain: [brain],
  channels: [channels],
  settings: [settings],
} satisfies Record<View, readonly Chunk[]>;

/** Warms a page's chunks when the owner reaches for a link to it. */
export function preloadView(view: View) {
  for (const chunk of VIEW_CHUNKS[view]) void chunk.preload();
}

/** The pages owners open most from Today first, then the rest. */
const IDLE_ORDER: readonly View[] = [
  "calendar",
  "results",
  "strategy",
  "seo",
  "brain",
  "channels",
  "settings",
  "competitors",
  "trends",
  "pictures",
];

/** Warms every page once the app is idle, one at a time, so they don't crowd the network. */
export async function preloadViewsInTurn() {
  for (const view of IDLE_ORDER) {
    for (const chunk of VIEW_CHUNKS[view]) await chunk.preload();
  }
}
