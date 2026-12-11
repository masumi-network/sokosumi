import {
  AgentEntryType,
  type AgentMetadataOverride,
  agentOrderBy,
  type Category,
  type PricingType,
  type Prisma,
} from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import {
  getAgentDescription,
  getAgentImage,
  getAgentName,
} from "@/helpers/agent";
import { buildAgentSummaries } from "@/helpers/agent-summary";
import { createPaginationMeta } from "@/helpers/pagination";
import {
  buildX402AgentPricingListing,
  type X402AgentPaymentSourceRow,
  type X402ListingDropReason,
} from "@/helpers/x402-agent-listing";
import type { NetworkDb, NetworkScope } from "@/lib/db/network-scope";
import type { RatingMetrics } from "@/schemas/agent.schema";
import type { X402Agent } from "@/schemas/x402-agent.schema";
import {
  AGENT_PRICING_READ_TRANSACTION_OPTIONS,
  buildAvailableAgentWhereClause,
  readListingInputs,
} from "./availability";
import { getX402AgentCatalogWhere, hasValidX402DiscoveryUrl } from "./x402";

const UNCATEGORIZED_CATEGORY_FILTER = "uncategorized";
export const AGENT_LIST_KINDS = ["cardano", "x402"] as const;
type AgentListKind = (typeof AGENT_LIST_KINDS)[number];

/** What the listing reads of a page's relations, by agent id. */
export interface AgentListRelations {
  pricing: {
    pricingType: PricingType;
    fixedPricing: { amounts: { unit: string; amount: bigint }[] } | null;
  };
  categories: Pick<
    Category,
    | "id"
    | "name"
    | "slug"
    | "description"
    | "image"
    | "icon"
    | "priority"
    | "styles"
  >[];
  metadataOverride: Omit<
    AgentMetadataOverride,
    "createdAt" | "updatedAt"
  > | null;
  /** Only when the x402 rail is on the page: hire-only pages skip it. */
  paymentSources?: X402AgentPaymentSourceRow[];
  ratings: RatingMetrics;
}

type Amount<T> = Omit<T, "amount"> & { amount: string };
interface AgentListRelationRow {
  id: string;
  pricing: Omit<AgentListRelations["pricing"], "fixedPricing"> & {
    fixedPricing: {
      amounts: Amount<{ unit: string; amount: bigint }>[];
    } | null;
  };
  categories: AgentListRelations["categories"];
  metadataOverride: AgentListRelations["metadataOverride"];
  paymentSources:
    | (Omit<X402AgentPaymentSourceRow, "amounts"> & {
        amounts: Amount<X402AgentPaymentSourceRow["amounts"][number]>[];
      })[]
    | null;
  ratingTotal: number;
  ratingAverage: number | null;
}

/**
 * Every relation of a page in one statement, where Prisma's `include` sends
 * one statement per relation: seven sequential round trips, which made up
 * most of the listing's latency (each a few ms on Neon, ~0.1 ms of work).
 * Amounts travel as text: a bigint in JSON would lose precision.
 *
 * Categories are ranked as Prisma's include read them: one join over every
 * fetched agent, sorted by priority and name only. PostgreSQL's sort is not
 * stable, so ties land where that sort of that whole set puts them; an id
 * tiebreak or a per-agent sort reorders them in the public response. Rank
 * once and join by agent: a subquery per agent reruns the window each time.
 */
async function readAgentListRelations(
  tx: NetworkDb,
  scope: NetworkScope,
  ids: string[],
  includeX402: boolean,
): Promise<Map<string, AgentListRelations>> {
  if (ids.length === 0) return new Map();
  const t = scope.networkTable;
  const paymentSources = includeX402
    ? PrismaRaw.sql`(SELECT jsonb_agg(jsonb_build_object(
          'network', s."network", 'payTo', s."payTo",
          'pricingType', s."pricingType", 'scheme', s."scheme",
          'amounts', coalesce((SELECT jsonb_agg(jsonb_build_object(
              'unit', m."unit", 'amount', m."amount"::text, 'decimals', m."decimals")
              ORDER BY m."unit", m."id")
            FROM ${t("AgentPaymentSourceAmount")} m WHERE m."paymentSourceId" = s."id"), '[]'::jsonb))
          ORDER BY s."sourceIndex")
        FROM ${t("AgentPaymentSource")} s
        WHERE s."agentId" = a."id" AND s."scheme" IS NOT NULL)`
    : PrismaRaw.sql`NULL::jsonb`;
  const rows = await tx.$queryRaw<AgentListRelationRow[]>`
    WITH ranked AS (
      SELECT ac."A" AS "agentId",
        jsonb_build_object('id', c."id", 'name', c."name", 'slug', c."slug",
          'description', c."description", 'image', c."image", 'icon', c."icon",
          'priority', c."priority", 'styles', c."styles") AS "category",
        row_number() OVER (ORDER BY c."priority" ASC, c."name" ASC) AS "rank"
      FROM ${t("Category")} c
      INNER JOIN ${t("_AgentCategory")} ac ON ac."B" = c."id"
      WHERE ac."A" = ANY(${ids}::text[])
    ), grouped AS (
      SELECT "agentId", jsonb_agg("category" ORDER BY "rank") AS "categories"
      FROM ranked GROUP BY "agentId"
    )
    SELECT a."id",
      (SELECT jsonb_build_object('pricingType', p."pricingType",
          'fixedPricing', CASE WHEN fp."id" IS NOT NULL THEN jsonb_build_object(
            'amounts', coalesce((SELECT jsonb_agg(jsonb_build_object(
                'unit', u."unit", 'amount', u."amount"::text) ORDER BY u."id")
              FROM ${t("UnitValue")} u WHERE u."agentFixedPricingId" = fp."id"), '[]'::jsonb)) END)
        FROM ${t("AgentPricing")} p
        LEFT JOIN ${t("AgentFixedPricing")} fp ON fp."id" = p."agentFixedPricingId"
        WHERE p."id" = a."pricingId") AS "pricing",
      coalesce(g."categories", '[]'::jsonb) AS "categories",
      (SELECT to_jsonb(o) - 'createdAt' - 'updatedAt'
        FROM ${t("AgentMetadataOverride")} o WHERE o."agentId" = a."id") AS "metadataOverride",
      ${paymentSources} AS "paymentSources",
      r."total" AS "ratingTotal", r."average" AS "ratingAverage"
    FROM ${t("Agent")} a
    LEFT JOIN grouped g ON g."agentId" = a."id"
    CROSS JOIN LATERAL (SELECT count(ur."rating")::int AS "total", avg(ur."rating")::float8 AS "average"
      FROM ${t("UserAgentRating")} ur WHERE ur."agentId" = a."id" AND NOT ur."isHidden") r
    WHERE a."id" = ANY(${ids}::text[])
  `;
  return new Map(
    rows.map((row) => [
      row.id,
      {
        pricing: {
          pricingType: row.pricing.pricingType,
          fixedPricing: row.pricing.fixedPricing && {
            amounts: row.pricing.fixedPricing.amounts.map((amount) => ({
              ...amount,
              amount: BigInt(amount.amount),
            })),
          },
        },
        categories: row.categories,
        metadataOverride: row.metadataOverride,
        ...(includeX402 && {
          paymentSources: (row.paymentSources ?? []).map((source) => ({
            ...source,
            amounts: source.amounts.map((amount) => ({
              ...amount,
              amount: BigInt(amount.amount),
            })),
          })),
        }),
        ratings: { total: row.ratingTotal, average: row.ratingAverage },
      },
    ]),
  );
}

function buildCategoryWhereClause(
  categorySlugs: string[] | undefined,
): Prisma.AgentWhereInput | undefined {
  if (!categorySlugs?.length) {
    return undefined;
  }

  const includesUncategorized = categorySlugs.includes(
    UNCATEGORIZED_CATEGORY_FILTER,
  );
  const persistedCategorySlugs = categorySlugs.filter(
    (slug) => slug !== UNCATEGORIZED_CATEGORY_FILTER,
  );

  const filters: Prisma.AgentWhereInput[] = [];

  if (includesUncategorized) {
    filters.push({
      categories: {
        none: {},
      },
    });
  }

  if (persistedCategorySlugs.length > 0) {
    filters.push({
      categories: {
        some: {
          slug: {
            in: persistedCategorySlugs,
          },
        },
      },
    });
  }

  if (filters.length === 0) {
    return undefined;
  }

  return filters.length === 1 ? filters[0] : { OR: filters };
}

function toX402ListItem(
  agent: {
    id: string;
    type: string;
    x402ResourcesUrl: string | null;
    openApiSpecUrl: string | null;
    name: string;
    description: string | null;
    image: string | null;
    metadataOverride?: {
      name: string | null;
      description: string | null;
      image: string | null;
    } | null;
  },
  result: Extract<
    ReturnType<typeof buildX402AgentPricingListing>,
    { status: "listed" }
  >,
): X402Agent {
  const discovery =
    agent.type === AgentEntryType.OPEN_API
      ? {
          specification: "openapi" as const,
          x402ResourcesUrl: null,
          openApiSpecUrl: agent.openApiSpecUrl,
        }
      : {
          specification: "bazaar" as const,
          x402ResourcesUrl: agent.x402ResourcesUrl,
          openApiSpecUrl: null,
        };
  const base = {
    kind: "x402" as const,
    id: agent.id,
    ...discovery,
    name: getAgentName(agent),
    description: getAgentDescription(agent),
    image: getAgentImage(agent),
  };
  if (result.pricingType === "fixed") {
    return {
      ...base,
      pricingType: "fixed",
      isPayable: true,
      paymentSources: result.paymentSources,
    };
  }
  if (result.pricingType === "dynamic") {
    return {
      ...base,
      pricingType: "dynamic",
      isPayable: result.isPayable,
      paymentSources: result.paymentSources,
    };
  }
  return {
    ...base,
    pricingType: "mixed",
    isPayable: result.isPayable,
    paymentSources: result.paymentSources,
  };
}

export async function listAvailableAgents(
  scope: NetworkScope,
  {
    kinds,
    categorySlugs,
    cursor,
    take,
  }: {
    kinds: readonly AgentListKind[];
    categorySlugs?: string[];
    cursor?: string;
    take: number;
  },
) {
  const includeCardano = kinds.includes("cardano");
  const includeX402 = kinds.includes("x402");

  const { creditCosts, cardanoV2ReadySources, readySources, network } =
    await readListingInputs(scope, includeCardano, includeX402);
  const clauses: Prisma.AgentWhereInput[] = [];
  if (includeCardano) {
    const cardanoWhere = buildAvailableAgentWhereClause(
      scope,
      creditCosts,
      cardanoV2ReadySources,
    );
    const categoryWhere = buildCategoryWhereClause(categorySlugs);
    clauses.push(
      categoryWhere ? { AND: [cardanoWhere, categoryWhere] } : cardanoWhere,
    );
  }
  if (includeX402) {
    clauses.push(getX402AgentCatalogWhere(network));
  }
  const where: Prisma.AgentWhereInput =
    clauses.length === 1 ? clauses[0] : { OR: clauses };

  const takePlusOne = take + 1;
  // One snapshot for page, count and relations (see
  // AGENT_PRICING_READ_TRANSACTION_OPTIONS). Only the page's ids are worked
  // out between statements, so the connection waits on no other code.
  const { agents, count, relations } = await scope.netTransaction(
    async (tx) => {
      const agents = await tx.agent.findMany({
        where,
        take: takePlusOne,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        orderBy: [...agentOrderBy, { id: "desc" }],
      });
      // A first page that holds every match is its own count.
      const count =
        !cursor && agents.length <= take
          ? agents.length
          : await tx.agent.count({ where });
      const relations = await readAgentListRelations(
        tx,
        scope,
        // Every fetched row, lookahead included, as Prisma's include read
        // them: the category ranking sorts this whole set.
        agents.map((agent) => agent.id),
        includeX402,
      );
      return { agents, count, relations };
    },
    "The agent catalog changed while it was read. Please retry.",
    AGENT_PRICING_READ_TRANSACTION_OPTIONS.isolationLevel,
  );

  const page = agents.slice(0, take);
  // Read in the page's snapshot, so every row has its relations.
  const paginationRows = page.flatMap((agent) => {
    const related = relations.get(agent.id);
    return related ? [{ ...agent, ...related }] : [];
  });
  const cardanoRows = includeCardano
    ? paginationRows.filter((agent) => agent.type === AgentEntryType.STANDARD)
    : [];
  const cardanoSummaries = includeCardano
    ? buildAgentSummaries(cardanoRows, creditCosts)
    : [];
  const cardanoById = new Map(
    cardanoSummaries.map((summary) => [summary.id, summary]),
  );

  const items: (
    | X402Agent
    | ((typeof cardanoSummaries)[number] & { kind: "cardano" })
  )[] = [];
  const dropsByReason = new Map<X402ListingDropReason, number>();
  let listedX402Count = 0;

  for (const agent of paginationRows) {
    if (agent.type === AgentEntryType.STANDARD) {
      const summary = cardanoById.get(agent.id);
      if (summary) {
        items.push({ kind: "cardano", ...summary });
      }
      continue;
    }

    if (!includeX402) {
      continue;
    }

    if (!hasValidX402DiscoveryUrl(agent)) {
      dropsByReason.set(
        "invalid_discovery_url",
        (dropsByReason.get("invalid_discovery_url") ?? 0) + 1,
      );
      continue;
    }
    const result = buildX402AgentPricingListing(agent.paymentSources ?? [], {
      creditCosts,
      readySources,
      network,
    });
    if (result.status === "dropped") {
      dropsByReason.set(
        result.reason,
        (dropsByReason.get(result.reason) ?? 0) + 1,
      );
      continue;
    }
    if (result.pricingType !== "fixed" && result.hasUnpricedReadyPair) {
      dropsByReason.set(
        "unpriced_dynamic_preview",
        (dropsByReason.get("unpriced_dynamic_preview") ?? 0) + 1,
      );
    }
    items.push(toX402ListItem(agent, result));
    listedX402Count += 1;
  }

  return {
    items,
    pagination: createPaginationMeta(
      page,
      count,
      take,
      agents.length === takePlusOne,
      cursor,
    ),
    listedX402Count,
    dropsByReason,
  };
}
