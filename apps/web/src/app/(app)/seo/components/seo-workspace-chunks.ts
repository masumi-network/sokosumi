import { lazyChunk } from "@sokosumi/lazy-chunk";
import dynamic from "next/dynamic";
import { SEO_TABS, type SeoTab } from "@/app/seo/seo-query";
import type { SeoDialog } from "./use-seo-workspace";

// The Agent tab is the default view and stays in the workspace chunk. The other tabs and every dialog load on their own
// chunks: a tab named in the URL still renders on the server and preloads its chunk, the rest warm once the page
// is idle, or when the reader points at a tab.
// Each `dynamic` keeps its `import()` inline, where Next reads it to preload a server-rendered view's chunk.
const traffic = lazyChunk(
  dynamic(() => import("./seo-traffic").then((module) => module.SeoTraffic)),
  () => import("./seo-traffic").then((module) => module.SeoTraffic),
);
const rankings = lazyChunk(
  dynamic(() => import("./seo-rankings").then((module) => module.SeoRankings)),
  () => import("./seo-rankings").then((module) => module.SeoRankings),
);
const competitors = lazyChunk(
  dynamic(() =>
    import("./seo-competitors-tab").then((module) => module.SeoCompetitorsTab),
  ),
  () =>
    import("./seo-competitors-tab").then((module) => module.SeoCompetitorsTab),
);
const actions = lazyChunk(
  dynamic(() => import("./seo-actions").then((module) => module.SeoActions)),
  () => import("./seo-actions").then((module) => module.SeoActions),
);
const siteHealth = lazyChunk(
  dynamic(() =>
    import("./seo-site-health-tab").then((module) => module.SeoSiteHealthTab),
  ),
  () =>
    import("./seo-site-health-tab").then((module) => module.SeoSiteHealthTab),
);
const briefDialog = lazyChunk(
  dynamic(() =>
    import("./seo-brief-dialog").then((module) => module.SeoBriefDialog),
  ),
  () => import("./seo-brief-dialog").then((module) => module.SeoBriefDialog),
);
const editDialog = lazyChunk(
  dynamic(() =>
    import("./seo-edit-dialog").then((module) => module.SeoEditDialog),
  ),
  () => import("./seo-edit-dialog").then((module) => module.SeoEditDialog),
);
const analysisDialog = lazyChunk(
  dynamic(() =>
    import("./seo-analysis-dialog").then((module) => module.SeoAnalysisDialog),
  ),
  () =>
    import("./seo-analysis-dialog").then((module) => module.SeoAnalysisDialog),
);
const pageChangeDialog = lazyChunk(
  dynamic(() =>
    import("./seo-page-change-dialog").then(
      (module) => module.SeoPageChangeDialog,
    ),
  ),
  () =>
    import("./seo-page-change-dialog").then(
      (module) => module.SeoPageChangeDialog,
    ),
);
const statisticsDialog = lazyChunk(
  dynamic(() =>
    import("./seo-statistics-dialog").then(
      (module) => module.SeoStatisticsDialog,
    ),
  ),
  () =>
    import("./seo-statistics-dialog").then(
      (module) => module.SeoStatisticsDialog,
    ),
);
const improveDialog = lazyChunk(
  dynamic(() =>
    import("./seo-improve").then((module) => module.SeoImproveDialog),
  ),
  () => import("./seo-improve").then((module) => module.SeoImproveDialog),
);
export const SeoTraffic = traffic.Component;
export const SeoRankings = rankings.Component;
export const SeoCompetitorsTab = competitors.Component;
export const SeoActions = actions.Component;
export const SeoSiteHealthTab = siteHealth.Component;
export const SeoBriefDialog = briefDialog.Component;
export const SeoEditDialog = editDialog.Component;
export const SeoAnalysisDialog = analysisDialog.Component;
export const SeoPageChangeDialog = pageChangeDialog.Component;
export const SeoStatisticsDialog = statisticsDialog.Component;
export const SeoImproveDialog = improveDialog.Component;

export const SEO_TAB_CHUNKS = {
  agent: [],
  actions: [actions],
  traffic: [traffic],
  keywords: [rankings],
  competitors: [competitors],
  health: [siteHealth],
} satisfies Record<SeoTab, { preload: () => unknown; reset: () => void }[]>;
const SEO_DIALOG_CHUNKS = [
  briefDialog,
  editDialog,
  analysisDialog,
  pageChangeDialog,
  statisticsDialog,
  improveDialog,
];

export function preloadSeoTab(tab: SeoTab) {
  for (const chunk of SEO_TAB_CHUNKS[tab]) void chunk.preload();
}

/** Idle time warms the other tabs, one chunk after another, so the warm-up never crowds the reader's first tap. */
export async function preloadSeoTabsInTurn() {
  for (const tab of SEO_TABS)
    for (const chunk of SEO_TAB_CHUNKS[tab]) await chunk.preload();
}

export const SEO_DIALOG_CHUNK: Record<
  NonNullable<SeoDialog>,
  (typeof SEO_DIALOG_CHUNKS)[number]
> = {
  brief: briefDialog,
  page: editDialog,
  scope: editDialog,
  edit_scope: editDialog,
  keyword: editDialog,
  edit_keyword: editDialog,
  competitor: editDialog,
  analysis: analysisDialog,
  monitor: analysisDialog,
  page_change: pageChangeDialog,
  statistics: statisticsDialog,
  improve: improveDialog,
};

export function isSeoEditDialog(dialog: SeoDialog) {
  return dialog !== null && SEO_DIALOG_CHUNK[dialog] === editDialog;
}

let seoDialogsPreloaded = false;
/** A reader reaching for a control may open a dialog: its chunks load then, one after another, once a page. */
async function preloadSeoDialogs() {
  if (seoDialogsPreloaded) return;
  seoDialogsPreloaded = true;
  for (const chunk of SEO_DIALOG_CHUNKS) await chunk.preload();
}

const SEO_CONTROL_SELECTOR = "button, a, [role=menuitem], [role=tab]";

/** Pointer, touch or focus on any control of the workspace (its menus too: React events cross portals). */
export function preloadOnControlIntent(event: { target: EventTarget }) {
  if (
    event.target instanceof Element &&
    event.target.closest(SEO_CONTROL_SELECTOR)
  )
    void preloadSeoDialogs();
}
