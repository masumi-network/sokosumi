import type { SeoAuditTimeline } from "@sokosumi/core-client";

export type AuditTimeline = SeoAuditTimeline;
export type AuditStep = AuditTimeline["spans"][number];

export function waterfallModel(timeline: AuditTimeline) {
  const ordered = timeline.spans.toSorted(
    (a, b) => a.startMs - b.startMs || b.endMs - a.endMs,
  );
  const start = ordered[0]?.startMs ?? 0;
  const elapsed = Math.max(0, ...ordered.map((s) => s.endMs - start));
  const scale = Math.max(1, elapsed);
  return {
    elapsed,
    rows: ordered.map((step) => ({
      step,
      offset: step.startMs - start,
      duration: step.endMs - step.startMs,
      left: ((step.startMs - start) / scale) * 100,
      width: ((step.endMs - step.startMs) / scale) * 100,
    })),
  };
}

// A handoff at the same instant is not overlap. Zero-duration markers have no interval.
export function concurrentSteps(selected: AuditStep, spans: AuditStep[]) {
  return spans.filter(
    (other) =>
      other !== selected &&
      Math.max(selected.startMs, other.startMs) <
        Math.min(selected.endMs, other.endMs),
  );
}

export const stepLabels = {
  analysis_handoff: "analysis_handoff",
  page1: "page1",
  owner_pages: "owner_pages",
  select: "select",
  wave2: "wave2",
  strategy_and_late: "strategy_and_late",
  places_exploration: "places_exploration",
  crawl_wait: "crawl_wait",
  inputs_top_niche_kind: "inputs_top_niche_kind",
  listings_business: "listings_business",
  community_wait: "community_wait",
  rivals_markets_prospects: "rivals_markets_prospects",
  topics_wait: "topics_wait",
  judge_and_late: "judge_and_late",
  start_strategy: "start_strategy",
  page_strategies: "page_strategies",
  site_console: "site_console",
  page_candidates: "page_candidates",
  site_keywords: "site_keywords",
  select_pages: "select_pages",
  exploration: "exploration",
  category: "categoryRead",
  page_speed: "page_speed",
  web_risk: "web_risk",
  shopping: "shopping",
  search_console: "search_console",
  seed_reads: "seed_reads",
  feature_reads: "feature_reads",
  seasonal: "seasonal",
  trends: "trends",
  vendor_gap: "vendor_gap",
  serp_strings: "serp_strings",
  content_brief: "content_brief",
  keyword_labels: "keyword_labels",
  finish_documents: "finish_documents",
  docs: "docs",
  landscape: "landscape",
  discovery_queue: "discoveryQueue",
  goal: "goal",
  seeds: "seeds",
  homepage_and_rank_queue: "rankingQueue",
  rank: "rank",
  category_wait: "category",
  vendor: "vendor",
  resume: "resume",
  rivals: "rivals",
  labels: "labels",
  editorial_evidence: "editorial",
  seal: "seal",
  analyze: "analyze",
  specialist_judges: "specialists",
  crawl: "crawl",
  structure: "structure",
  listings: "listings",
  business: "business",
  community_search: "community",
  feature_topics: "topics",
  markets: "markets",
  prospects: "prospects",
  speed: "speed",
  entity: "entity",
  bing: "bing",
  "business.renderPrices": "renderPrices",
  "business.fetchPrices": "fetchPrices",
  "business.askPrice": "priceLinks",
  "business.ask": "businessModel",
} as const;
