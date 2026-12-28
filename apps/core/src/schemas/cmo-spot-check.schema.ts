import { z } from "@hono/zod-openapi";

export const spotCheckSource = z.strictObject({
  repository: z
    .string()
    .max(140)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/),
  file: z
    .string()
    .max(240)
    .regex(
      /^(?:[\w-]+\/){0,12}[\w-]+(?:\.[\w-]+)*\.(?:md|mdx|html|tsx|jsx|astro|vue|svelte)$/i,
    ),
  access: z.enum(["public", "authorize_once"]),
});
const sharing = {
  shareWithNextAudit: z.literal(true).optional(),
  withdrawAuditShare: z.literal(true).optional(),
};
const intent = z.enum(["learn", "compare", "buy", "support"]);
const phrase = z.string().trim().min(2).max(140);
export const spotCheckInput = z
  .discriminatedUnion("purpose", [
    z.strictObject({
      ...sharing,
      purpose: z.literal("brand"),
      phrase,
      source: spotCheckSource.optional(),
    }),
    z.strictObject({
      ...sharing,
      purpose: z.literal("seo"),
      phrase,
      intent: intent.optional(),
      page: z.string().url().max(2048),
      source: spotCheckSource.optional(),
      searchConsole: z.boolean(),
    }),
  ])
  .openapi("CmoSpotCheckInput");

const metrics = z.object({
  clicks: z.number(),
  impressions: z.number(),
  position: z.number().nullable(),
});
export const spotCheckResult = z
  .object({
    page: z.string(),
    phrase: z.string(),
    repository: z.enum([
      "not_requested",
      "unverified",
      "unavailable",
      "present",
      "absent",
    ]),
    html: z
      .object({
        title: z.string(),
        description: z.string(),
        inDescription: z.boolean(),
        heading: z.string(),
        inTitle: z.boolean(),
        inHeading: z.boolean(),
        inBody: z.boolean(),
        intent: intent.nullable(),
      })
      .nullable(),
    search: z
      .object({
        from: z.string(),
        to: z.string(),
        totals: metrics.nullable(),
        queries: z.array(
          metrics.extend({
            query: z.string(),
            matches: z.boolean(),
            intent: intent.nullable(),
          }),
        ),
      })
      .nullable(),
    observations: z.array(z.string()),
    sharedWithNextAudit: z.boolean().optional(),
    auditShareWithdrawn: z.boolean().optional(),
  })
  .openapi("CmoSpotCheckResult");
export type SpotCheckInput = z.infer<typeof spotCheckInput>;
export type SpotCheckResult = z.infer<typeof spotCheckResult>;
