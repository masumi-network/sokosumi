import type { Prisma } from "@sokosumi/database";

import { getEnv } from "@/config/env";
import type { NativeSeoMetrics } from "@/schemas/project-seo-native-metrics.schema";
import {
  INDEX_INSPECTION_FEED,
  SEO_DERIVED_INPUT_SCHEMA,
  type SeoDerivedIndexInput,
} from "@/schemas/seo-derived.schema";
import { queueSeoDerivation } from "./seo-derived-claims";

/** The worker's input for one sync's stored URL Inspections, sent as Core stores them. */
export function indexDerivedInput(
  derivationId: string,
  data: NativeSeoMetrics,
): SeoDerivedIndexInput {
  return {
    schema: SEO_DERIVED_INPUT_SCHEMA,
    feed: INDEX_INSPECTION_FEED,
    derivationId,
    observedAt: data.collectedAt ?? data.observedAt,
    pages: data.indexedPages ?? [],
  };
}

/**
 * Queues seo-bot's assessment of a Search Console sync's URL Inspections, or
 * queues it again when the stored pages changed (an audit sync is updated in
 * place). A sync that inspected no page has none.
 */
export async function queueIndexInspectionDerivation(
  client: Prisma.TransactionClient,
  observationId: string,
  data: NativeSeoMetrics,
) {
  if (
    !getEnv().SEO_DERIVED_DISPATCH_ENABLED ||
    data.provider !== "search_console" ||
    !data.indexedPages?.length
  )
    return;
  await queueSeoDerivation(client, observationId, INDEX_INSPECTION_FEED, (id) =>
    indexDerivedInput(id, data),
  );
}
