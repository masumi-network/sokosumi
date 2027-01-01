import { z } from "@hono/zod-openapi";

import { seoDateSchema } from "./project-seo.schema";
import { seoWebAnalyticsProviderSchema } from "./seo-connection.schema";
import { SEO_MAX_PAGES, seoIdSchema, seoUrlSchema } from "./seo-page.schema";

export const SEO_WEB_ANALYTICS_MAX_DAYS = 366;
export const SEO_WEB_ANALYTICS_MAX_ROWS = 100;
export const SEO_WEB_ANALYTICS_MAX_SITES = 500;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const siteId = z.string().min(1).max(300);

export const seoWebAnalyticsSiteSchema = z
  .object({
    id: siteId,
    name: z.string().max(300),
    /** The hosts this site counts, when the provider names them. Empty means unknown. */
    hosts: z.array(z.string().max(253)).max(50),
  })
  .openapi("SeoWebAnalyticsSite");
export type SeoWebAnalyticsSite = z.infer<typeof seoWebAnalyticsSiteSchema>;

/** Null means the provider has no such metric. It never means zero. */
const metrics = z.object({
  visitors: z.number().nonnegative().nullable(),
  visits: z.number().nonnegative().nullable(),
  pageviews: z.number().nonnegative().nullable(),
});
export type SeoWebAnalyticsMetrics = z.infer<typeof metrics>;

/** The most steps a funnel can have at every provider. */
export const SEO_FUNNEL_MAX_STEPS = 8;
const eventName = z.string().min(1).max(500);
const funnelStep = z.object({
  type: z.enum(["page", "event"]),
  /** The event name, or the page as the funnel names it: a URL or a path. */
  value: z.string().max(4096),
  /** The people who reached this step and every step before it. */
  visitors: z.number().nonnegative().nullable(),
});
export type SeoWebAnalyticsFunnelStep = z.infer<typeof funnelStep>;

/** The steps of a funnel the SEO worker asks for. */
export const seoFunnelStepsSchema = z
  .array(
    z.discriminatedUnion("type", [
      z.strictObject({ type: z.literal("page"), url: seoUrlSchema }),
      z.strictObject({ type: z.literal("event"), name: eventName }),
    ]),
  )
  .min(2)
  .max(SEO_FUNNEL_MAX_STEPS);
export type SeoFunnelSteps = z.infer<typeof seoFunnelStepsSchema>;

/** One custom event or goal. */
export const seoWebAnalyticsEventSchema = z.object({
  name: eventName,
  visitors: z.number().nonnegative().nullable(),
  count: z.number().nonnegative().nullable(),
});
export const seoWebAnalyticsFunnelSchema = z.object({
  /** Null for the funnel a Task asked for. */
  name: z.string().max(300).nullable(),
  /** False when the provider counts the steps in any order. */
  ordered: z.boolean(),
  steps: z.array(funnelStep).min(1).max(SEO_FUNNEL_MAX_STEPS),
});

export const seoWebAnalyticsReportSchema = z
  .object({
    provider: seoWebAnalyticsProviderSchema,
    siteId,
    siteName: z.string().max(300),
    from: seoDateSchema,
    to: seoDateSchema,
    /** Null when the report covers named pages only: people are not additive across pages. */
    totals: metrics.nullable(),
    pages: z
      .array(
        metrics.extend({
          /** Null when the provider does not split its pages by host. */
          host: z.string().max(253).nullable(),
          path: z.string().max(4096),
        }),
      )
      .max(SEO_WEB_ANALYTICS_MAX_ROWS),
    sources: z
      .array(
        /** Null is direct traffic, or traffic the provider could not attribute. */
        metrics.extend({ source: z.string().max(500).nullable() }),
      )
      .max(SEO_WEB_ANALYTICS_MAX_ROWS),
    /** Custom events or goals. Null when the provider has none to offer or did not answer. Never zero events. */
    events: z
      .array(seoWebAnalyticsEventSchema)
      .max(SEO_WEB_ANALYTICS_MAX_ROWS)
      .nullable()
      .default(null),
    /** The owner's saved funnels and the one a Task asked for. Null like `events`. */
    funnels: z
      .array(seoWebAnalyticsFunnelSchema)
      .max(SEO_WEB_ANALYTICS_MAX_ROWS)
      .nullable()
      .default(null),
    /** True when the provider estimated the numbers from a sample. */
    sampled: z.boolean(),
    /** True when rows are missing: a list reached its row limit, or an event or funnel did not fit. */
    limited: z.boolean(),
  })
  .openapi("SeoWebAnalyticsReport");
export type SeoWebAnalyticsReport = z.infer<typeof seoWebAnalyticsReportSchema>;

export const seoWebAnalyticsParamsSchema = z.object({
  id: seoIdSchema,
  provider: seoWebAnalyticsProviderSchema,
});

const DAY_MS = 86_400_000;
const validPeriod = (value: { from: string; to: string }) =>
  value.from <= value.to &&
  Date.parse(value.to) - Date.parse(value.from) <
    SEO_WEB_ANALYTICS_MAX_DAYS * DAY_MS;

export const readSeoWebAnalyticsSchema = z
  .strictObject({ siteId, from: seoDateSchema, to: seoDateSchema })
  .refine(validPeriod, "Invalid reporting period")
  .openapi("ReadSeoWebAnalyticsRequest");

export const seoWebAnalyticsSitesSchema = z
  .object({
    sites: z.array(seoWebAnalyticsSiteSchema).max(SEO_WEB_ANALYTICS_MAX_SITES),
  })
  .openapi("SeoWebAnalyticsSites");

export const savedSeoWebAnalyticsSchema = z
  .object({
    reports: z.array(
      z.object({
        report: seoWebAnalyticsReportSchema,
        readAt: z.iso.datetime(),
      }),
    ),
  })
  .openapi("SavedSeoWebAnalytics");

/** The private stored row. The connection version proves which key the owner chose the site with. */
export const storedSeoWebAnalyticsSchema = z.object({
  version: z.literal(1),
  site: seoWebAnalyticsSiteSchema,
  connectionVersion: hash,
  report: seoWebAnalyticsReportSchema,
});

/** The read-only sources a full audit freezes in its stored request. Absent means none. */
export const seoAuditTrafficAccessSchema = z
  .array(
    z.object({
      provider: seoWebAnalyticsProviderSchema,
      site: seoWebAnalyticsSiteSchema,
      connectionVersion: hash,
    }),
  )
  .max(seoWebAnalyticsProviderSchema.options.length);
export type SeoAuditTrafficAccess = z.infer<typeof seoAuditTrafficAccessSchema>;
export const storedSeoAuditTrafficSchema = z.object({
  trafficAccess: seoAuditTrafficAccessSchema.optional(),
});

export const seoTaskWebAnalyticsStatusSchema = z
  .strictObject({
    sources: z.array(
      z.strictObject({
        provider: seoWebAnalyticsProviderSchema,
        name: z.string(),
        siteName: z.string(),
        status: z.enum(["CONNECTED", "RECONNECT", "UNAVAILABLE"]),
      }),
    ),
  })
  .openapi("SeoTaskWebAnalyticsStatus");
export type SeoTaskWebAnalyticsStatus = z.infer<
  typeof seoTaskWebAnalyticsStatusSchema
>;

export const seoTaskWebAnalyticsReadSchema = z
  .strictObject({
    expectedOwnerId: z.string().min(1).max(128),
    expectedOrganizationId: z.string().min(1).max(128).nullable(),
    provider: seoWebAnalyticsProviderSchema,
    from: seoDateSchema,
    to: seoDateSchema,
    pageUrls: z.array(seoUrlSchema).min(1).max(SEO_MAX_PAGES).openapi({
      description: "Pages of this audit. Any other URL is refused.",
    }),
    funnelSteps: seoFunnelStepsSchema.optional().openapi({
      description:
        "Count one funnel too. It starts with a page step. Each page step must be in `pageUrls` and have no query string.",
    }),
  })
  .refine(validPeriod, "Invalid reporting period")
  .openapi("SeoTaskWebAnalyticsRead");
export type SeoTaskWebAnalyticsRead = z.infer<
  typeof seoTaskWebAnalyticsReadSchema
>;
