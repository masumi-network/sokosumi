import { z } from "@hono/zod-openapi";
import type { Prisma, ProjectSeoObservation } from "@sokosumi/database";

import prisma from "@/lib/db/prisma";
import type { SeoSearchOpportunity } from "@/lib/seo/search-opportunities";
import {
  SEARCH_CONSOLE_FEED,
  type SeoDerivedOpportunity,
  type SeoDerivedSearchConsoleResult,
  seoDerivedSearchConsoleResultSchema,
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
/** The workspace projection's input: the derivations of the syncs it projects. */
export interface SearchDerivationsInput {
  searchDerivations?: SearchDerivations;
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
    select: { result: true },
  });
  if (!row) return null;
  const item = storedResult(row.result)?.opportunities.find((opportunity) =>
    matchesDerivedOpportunity(opportunity, actionId),
  );
  return item
    ? { ...derivedSearchOpportunity(item), aliasIds: item.aliasIds }
    : undefined;
}
