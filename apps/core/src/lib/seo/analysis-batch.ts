import { z } from "zod";

/**
 * The batch an analysis belongs to, as its stored request records it. A page check has no focus page. The request hash
 * is of the whole batch request, so a retry of the batch key replays the batch and any other request with it is refused.
 */
export type SeoAnalysisBatch = {
  id: string;
  focusPageId?: string;
  requestHash: string;
};

const storedBatchSchema = z.object({
  batch: z.object({
    id: z.uuid(),
    focusPageId: z.uuid().optional(),
    requestHash: z.string(),
  }),
});

/** The batch of a stored analysis request, or null for a single analysis. */
export function storedSeoAnalysisBatch(request: unknown) {
  return storedBatchSchema.safeParse(request).data?.batch ?? null;
}

/** The DTO fields of an analysis started in a batch. A single analysis has none. */
export function seoAnalysisBatchFields(request: unknown): {
  batchId?: string;
  primaryPageId?: string;
} {
  const batch = storedSeoAnalysisBatch(request);
  if (!batch) return {};
  return {
    batchId: batch.id,
    ...(batch.focusPageId && { primaryPageId: batch.focusPageId }),
  };
}
