import { z } from "@hono/zod-openapi";
import { SEO_FULL_AUDIT_MAX_PAGES } from "@sokosumi/utils";
import { seoUrlSchema } from "./seo-page.schema";

export const speedValue = z.number().finite().nonnegative().nullable();
export const labTimings = z.object({
  lcp: speedValue,
  cls: speedValue,
  fcp: speedValue,
  tbt: speedValue,
  si: speedValue,
});
export const fieldTimings = z.object({
  lcp: speedValue,
  cls: speedValue,
  fcp: speedValue,
  inp: speedValue,
  ttfb: speedValue,
});
const score = z.number().int().min(0).max(100).optional();
export const lighthouseScores = z.object({
  performance: score,
  accessibility: score,
  bestPractices: score,
  seo: score,
  agenticBrowsing: score,
});
export const speedInsight = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,100}$/),
  title: z.string().min(1).max(180),
  detail: z.string().min(1).max(600),
  action: z.string().min(1).max(600),
});
// The worker sends only relative times, fixed resource classes and byte counts.
const timing = z.number().finite().min(0).max(3_600_000);
const requestTiming = z
  .strictObject({
    startMs: timing,
    endMs: timing,
    resourceType: z.enum([
      "Document",
      "Stylesheet",
      "Image",
      "Media",
      "Font",
      "Script",
      "XHR",
      "Fetch",
      "Other",
    ]),
    transferBytes: z.int().nonnegative().optional(),
  })
  .refine((row) => row.endMs >= row.startMs);
export const speedWaterfall = z.strictObject({
  requests: z.array(requestTiming).min(1).max(100),
  omitted: z.int().nonnegative(),
});
export const lighthouseDetails = z.object({
  waterfall: speedWaterfall.optional(),
  scores: lighthouseScores,
  insights: z.array(speedInsight).max(20),
  measuredAt: z.string().datetime().optional(),
});
/** Why a device has no data of a kind; the SEO worker's speed section gives the same codes (seo-bot SpeedGap). */
export const SPEED_GAPS = [
  "not_checked",
  "no_data",
  "quota",
  "budget",
  "unsafe",
  "deadline",
  "unavailable",
] as const;
const gap = z.object({ status: z.enum(SPEED_GAPS) });
/** The SEO worker's cap on the weekly periods of one CrUX History read. */
export const SPEED_HISTORY_WEEKS = 40;
export const SPEED_HISTORY_STATUSES = [
  "comparable",
  "incompatible_population",
  "unavailable",
  "legacy_unverified",
] as const;
/**
 * A calendar day: 2026-02-31 is none. A plain string with a check: the generated client types a date format
 * as Date and does not convert it here.
 */
// Built once: a history holds up to 40 weeks per metric, and a workspace read parses many histories.
const calendarDay = z.string().date();
export const speedDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((day) => calendarDay.safeParse(day).success);
const weekly = z.array(speedValue).max(SPEED_HISTORY_WEEKS);
/** CrUX History of a measured field. The series is present only for a comparable population. */
export const speedHistory = z.object({
  status: z.enum(SPEED_HISTORY_STATUSES),
  /** Each week's end date, oldest first. */
  weeks: z.array(speedDay).max(SPEED_HISTORY_WEEKS).optional(),
  /** The p75 per week, in the units of the field's p75 and aligned to weeks. Null: no data that week. */
  lcp: weekly.optional(),
  inp: weekly.optional(),
  cls: weekly.optional(),
});
export type SpeedHistory = z.infer<typeof speedHistory>;

/** The verdicts and the lab recommendation of the SEO worker's speed section (seo-bot speed-verdict.ts). */
const speedVital = z.enum(["lcp", "inp", "cls"]);
const speedVitalStatus = z.enum([
  "good",
  "needs_improvement",
  "poor",
  "too_little_data",
]);
const speedVerdictValue = z.enum(["pass", "over", "unknown"]);
const speedVerdictSource = z.enum([
  "field",
  "fieldOrigin",
  "fieldGroup",
  "lab",
]);
const speedTrendDirection = z.enum(["better", "worse", "steady"]);
export const speedDeviceVerdict = z.object({
  verdict: speedVerdictValue,
  source: speedVerdictSource.nullable(),
  vitals: z
    .array(
      z.object({
        metric: speedVital,
        value: speedValue,
        status: speedVitalStatus,
        good: z.number().finite(),
        poor: z.number().finite(),
      }),
    )
    .max(3),
  over: z.array(speedVital).max(3),
  worst: speedVitalStatus,
  trend: z.object({
    lcp: speedTrendDirection.optional(),
    inp: speedTrendDirection.optional(),
    cls: speedTrendDirection.optional(),
  }),
});
export const speedPageVerdict = z.object({
  verdict: speedVerdictValue,
  over: z.array(speedVital).max(3),
  worst: speedVitalStatus,
  worstLcp: speedValue,
  source: z.union([speedVerdictSource, z.literal("mixed")]).nullable(),
  passOn: z
    .array(z.enum(["mobile", "desktop"]))
    .max(2)
    .nullable(),
  trend: speedTrendDirection.nullable(),
});
export const speedRecommendation = z.object({
  action: z.enum(["fixLcp", "retest"]),
  priority: z.enum(["high", "low", "suggestion"]),
  labLcpMs: z.number().finite().nonnegative(),
  /** Null: no public LCP breakdown insight, so the trace of the load is the next check. */
  insight: z
    .object({
      detail: speedInsight.shape.detail,
      action: speedInsight.shape.action,
    })
    .nullable(),
});
export const seoPageSpeedRow = z.object({
  pageUrl: seoUrlSchema,
  testedUrl: seoUrlSchema,
  device: z.enum(["mobile", "desktop"]),
  lab: z.union([
    gap,
    z.object({
      status: z.literal("measured"),
      median: labTimings,
      runs: z.number().int().positive(),
      ok: z.number().int().positive(),
      lighthouse: z.string().max(32).nullable(),
      pageSpeed: lighthouseDetails.optional(),
    }),
  ]),
  field: z.union([
    gap,
    z.object({
      status: z.literal("measured"),
      level: z.enum(["url", "origin", "normalized"]),
      url: seoUrlSchema,
      p75: fieldTimings,
      period: z
        .object({ first: z.string().date(), last: z.string().date() })
        .nullable(),
      history: speedHistory.optional(),
    }),
  ]),
  /**
   * The SEO worker's verdict of this device. Only when Core read field and lab as the worker did: a measurement
   * Core refused gives no verdict. Absent in a Report from before it.
   */
  verdict: speedDeviceVerdict.optional(),
  /** The worker's verdict of the page, on each device row, when both devices have their verdict. */
  pageVerdict: speedPageVerdict.optional(),
  /** The worker's lab recommendation of this device; only with `verdict`. Absent: none. */
  recommendation: speedRecommendation.optional(),
});
export const seoPageSpeed = z
  .array(seoPageSpeedRow)
  .max(SEO_FULL_AUDIT_MAX_PAGES * 2);
export type PageSpeedRows = z.infer<typeof seoPageSpeed>;
