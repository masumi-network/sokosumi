import { z } from "@hono/zod-openapi";
import { seoIdSchema } from "./seo-page.schema";

/** A product competitor tracked on the linked Project's Competitors watch list. */
export const seoProductCompetitorSchema = z
  .object({
    id: seoIdSchema,
    name: z.string(),
    websiteUrl: z.string().nullable(),
    pricingUrl: z.string().nullable(),
  })
  .openapi("ProjectSeoProductCompetitor");

export type SeoProductCompetitor = z.infer<typeof seoProductCompetitorSchema>;
