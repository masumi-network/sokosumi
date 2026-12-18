import { z } from "@hono/zod-openapi";
import { dateTimeSchema } from "@/helpers/datetime";
import { OMI_SNIPPET_SOURCES, OMI_SNIPPET_STATUSES } from "@/lib/omi/payloads";

export const omiSnippetSourceSchema = z
  .enum(OMI_SNIPPET_SOURCES)
  .openapi("OmiSnippetSource");

export const omiSnippetStatusSchema = z
  .enum(OMI_SNIPPET_STATUSES)
  .openapi("OmiSnippetStatus");

export const omiDateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must use YYYY-MM-DD format");

export const omiSnippetSchema = z
  .object({
    id: z.string(),
    externalId: z.string().nullable(),
    sessionId: z.string().nullable(),
    source: omiSnippetSourceSchema,
    recordedAt: dateTimeSchema,
    durationSeconds: z.number().int().nonnegative().nullable(),
    audioBlobUrl: z.string().nullable(),
    transcript: z.string(),
    title: z.string().nullable(),
    summary: z.string().nullable(),
    keyPoints: z.array(z.string()),
    actionItems: z.array(z.string()),
    category: z.string().nullable(),
    status: omiSnippetStatusSchema,
    error: z.string().nullable(),
    costUsd: z.number().nonnegative().nullable(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("OmiSnippet");

export const omiDailySummarySchema = z
  .object({
    id: z.string(),
    date: omiDateStringSchema,
    headline: z.string(),
    summary: z.string(),
    highlights: z.array(z.string()),
    actionItems: z.array(z.string()),
    snippetCount: z.number().int().nonnegative(),
    lastSnippetAt: dateTimeSchema.nullable(),
    costUsd: z.number().nonnegative(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("OmiDailySummary");

// Union-with-null instead of `z.union([omiDailySummarySchema, z.null()])`: `.nullable()`
// on a named `.openapi(...)` schema leaks `| null` into `OmiDailySummary` and
// makes `@hey-api/openapi-ts` call the date transformer unconditionally,
// crashing when `dailySummary` is null.
export const nullableOmiDailySummarySchema = z.union([
  omiDailySummarySchema,
  z.null(),
]);

export const omiDayEntrySchema = z
  .object({
    date: omiDateStringSchema,
    snippetCount: z.number().int().nonnegative(),
    headline: z.string().nullable(),
  })
  .openapi("OmiDayEntry");

export const omiStatsSchema = z
  .object({
    totalSnippets: z.number().int().nonnegative(),
    daySnippets: z.number().int().nonnegative(),
    dayDurationSeconds: z.number().int().nonnegative(),
    dayCostUsd: z.number().nonnegative(),
    totalCostUsd: z.number().nonnegative(),
  })
  .openapi("OmiStats");

export const omiOverviewSchema = z
  .object({
    enabled: z.literal(true),
    webhookPath: z.string(),
    timezone: z.string(),
    apiSyncConfigured: z.boolean(),
    webhookConfigured: z.boolean(),
    selectedDate: omiDateStringSchema,
    days: z.array(omiDayEntrySchema),
    dailySummary: nullableOmiDailySummarySchema,
    snippets: z.array(omiSnippetSchema),
    stats: omiStatsSchema,
    lastSyncedAt: dateTimeSchema.nullable(),
  })
  .openapi("OmiOverview");

export const omiSyncResultSchema = z
  .object({
    fetched: z.number().int().nonnegative(),
    imported: z.number().int().nonnegative(),
    summarized: z.number().int().nonnegative(),
    refreshedDates: z.array(omiDateStringSchema),
    lastSyncedAt: dateTimeSchema,
    warning: z.string().nullable(),
  })
  .openapi("OmiSyncResult");

export const omiDailySummaryRequestSchema = z
  .object({
    date: omiDateStringSchema,
  })
  .openapi("OmiDailySummaryRequest");

export const omiWebhookResponseSchema = z
  .object({
    received: z.boolean(),
    kind: z.enum(["audio", "transcript", "memory", "ignored"]),
    snippetId: z.string().nullable(),
  })
  .openapi("OmiWebhookResponse");
