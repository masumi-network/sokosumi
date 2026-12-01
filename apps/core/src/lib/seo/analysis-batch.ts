import { z } from "zod";

/** The batch an analysis belongs to, as its stored request records it. A page check has no focus page. */
export type SeoAnalysisBatch = { id: string; focusPageId?: string };

const storedBatchSchema = z.object({
  batch: z.object({
    id: z.uuid(),
    focusPageId: z.uuid().optional(),
  }),
});

/** The DTO fields of an analysis started in a batch. A single analysis has none. */
export function seoAnalysisBatchFields(request: unknown): {
  batchId?: string;
  primaryPageId?: string;
} {
  const parsed = storedBatchSchema.safeParse(request);
  if (!parsed.success) return {};
  const { id, focusPageId } = parsed.data.batch;
  return { batchId: id, ...(focusPageId && { primaryPageId: focusPageId }) };
}
