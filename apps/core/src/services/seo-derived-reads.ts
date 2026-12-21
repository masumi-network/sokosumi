import { z } from "@hono/zod-openapi";
import type { Prisma, ProjectSeoObservation } from "@sokosumi/database";
import { domainNames, searchQueryIntent } from "@sokosumi/utils";
import prisma from "@/lib/db/prisma";
import {
  adaptSearchOpportunity,
  type SeoSearchOpportunity,
} from "@/lib/seo/search-opportunities";
import { intentPriority } from "@/lib/seo/search-query-intent";
import {
  INDEX_INSPECTION_FEED,
  SEARCH_CONSOLE_FEED,
  type SeoDerivedIndexInput,
  type SeoDerivedIndexResult,
  type SeoDerivedOpportunity,
  type SeoDerivedSearchConsoleResult,
  type SeoDerivedSiteEvidenceInput,
  type SeoDerivedSiteEvidenceResult,
  SITE_EVIDENCE_FEED,
  seoDerivedIndexInputSchema,
  seoDerivedIndexResultSchema,
  seoDerivedSearchConsoleResultSchema,
  seoDerivedSiteEvidenceInputSchema,
  seoDerivedSiteEvidenceResultSchema,
} from "@/schemas/seo-derived.schema";

/**
 * What the reads of one Search Console sync show from seo-bot. `observationId`
 * is the sync whose stored result it is: the sync itself, or the newest earlier
 * sync of the same view while its own derivation is pending or failed. `result`
 * is null when no result is there to show yet. A sync without an entry has no
 * derivation row: it is from before the bridge, and reads compute it the old way.
 */
export interface SearchDerived {
  observationId: string;
  result: SeoDerivedSearchConsoleResult | null;
}
export type SearchDerivations = ReadonlyMap<string, SearchDerived>;
/** seo-bot's assessment of a sync's URL Inspections and what it read, by sync id. */
export type IndexDerivations = ReadonlyMap<
  string,
  { input: SeoDerivedIndexInput; result: SeoDerivedIndexResult }
>;
/** seo-bot's status of each site evidence target and what it read, by evidence id. */
export type SiteEvidenceDerivations = ReadonlyMap<
  string,
  { input: SeoDerivedSiteEvidenceInput; result: SeoDerivedSiteEvidenceResult }
>;
/**
 * The workspace projection's input: the derivations of the observations it
 * projects. An observation without an entry is read the old way.
 */
export interface SeoDerivationsInput {
  searchDerivations?: SearchDerivations;
  indexDerivations?: IndexDerivations;
  siteEvidenceDerivations?: SiteEvidenceDerivations;
}

/** The fields that make two syncs one view: an earlier result stands in only for the same property, type and pages. */
const viewSchema = z.looseObject({
  provider: z.literal("search_console"),
  propertyId: z.string(),
  searchType: z.string().optional(),
  pageUrls: z.array(z.string()),
});

function viewOf(payload: Prisma.JsonValue) {
  const view = viewSchema.safeParse(payload);
  return view.success
    ? JSON.stringify([
        view.data.propertyId,
        view.data.searchType ?? "web",
        [...view.data.pageUrls].sort(),
      ])
    : null;
}

const storedResult = (value: Prisma.JsonValue | null) =>
  seoDerivedSearchConsoleResultSchema.safeParse(value).data ?? null;

/**
 * The stored derivations of these syncs. One indexed read; never calls seo-bot.
 * While a derivation is pending, its sync shows the newest earlier result of
 * the same view among these syncs.
 */
export async function loadSearchDerivations(
  observations: ReadonlyArray<
    Pick<ProjectSeoObservation, "id" | "source" | "payload" | "observedAt">
  >,
  client: Pick<Prisma.TransactionClient, "projectSeoDerivation"> = prisma,
): Promise<SearchDerivations> {
  const syncs = observations
    .filter((row) => row.source === "search_console")
    .sort((a, b) => b.observedAt.getTime() - a.observedAt.getTime());
  const out = new Map<string, SearchDerived>();
  if (!syncs.length) return out;
  const rows = await client.projectSeoDerivation.findMany({
    where: {
      feed: SEARCH_CONSOLE_FEED,
      observationId: { in: syncs.map((row) => row.id) },
    },
    select: { observationId: true, result: true },
  });
  const stored = new Map(
    rows.map((row) => [row.observationId, storedResult(row.result)]),
  );
  syncs.forEach((sync, index) => {
    if (!stored.has(sync.id)) return;
    const own = stored.get(sync.id);
    if (own) {
      out.set(sync.id, { observationId: sync.id, result: own });
      return;
    }
    const view = viewOf(sync.payload);
    const earlier = syncs
      .slice(index + 1)
      .find(
        (row) =>
          stored.get(row.id) && view !== null && viewOf(row.payload) === view,
      );
    out.set(
      sync.id,
      earlier
        ? { observationId: earlier.id, result: stored.get(earlier.id) ?? null }
        : { observationId: sync.id, result: null },
    );
  });
  return out;
}

/**
 * The stored derivations of the workspace's observations, in two indexed reads;
 * never calls seo-bot. An index or site evidence result shows only while it
 * answers the stored input: a derivation queued again reads the old way until
 * its new result comes, and the projections compare the input it read with
 * what they read now.
 */
export async function loadSeoDerivations(
  observations: ReadonlyArray<
    Pick<ProjectSeoObservation, "id" | "source" | "payload" | "observedAt">
  >,
  client: Pick<Prisma.TransactionClient, "projectSeoDerivation"> = prisma,
): Promise<Required<SeoDerivationsInput>> {
  const ids = observations.map((row) => row.id);
  const [searchDerivations, rows] = await Promise.all([
    loadSearchDerivations(observations, client),
    ids.length
      ? client.projectSeoDerivation.findMany({
          where: {
            feed: { in: [INDEX_INSPECTION_FEED, SITE_EVIDENCE_FEED] },
            state: "derived",
            observationId: { in: ids },
          },
          select: {
            observationId: true,
            feed: true,
            input: true,
            result: true,
          },
        })
      : [],
  ]);
  const indexDerivations = new Map<
    string,
    { input: SeoDerivedIndexInput; result: SeoDerivedIndexResult }
  >();
  const siteEvidenceDerivations = new Map<
    string,
    { input: SeoDerivedSiteEvidenceInput; result: SeoDerivedSiteEvidenceResult }
  >();
  for (const row of rows) {
    if (row.feed === INDEX_INSPECTION_FEED) {
      const input = seoDerivedIndexInputSchema.safeParse(row.input).data;
      const result = seoDerivedIndexResultSchema.safeParse(row.result).data;
      if (input && result)
        indexDerivations.set(row.observationId, { input, result });
    } else {
      const input = seoDerivedSiteEvidenceInputSchema.safeParse(row.input).data;
      const result = seoDerivedSiteEvidenceResultSchema.safeParse(
        row.result,
      ).data;
      if (input && result)
        siteEvidenceDerivations.set(row.observationId, { input, result });
    }
  }
  return { searchDerivations, indexDerivations, siteEvidenceDerivations };
}

/** Old results may predate intent checks. Never replace a newer worker's rules or rerun eligibility. */
export function visibleSearchOpportunities(
  result: SeoDerivedSearchConsoleResult | null,
  rows: readonly { query: string }[] = [],
) {
  if (!result) return [];
  if (result.rulesVersion >= 2) return result.opportunities;
  const domains = domainNames(
    [...rows, ...result.opportunities].map((row) => row.query),
  );
  return result.opportunities
    .map((item) => ({ item, intent: searchQueryIntent(item.query, domains) }))
    .sort((a, b) => intentPriority(b.intent) - intentPriority(a.intent))
    .flatMap(({ item, intent }) => {
      const shown = adaptSearchOpportunity(item, item, item.position, intent);
      return shown ? [shown] : [];
    });
}

/** A stored opportunity in the workspace Action shape. */
export function derivedSearchOpportunity(
  item: SeoDerivedOpportunity,
): SeoSearchOpportunity {
  return {
    id: item.id,
    kind: "opportunity",
    pageUrl: item.pageUrl,
    findingIds: [],
    title: item.title,
    why: item.why,
    effort: item.effort,
    expectedEffect: item.expectedEffect,
    edit: null,
    evidence: item.evidence,
  };
}

/** A Task links an opportunity by its id, or by the id of a query variant seo-bot folded into it. */
export const matchesDerivedOpportunity = (
  item: SeoDerivedOpportunity,
  actionId: string,
) => item.id === actionId || item.aliasIds.includes(actionId);

/**
 * The stored opportunity of one sync that an action id names, or undefined when
 * its result has none. Null when the sync has no derivation row: it is from
 * before the bridge, and the caller computes it the old way.
 */
export async function findDerivedOpportunity(
  client: Pick<Prisma.TransactionClient, "projectSeoDerivation">,
  observationId: string,
  actionId: string,
) {
  const row = await client.projectSeoDerivation.findUnique({
    where: {
      observationId_feed: { observationId, feed: SEARCH_CONSOLE_FEED },
    },
    select: { result: true, input: true },
  });
  if (!row) return null;
  const queries = z
    .object({ rows: z.array(z.object({ query: z.string() })) })
    .safeParse(row.input).data?.rows;
  const item = visibleSearchOpportunities(
    storedResult(row.result),
    queries,
  ).find((opportunity) => matchesDerivedOpportunity(opportunity, actionId));
  return item
    ? { ...derivedSearchOpportunity(item), aliasIds: item.aliasIds }
    : undefined;
}
