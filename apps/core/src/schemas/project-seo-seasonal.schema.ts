import { z } from "@hono/zod-openapi";
import { publicExplorationText } from "@sokosumi/utils";

const period = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/);
const day = z.iso.date();
const volume = z.number().int().nonnegative();
const month = z.object({ period, volume: volume.nullable() });
const chronological = (periods: string[]) =>
  periods.every((value, index) => index === 0 || periods[index - 1] < value);
/** DataForSEO keeps up to three years of monthly history for a query. */
export const MAX_SEASONAL_HISTORY_MONTHS = 36;
/** The SEO bot's ceiling for a reviewer's own sentence. The Action title and expected effect take two of them and stop at 500. */
const MAX_PLAN_SENTENCE = 500;
/** The SEO bot's ceiling for a passage copied from the page. */
const MAX_PLAN_PASSAGE = 400;

const historicalCycle = z.object({
  historicalPeriod: period,
  historicalVolume: volume,
  baselineMedian: z.number().nonnegative(),
  referenceMonths: z
    .array(period)
    .min(6)
    .max(8)
    .refine(
      chronological,
      "Reference months must be distinct and chronological",
    )
    .optional(),
});

const decisionText = z.string().min(1).max(2000);
/**
 * The plan decisions seo-bot made for a seasonal idea (masumi-network/seo-bot seasonal-plan.ts). Core reads them
 * instead of deciding itself. Reports from before them have none, and a group Core cannot read is dropped, not the idea.
 */
export const seoSeasonalDecisionsSchema = z.object({
  version: z.literal(1),
  queries: z.array(z.string().min(1).max(200)).max(50),
  pageGap: z.boolean(),
  planWindows: z
    .array(z.object({ month: period, peaks: z.array(period).min(1).max(2) }))
    .max(4),
  planSignals: z
    .array(
      z.object({
        source: z.enum(["covered", "season", "trend_flat", "trend"]),
        peaks: z.array(period).min(1).max(8).optional(),
        evidence: decisionText,
      }),
    )
    .max(4),
  planStep: z
    .object({
      title: decisionText,
      reason: decisionText,
      evidence: z.array(decisionText).max(5),
      nextCheck: decisionText.nullable(),
      through: day,
      until: z.iso.datetime(),
    })
    .nullable(),
  followUpTargets: z
    .array(
      z.object({
        period,
        baseline: z.number().nonnegative(),
        threshold: z.number().nonnegative(),
      }),
    )
    .max(4),
});

export const seoSeasonalIdeaSchema = z.object({
  marketBasis: z.literal("vendor_scenario").optional(),
  origin: z.literal("market_history").optional(),
  keyword: z.string().min(2).max(80),
  audience: z.string().min(2).max(80),
  url: z.httpUrl(),
  asOf: day,
  country: z.string().regex(/^[A-Z]{2}$/),
  language: z.string().regex(/^[a-z]{2}$/),
  pageQuote: z.string().min(8).max(180),
  action: z.enum(["improve_existing_page", "investigate_angle"]),
  trendComparison: z
    .array(z.object({ historicalPeriod: period, peak: z.boolean() }))
    .max(4)
    .optional(),
  keywordIdeas: z
    .array(z.string().trim().min(2).max(80).refine(publicExplorationText))
    .max(3)
    .optional(),
  contentPlan: z
    .object({
      disposition: z.enum(["clarify", "keep", "inspect"]),
      readerTask: z.string().trim().min(8).max(MAX_PLAN_SENTENCE),
      passage: z.string().trim().min(8).max(MAX_PLAN_PASSAGE),
      experiment: z
        .object({
          hypothesis: z
            .string()
            .trim()
            .min(8)
            .max(MAX_PLAN_SENTENCE)
            .refine(publicExplorationText),
          targetQueries: z
            .array(
              z.string().trim().min(2).max(80).refine(publicExplorationText),
            )
            .min(1)
            .max(3),
          successCheck: z
            .string()
            .trim()
            .min(8)
            .max(MAX_PLAN_SENTENCE)
            .refine(publicExplorationText),
        })
        .nullable()
        .optional(),
      nextStep: z.string().trim().min(8).max(MAX_PLAN_SENTENCE),
    })
    .optional(),
  limitations: z
    .array(
      z.enum([
        "demand_unverified",
        "timing_uncertain",
        "audience_fit_uncertain",
        "offer_unverified",
        "existing_page_may_cover",
      ]),
    )
    .max(5),
  event: z
    .object({ name: z.string().max(80), scope: z.string().max(250), date: day })
    .nullable(),
  comparison: z
    .object({
      status: z.enum(["above_baseline", "no_observed_rise", "insufficient"]),
      earlierEdition: z
        .object({
          previousEventDate: day,
          leadMonth: month,
          eventMonth: month,
          baselineMonths: z.array(month).length(3),
          baselineMedian: z.number().nonnegative(),
        })
        .optional(),
      leadMonth: month.nullable(),
      eventMonth: month.nullable(),
      baselineMedian: z.number().nonnegative().nullable(),
    })
    .nullable(),
  windows: z
    .array(
      z.object({
        targetPeriod: period,
        ...historicalCycle.shape,
        earlierCycle: historicalCycle.optional(),
        // Planning fields from seo-bot (masumi-network/seo-bot#678). Reports from before it have none.
        prepareFrom: period.optional(),
        startsAt: z.iso.datetime().optional(),
        endsAt: z.iso.datetime().optional(),
        planningSignal: z
          .object({
            key: z.enum(["singleSignal", "repeatSignal", "zeroSignal"]),
            // seo-bot rounds a finite percentage; it can pass the safe-integer range.
            rise: z.number().refine(Number.isInteger).nullable(),
            count: volume,
            months: z.array(period).max(4),
            trends: z
              .array(z.object({ historicalPeriod: period, peak: z.boolean() }))
              .max(4),
          })
          .optional(),
      }),
    )
    .max(4),
  /** When the idea has passed and until when its update can be drafted, from seo-bot. Without the key the report predates it. */
  passedAt: z.iso.datetime().nullable().optional(),
  draftableUntil: z.iso.datetime().nullable().optional(),
  seasonalAction: z
    .object({
      id: z.string().regex(/^seasonal:[a-f0-9]{64}$/),
      title: z.string().min(1).max(500),
      why: z.string().min(1).max(2000),
      expectedEffect: z.string().min(1).max(500),
      effort: z.literal("unknown"),
      kind: z.literal("opportunity"),
      evidence: z.array(z.string().max(500)).max(12),
    })
    .nullable()
    .optional(),
  /** Monthly estimates for this exact query before the audit month, kept when no rise qualified. */
  observedMonths: z
    .array(z.object({ period, volume }))
    .min(1)
    .max(MAX_SEASONAL_HISTORY_MONTHS)
    .refine(
      (months) => chronological(months.map((row) => row.period)),
      "Observed months must be distinct and chronological",
    )
    .optional(),
  seasonalDecisions: seoSeasonalDecisionsSchema.optional().catch(undefined),
});
/** Core sets the action ID. An imported report cannot. seo-bot's plan decisions stay in Core's plan. */
export const seoWorkspaceSeasonalIdeaSchema = seoSeasonalIdeaSchema
  .omit({ seasonalDecisions: true })
  .extend({
    actionId: z.string().optional(),
  });
