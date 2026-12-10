import { z } from "@hono/zod-openapi";
import { seoIdSchema } from "./seo-page.schema";

/** Price models verified by seo-bot's business_model step against competitor home and pricing pages. */
export const seoCompetitorKeywordSchema = z.object({
  keyword: z.string().min(1).max(2048),
  position: z.number().nullable(),
});

export const seoBusinessModelSchema = z.enum([
  "free",
  "freemium",
  "subscription",
  "one-time",
  "unknown",
]);
export type SeoBusinessModel = z.infer<typeof seoBusinessModelSchema>;

export const seoStrategyBusinessSiteSchema = z.object({
  model: seoBusinessModelSchema,
  quote: z.string().max(300).nullable(),
});

export const seoStrategyBusinessCompetitorSchema = z.object({
  host: z.string().min(1).max(255),
  product: z.boolean(),
  name: z.string().max(80).nullable().optional(),
  model: seoBusinessModelSchema,
  quote: z.string().max(300).nullable(),
  url: z.string().max(2048).optional(),
  pricingUrl: z.string().max(2048).nullable().optional(),
  source: z.enum(["owner", "discovered"]).optional(),
});

export const seoStrategyBusinessSchema = z.object({
  site: seoStrategyBusinessSiteSchema,
  competitors: z.array(seoStrategyBusinessCompetitorSchema).max(30),
  conflict: z.string().max(400).nullable(),
});
export type SeoStrategyBusiness = z.infer<typeof seoStrategyBusinessSchema>;

/** A product competitor detected by seo-bot and/or tracked on the linked Project's Competitors list. */
export const seoProductCompetitorSchema = z
  .object({
    id: z.string().min(1),
    name: z.string(),
    host: z.string().nullable(),
    websiteUrl: z.string().nullable(),
    pricingUrl: z.string().nullable(),
    source: z.enum(["audit", "project", "both"]),
    priceModel: seoBusinessModelSchema.nullable().optional(),
    priceQuote: z.string().nullable().optional(),
    estimatedMonthlyVisits: z
      .number()
      .int()
      .nonnegative()
      .nullable()
      .optional(),
    keywordCount: z.number().int().nonnegative().nullable().optional(),
    trackedCompetitorId: seoIdSchema.nullable().optional(),
    auditStatus: z.enum(["product", "not_product", "unchecked"]),
  })
  .openapi("ProjectSeoProductCompetitor");

export type SeoProductCompetitor = z.infer<typeof seoProductCompetitorSchema>;
