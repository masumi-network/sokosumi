import { z } from "@hono/zod-openapi";

import { dateTimeSchema } from "@/helpers/datetime";

const count = z.number().int().nonnegative();
const findings = z.object({
  passed: count,
  stillOpen: count,
  unverified: count,
});

/** Public comparison only. The stored item indices stay on the observation. */
export const seoRecheckSummarySchema = z.object({
  baselineId: z.string().min(1),
  baselineAt: dateTimeSchema,
  actions: findings.extend({ partial: count }),
  findings,
});
