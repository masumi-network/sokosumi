import type {
  ProjectSeoActionTask,
  ProjectSeoObservation,
} from "@sokosumi/database";
import { SEO_STATS_MAX_DAYS } from "@/lib/seo/native-statistics";
import {
  type SeoSearchOpportunity,
  searchOpportunities,
} from "@/lib/seo/search-opportunities";
import type { ProjectSeoWorkspace } from "@/schemas/project-seo.schema";
import type { NativeSeoMetrics } from "@/schemas/project-seo-native-metrics.schema";
import {
  derivedSearchOpportunity,
  type SearchDerived,
  visibleSearchOpportunities,
} from "./seo-derived-reads";

export interface SearchEvidenceSource {
  row: ProjectSeoObservation;
  data: NativeSeoMetrics;
  /** What seo-bot derived for this sync. Absent on a sync from before the bridge. */
  derived?: SearchDerived;
}

/** An opportunity a sync shows, and the ids a Task can link it by. */
interface ShownOpportunity {
  item: SeoSearchOpportunity;
  ids: string[];
}

function opportunitiesFor(
  source: SearchEvidenceSource,
  byId: ReadonlyMap<string, SearchEvidenceSource>,
): ShownOpportunity[] {
  if (source.derived)
    return visibleSearchOpportunities(
      source.derived.result,
      byId.get(source.derived.observationId)?.data.queries?.rows,
    ).map((row) => ({
      item: derivedSearchOpportunity(row),
      ids: [row.id, ...row.aliasIds],
    }));
  // Legacy: syncs from before seo-bot derived Search Console (masumi-network/seo-bot#679). Remove when no shown sync predates it.
  return searchOpportunities({
    propertyId: source.data.propertyId,
    from: source.data.from,
    to: source.data.to,
    rows: source.data.queries?.rows ?? [],
  }).map((item) => ({ item, ids: [item.id] }));
}

/** The country and device split of a sync. Discover and Google News store it under the feed keys. */
function splitOf(data: NativeSeoMetrics) {
  const countries = data.countries ?? data.feedCountries;
  const devices = data.devices ?? data.feedDevices;
  return countries || devices ? { countries, devices } : null;
}

const DAY_MS = 86_400_000;
function shiftDay(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/**
 * Search Console can report the last days of a period later. A sync's last 3
 * days count as read only where a later sync reads them again.
 */
const SEARCH_CONSOLE_OPEN_DAYS = 3;

/** The pages a sync measured. Days of syncs with different pages are different measurements. */
function pageFilter(source: SearchEvidenceSource): string {
  const aliases = source.data.trafficPageAliases ?? {};
  return JSON.stringify(
    source.data.pageUrls.map((url) => aliases[url] ?? url).sort(),
  );
}

function collectedAt(source: SearchEvidenceSource): string {
  return source.data.collectedAt ?? source.row.observedAt.toISOString();
}

/** The last day a sync can have read: its period can end after the day it was collected. */
function readEnd(source: SearchEvidenceSource): string {
  const collected = collectedAt(source).slice(0, 10);
  return source.data.to < collected ? source.data.to : collected;
}

/**
 * The daily positions of one sync, with older days from earlier syncs of the
 * same property. Per keyword and country, an earlier sync adds days only when
 * the days already read cover its last 3 days again, so no day from `from` on
 * is unread. It must have measured the same pages and end no later than this sync. The sync itself supplies each of its days. An older day comes
 * from the sync with the latest last day. At most 366 days are kept.
 */
export function mergedKeywordSeries(
  current: SearchEvidenceSource,
  sources: SearchEvidenceSource[],
): NativeSeoMetrics["keywordSeries"] {
  const series = current.data.keywordSeries;
  if (!series) return undefined;
  const floor = shiftDay(current.data.to, 1 - SEO_STATS_MAX_DAYS);
  const older = sources
    .filter(
      (source) =>
        source !== current &&
        source.data.keywordSeries &&
        source.data.propertyId === current.data.propertyId &&
        pageFilter(source) === pageFilter(current) &&
        // The days already read never cover the last days of a sync that ends later.
        source.data.to <= current.data.to,
    )
    // Of two syncs with one last day, the one collected later holds the fresher values.
    .sort(
      (a, b) =>
        readEnd(b).localeCompare(readEnd(a)) ||
        collectedAt(b).localeCompare(collectedAt(a)),
    );
  let truncated = series.truncated;
  const keywords = series.keywords.map((entry) => {
    let from = current.data.from;
    const points = [...entry.points];
    for (const source of older) {
      // Sources come latest last day first: once one ends before the read days, all later ones do.
      if (
        from <= floor ||
        readEnd(source) < shiftDay(from, SEARCH_CONSOLE_OPEN_DAYS - 1)
      )
        break;
      const match = source.data.keywordSeries?.keywords.find(
        (item) =>
          item.keyword === entry.keyword &&
          item.countryCode === entry.countryCode,
      );
      if (!match || source.data.from >= from) continue;
      const first = source.data.from < floor ? floor : source.data.from;
      points.push(
        ...match.points.filter(
          (point) => point.date >= first && point.date < from,
        ),
      );
      from = first;
      truncated ||= source.data.keywordSeries?.truncated === true;
    }
    return {
      ...entry,
      ...(from < current.data.from && { from }),
      points: points.sort((a, b) => a.date.localeCompare(b.date)),
    };
  });
  return { ...series, truncated, keywords };
}

/**
 * Query rows come from the newest compatible Search Console sync. Opportunity IDs
 * hash query and page, so a linked Task stays attached across later syncs, scopes
 * and rule changes, and the same opportunity is never offered twice. seo-bot folds
 * query variants into one opportunity; a Task linked by a variant's id stays on it.
 */
export function projectSearchEvidence(
  sources: SearchEvidenceSource[],
  actionTasks: ProjectSeoActionTask[],
  taskStatuses: Map<string, string>,
): {
  searchQueries: ProjectSeoWorkspace["searchQueries"];
  searchBreakdown: ProjectSeoWorkspace["searchBreakdown"];
  actions: ProjectSeoWorkspace["actions"];
} {
  const byId = new Map(sources.map((source) => [source.row.id, source]));
  const actions: ProjectSeoWorkspace["actions"] = [];
  const seen = new Set<string>();
  const links = actionTasks
    .filter((link) => byId.has(link.observationId))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  for (const link of links) {
    const source = byId.get(link.observationId);
    const match = source
      ? opportunitiesFor(source, byId).find((row) =>
          row.ids.includes(link.actionId),
        )
      : undefined;
    if (!source || !match || match.ids.some((id) => seen.has(id))) continue;
    const { item } = match;
    // seo-bot can name a folded opportunity after another variant in a later
    // sync: every id of it is the same work, so it is listed once.
    for (const id of match.ids) seen.add(id);
    actions.push({
      ...item,
      observationId: source.row.id,
      taskId: link.taskId,
      status:
        taskStatuses.get(link.taskId) === "COMPLETED"
          ? "implemented"
          : "task_created",
    });
  }
  const current = sources.find((source) => source.data.queries);
  // Beside query rows, the split comes from the same sync. Discover and Google
  // News sync a split but no query rows, so there the newest split stands alone.
  const split = current ?? sources.find((source) => splitOf(source.data));
  const parts = split && splitOf(split.data);
  const searchBreakdown =
    split && parts
      ? {
          observationId: split.row.id,
          propertyId: split.data.propertyId,
          from: split.data.from,
          to: split.data.to,
          observedAt:
            split.data.collectedAt ?? split.row.observedAt.toISOString(),
          ...parts,
        }
      : null;
  if (!current?.data.queries)
    return { searchQueries: null, searchBreakdown, actions };
  // A Task linked from an observation outside this scope still covers the same opportunity.
  const linkByAction = new Map<string, ProjectSeoActionTask>();
  for (const link of [...actionTasks].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  ))
    if (!linkByAction.has(link.actionId)) linkByAction.set(link.actionId, link);
  for (const { item, ids } of opportunitiesFor(current, byId)) {
    if (ids.some((id) => seen.has(id))) continue;
    const link = ids
      .map((id) => linkByAction.get(id))
      .find((found) => found !== undefined);
    actions.push({
      ...item,
      // A pending sync shows an earlier sync's result: a Task is created from that sync.
      observationId:
        link?.observationId ?? current.derived?.observationId ?? current.row.id,
      taskId: link?.taskId ?? null,
      status: !link
        ? "recommended"
        : taskStatuses.get(link.taskId) === "COMPLETED"
          ? "implemented"
          : "task_created",
    });
  }
  return {
    searchQueries: {
      observationId: current.row.id,
      propertyId: current.data.propertyId,
      from: current.data.from,
      to: current.data.to,
      timeZone: current.data.timeZone,
      observedAt:
        current.data.collectedAt ?? current.row.observedAt.toISOString(),
      rowLimit: current.data.queries.rowLimit,
      truncated: current.data.queries.truncated,
      rows: current.data.queries.rows.map((row, index) => ({
        ...row,
        id: `${current.row.id}:query:${index}`,
      })),
      keywordSeries: mergedKeywordSeries(current, sources),
      ...(current.data.searchType && { searchType: current.data.searchType }),
    },
    searchBreakdown,
    actions,
  };
}
