import { z } from "zod";
import { seoAuditTimelineSchema } from "@/schemas/seo-audit-price.schema";
import { workerRecord } from "./admin-seo-worker-record";

const delivery = z.object({
  schema: z.literal("seo-delivery/1"),
  task: z.string(),
  spans: z
    .array(
      z.strictObject({
        step: z.string().regex(/^delivery[.][a-z_]+$/),
        startMs: z.int().nonnegative(),
        endMs: z.int().nonnegative(),
        failed: z.boolean().optional(),
      }),
    )
    .max(256),
});

// Fetch only bounded, numeric timing data for the already authorized admin row.
// Never sort or reindex the original step list that authorizes private downloads.
export async function withDeliveryTiming(
  task: string | null,
  timeline: z.infer<typeof seoAuditTimelineSchema>,
) {
  if (!task) return timeline;
  try {
    const raw = await workerRecord(task, "delivery");
    if (!raw) return timeline;
    const result = delivery.parse(JSON.parse(raw));
    if (result.task !== task) return timeline;
    const limit = 1500 - timeline.spans.length;
    const extra = result.spans.slice(0, limit);
    const combined = seoAuditTimelineSchema.safeParse({
      spans: [...timeline.spans, ...extra],
      omitted: timeline.omitted + result.spans.length - extra.length,
    });
    return (
      combined.data ?? {
        ...timeline,
        omitted: timeline.omitted + result.spans.length,
      }
    );
  } catch {
    return timeline;
  }
}
