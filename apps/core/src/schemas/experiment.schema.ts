import { z } from "@hono/zod-openapi";

const count = z.number().int().nonnegative();
export const experimentSummarySchema = z.object({
  environment: z.string(),
  test: z.string(),
  epoch: count,
  enrollmentBps: count,
  candidateBps: count,
  windowDays: count,
  timeLimit: z.number(),
  costLimit: z.number(),
  timeRatio: z.number().nullable(),
  costRatio: z.number().nullable(),
  arms: z.array(
    z.object({
      arm: z.enum(["A", "B"]),
      release: z.string(),
      assigned: count,
      exposureConfirmed: count,
      mature: count,
      delivered: count,
      failed: count,
      verified: count,
      observed: count,
      p95Ms: z.number().nullable(),
      meanCostMicroUsd: z.number().nullable(),
    }),
  ),
});
export const seoExperimentSchema = z.strictObject({
  test: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  epoch: z.int().positive(),
  arm: z.enum(["A", "B"]),
  release: z.enum(["baseline", "candidate"]),
});
