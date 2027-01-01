import { z } from "@hono/zod-openapi";

import { ga4PropertyIdSchema } from "./seo-page.schema";
import { seoFunnelStepsSchema } from "./seo-web-analytics.schema";

/** The GA4 dimensions a Task report may name. Every one is a documented runReport dimension. */
export const GA4_TASK_DIMENSIONS = [
  "date",
  "yearMonth",
  "landingPage",
  "landingPagePlusQueryString",
  "pagePath",
  "sessionDefaultChannelGroup",
  "sessionSourceMedium",
  "deviceCategory",
  "country",
  "eventName",
  "isKeyEvent",
] as const;
/** The GA4 metrics a Task report may name. */
export const GA4_TASK_METRICS = [
  "sessions",
  "engagedSessions",
  "engagementRate",
  "averageSessionDuration",
  "bounceRate",
  "totalUsers",
  "newUsers",
  "screenPageViews",
  "keyEvents",
  "sessionKeyEventRate",
  "eventCount",
] as const;
export const GA4_TASK_FILTER_VALUE_MAX = 2048;

export const SEO_TASK_GOOGLE_ANALYTICS_STATUSES = [
  "NOT_CONNECTED",
  "PENDING",
  "CONNECTED",
  "UNAVAILABLE",
] as const;
export const SEO_TASK_GOOGLE_ANALYTICS_REASONS = [
  "not_connected",
  "reconnect",
  "property",
  "unavailable",
] as const;

export const seoTaskGoogleAnalyticsStatusSchema = z
  .strictObject({
    provider: z.literal("google-analytics"),
    status: z.enum(SEO_TASK_GOOGLE_ANALYTICS_STATUSES),
    reason: z.enum(SEO_TASK_GOOGLE_ANALYTICS_REASONS).optional(),
    authenticationUrl: z.string(),
    expiresAt: z.string().nullable(),
    propertyId: z.string().nullable().openapi({
      description:
        "The GA4 property frozen when the audit was approved. Null unless the status is CONNECTED. A read names exactly this property.",
    }),
    includePropertyTotals: z.boolean().openapi({
      description:
        "True when the owner approved reports beyond the audit's pages. False means every report filters on an audit page path and names no other page dimension.",
    }),
  })
  .openapi("SeoTaskGoogleAnalyticsStatus");
export type SeoTaskGoogleAnalyticsStatus = z.infer<
  typeof seoTaskGoogleAnalyticsStatusSchema
>;

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (value) =>
      Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
      new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value,
    "Use a real calendar date",
  );
const dateRange = z
  .strictObject({ startDate: date, endDate: date })
  .refine((range) => range.startDate <= range.endDate, {
    message: "startDate must not be after endDate",
    path: ["startDate"],
  });
const dimensionName = z.enum(GA4_TASK_DIMENSIONS);
const metricName = z.enum(GA4_TASK_METRICS);
const distinct = (items: { name: string }[]) =>
  new Set(items.map((item) => item.name)).size === items.length;

const filterSchema = z.strictObject({
  filter: z.union([
    z.strictObject({
      fieldName: dimensionName,
      stringFilter: z.strictObject({
        matchType: z.enum(["EXACT", "BEGINS_WITH", "CONTAINS"]),
        value: z.string().min(1).max(GA4_TASK_FILTER_VALUE_MAX),
        caseSensitive: z.boolean().optional(),
      }),
    }),
    z.strictObject({
      fieldName: dimensionName,
      inListFilter: z.strictObject({
        values: z
          .array(z.string().min(1).max(GA4_TASK_FILTER_VALUE_MAX))
          .min(1)
          .max(50),
        caseSensitive: z.boolean().optional(),
      }),
    }),
  ]),
});
export type Ga4TaskFilter = z.infer<typeof filterSchema>;

/** A subset of GA4's runReport body, in Google's own field names. */
export const ga4TaskReportSchema = z
  .strictObject({
    dateRanges: z.array(dateRange).min(1).max(2),
    dimensions: z
      .array(z.strictObject({ name: dimensionName }))
      .max(3)
      .refine(distinct, "Name each dimension once"),
    metrics: z
      .array(z.strictObject({ name: metricName }))
      .min(1)
      .max(8)
      .refine(distinct, "Name each metric once"),
    dimensionFilter: z
      .union([
        z.strictObject({
          andGroup: z.strictObject({
            expressions: z.array(filterSchema).min(1).max(4),
          }),
        }),
        filterSchema,
      ])
      .optional(),
    orderBys: z
      .array(
        z.union([
          z.strictObject({
            metric: z.strictObject({ metricName }),
            desc: z.boolean().optional(),
          }),
          z.strictObject({
            dimension: z.strictObject({ dimensionName }),
            desc: z.boolean().optional(),
          }),
        ]),
      )
      .max(2)
      .optional(),
    limit: z.number().int().min(1).max(1000),
    offset: z.number().int().min(0).max(10_000),
  })
  .openapi("SeoTaskGoogleAnalyticsReport");
export type Ga4TaskReport = z.infer<typeof ga4TaskReportSchema>;

/** One closed funnel: each step counts the people who did every step before it, in this order. */
export const ga4TaskFunnelSchema = z
  .strictObject({ dateRange, steps: seoFunnelStepsSchema })
  .openapi("SeoTaskGoogleAnalyticsFunnel");
export type Ga4TaskFunnel = z.infer<typeof ga4TaskFunnelSchema>;

const readContext = {
  propertyId: ga4PropertyIdSchema,
  // Stale-context assertions only. They never select an owner, account or property.
  expectedOwnerId: z.string().min(1).max(128),
  expectedOrganizationId: z.string().min(1).max(128).nullable(),
};
export const seoTaskGoogleAnalyticsReadSchema = z
  .discriminatedUnion("operation", [
    z.strictObject({
      operation: z.literal("runReport"),
      report: ga4TaskReportSchema,
      ...readContext,
    }),
    z.strictObject({
      operation: z.literal("runFunnelReport"),
      funnel: ga4TaskFunnelSchema,
      ...readContext,
    }),
  ])
  .openapi("SeoTaskGoogleAnalyticsRead");
export type SeoTaskGoogleAnalyticsRead = z.infer<
  typeof seoTaskGoogleAnalyticsReadSchema
>;

export const seoTaskGoogleAnalyticsReplySchema = z
  .strictObject({
    status: z.number().int().min(200).max(599),
    body: z.record(z.string(), z.unknown()).openapi({
      description:
        "For runReport, GA4's native JSON: dimensionHeaders, metricHeaders, rows, rowCount and metadata. For runFunnelReport, `steps` of type, value and visitors in the asked order, and `sampled`.",
    }),
  })
  .openapi("SeoTaskGoogleAnalyticsReply");
export type SeoTaskGoogleAnalyticsReply = z.infer<
  typeof seoTaskGoogleAnalyticsReplySchema
>;
