import { z } from "@hono/zod-openapi";
import {
  SEO_CRAWL_NEXT_MIN_CREDITS,
  SEO_EXTRA_MARKET_LIMIT,
  SEO_FULL_AUDIT_CREDITS,
  SEO_FULL_AUDIT_MARKUP_PERCENT,
  SEO_FULL_AUDIT_MAX_SECONDS,
  SEO_LIGHT_AUDIT_MIN_CREDITS,
  SEO_MARKET_MIN_CREDITS,
  SEO_MIN_AUDIT_USD,
  SEO_RANKING_LANGUAGES,
} from "@sokosumi/utils";
import { seoSnapshotIdSchema } from "./seo-site-crawl.schema";

export const seoFullAuditLimitsSchema = z
  .object({
    usd: z.number().min(SEO_MIN_AUDIT_USD).max(50),
    // 90 minutes: the worker contract accepts this owner-set site limit (owner, 2026-11-13).
    seconds: z.number().int().min(60).max(SEO_FULL_AUDIT_MAX_SECONDS),
  })
  .strict();

export const seoRankingMarket = z
  .strictObject({
    countryCode: z.string().regex(/^[A-Z]{2}$/),
    languageCode: z.string().regex(/^[a-z]{2}$/),
  })
  .refine(
    (m) => SEO_RANKING_LANGUAGES[m.countryCode]?.includes(m.languageCode),
    "Unsupported ranking market",
  );

const singlePrice = z.strictObject({
  kind: z.literal("cost_plus"),
  version: z.literal(1),
  minimumCredits: z.literal(SEO_FULL_AUDIT_CREDITS),
  markupPercent: z.literal(SEO_FULL_AUDIT_MARKUP_PERCENT),
  // Only the separately purchased CMO subscription retains its fixed amount.
  maxCredits: z.literal(SEO_FULL_AUDIT_CREDITS).optional(),
});

const marketFields = {
  version: z.literal(2),
  marketMinimumCredits: z.literal(SEO_MARKET_MIN_CREDITS),
  markets: z.array(seoRankingMarket).min(1).max(SEO_EXTRA_MARKET_LIMIT),
};
function distinctMarkets(price: {
  maxCredits?: number;
  markets: { countryCode: string }[];
}) {
  return (
    price.maxCredits === undefined &&
    new Set(price.markets.map((m) => m.countryCode)).size ===
      price.markets.length
  );
}
const marketError = "Choose different countries and leave out maxCredits";
export const seoCostPlusPriceSchema = z.union([
  singlePrice,
  singlePrice.extend(marketFields).refine(distinctMarkets, marketError),
]);

/** A crawl continuation's terms: the bot refuses any other, and there is no cap. */
export const seoCrawlNextPriceSchema = z.strictObject({
  kind: z.literal("cost_plus"),
  version: z.literal(1),
  minimumCredits: z.literal(SEO_CRAWL_NEXT_MIN_CREDITS),
  markupPercent: z.literal(SEO_FULL_AUDIT_MARKUP_PERCENT),
});

// Keep signed worker packets and older clients compatible. Only normalize an
// exact legacy quote, so a client cannot override the rate or silently drop a cap.
function readEstimate(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    !("kind" in value) ||
    value.kind !== "cost_plus" ||
    !("markupPercent" in value) ||
    value.markupPercent !== SEO_FULL_AUDIT_MARKUP_PERCENT
  )
    return value;
  const { markupPercent: _rate, ...quote } = value;
  return { ...quote, kind: "estimate" };
}
const rate = {
  kind: "cost_plus",
  markupPercent: SEO_FULL_AUDIT_MARKUP_PERCENT,
} as const;
const estimate = z.strictObject({
  kind: z.literal("estimate"),
  version: singlePrice.shape.version,
  minimumCredits: singlePrice.shape.minimumCredits,
  maxCredits: singlePrice.shape.maxCredits,
});
export const seoFullAuditApprovalSchema = z.preprocess(
  readEstimate,
  z.union([
    estimate.transform((quote) => ({ ...quote, ...rate })),
    estimate
      .extend(marketFields)
      .refine(distinctMarkets, marketError)
      .transform((quote) => ({ ...quote, ...rate })),
  ]),
);
const crawlApproval = z
  .preprocess(
    readEstimate,
    z.strictObject({
      kind: z.literal("estimate"),
      version: seoCrawlNextPriceSchema.shape.version,
      minimumCredits: seoCrawlNextPriceSchema.shape.minimumCredits,
    }),
  )
  .transform((quote) => ({ ...quote, ...rate }));

export const seoLightAuditPriceSchema = seoCrawlNextPriceSchema.extend({
  minimumCredits: z.literal(SEO_LIGHT_AUDIT_MIN_CREDITS),
});
export type SeoLightAuditPrice = z.infer<typeof seoLightAuditPriceSchema>;
export const SEO_LIGHT_AUDIT_PRICE = {
  kind: "cost_plus",
  version: 1,
  minimumCredits: SEO_LIGHT_AUDIT_MIN_CREDITS,
  markupPercent: SEO_FULL_AUDIT_MARKUP_PERCENT,
} as const satisfies SeoLightAuditPrice;

export const storedSeoFullAuditPriceSchema = z.union([
  z.strictObject({
    kind: z.literal("fixed"),
    credits: z.literal(SEO_FULL_AUDIT_CREDITS),
  }),
  seoCostPlusPriceSchema,
]);

const microUsd = z.number().int().nonnegative();
const singleCost = z.strictObject({
  version: z.literal(1),
  gatewayMicroUsd: microUsd,
  directModelMicroUsd: microUsd,
  dataForSeoMicroUsd: microUsd,
  otherApiMicroUsd: microUsd,
});

export const seoFullAuditCostSchema = z.union([
  singleCost,
  singleCost.extend({
    version: z.literal(2),
    markets: z
      .array(
        seoRankingMarket.safeExtend({
          delivered: z.boolean(),
          microUsd: microUsd,
        }),
      )
      .min(1)
      .max(SEO_EXTRA_MARKET_LIMIT),
  }),
]);

const SEO_COST_DETAIL_MAX_ROWS = 200;
const SEO_COST_DETAIL_MAX_TEXT = 200;
/** USD 1M per row keeps 200-row sums exact in a JS number. */
const SEO_COST_DETAIL_MAX_MICRO_USD = 1_000_000_000_000;
/** PostgreSQL jsonb cannot store NUL or an unpaired surrogate; such text would fail the settlement write. */
const UNSTORABLE_TEXT = /[\0\p{Cs}]/u;
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const detailMicroUsd = microUsd.max(SEO_COST_DETAIL_MAX_MICRO_USD);
const detailText = z
  .string()
  .min(1)
  .max(SEO_COST_DETAIL_MAX_TEXT)
  .refine((text) => !UNSTORABLE_TEXT.test(text))
  // A refine is not published, so the description states the rule for clients.
  .openapi({
    description:
      "1 to 200 characters, with no NUL character and no unpaired UTF-16 surrogate.",
  });
const detailRows = <T extends z.ZodType>(row: T) =>
  z.array(row).max(SEO_COST_DETAIL_MAX_ROWS);

const recoveryProviderCounts = z.strictObject({
  succeeded: count,
  failed: count,
  skipped: count,
});
const recoveryUrl = z
  .httpUrl()
  .max(2048)
  .refine((value) => {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      host.includes(".") &&
      !host.startsWith("[") &&
      !/^\d+\.\d+\.\d+\.\d+$/.test(host) &&
      host !== "localhost" &&
      !host.endsWith(".localhost") &&
      !host.endsWith(".local") &&
      !host.endsWith(".internal")
    );
  });

/** Display-only recovery outcomes for one report. Invalid data never affects a charge. */
export const seoFullAuditRecoverySchema = z.strictObject({
  version: z.literal(1),
  brightData: recoveryProviderCounts,
  archive: recoveryProviderCounts,
  unresolved: count,
  limitSkipped: count,
  failures: z
    .array(
      z.strictObject({
        url: recoveryUrl,
        reason: z.enum(["unresolved", "limit"]),
      }),
    )
    .max(100),
});

// Per-call diagnostics for the admin audit view. Keep the worker projection bounded, including public URLs and prices.
const timelineLabel = z.string().regex(/^[a-zA-Z0-9_.:/@-]{1,120}$/);
const stepData = z.strictObject({
  urls: z
    .array(
      z
        .string()
        .max(180)
        .regex(/^https?:\/\/[^?#@\s]+$/)
        .refine((text) => !UNSTORABLE_TEXT.test(text)),
    )
    .max(6)
    .optional(),
  amounts: z
    .array(
      z
        .string()
        .regex(
          /^(?:[$€£]\d{1,6}(?:[.,]\d{1,2})?|\d{1,6}(?:[.,]\d{1,2})?(?:USD|EUR|GBP))$/,
        ),
    )
    .max(12)
    .optional(),
  items: count.optional(),
  refs: count.optional(),
  steps: count.optional(),
  keywords: count.optional(),
  features: count.optional(),
  topics: count.optional(),
  actions: count.optional(),
  pages: count.optional(),
  competitors: count.optional(),
  ideas: count.optional(),
  queries: count.optional(),
  products: count.optional(),
  links: count.optional(),
  candidates: count.optional(),
  hosts: count.optional(),
  rows: count.optional(),
  ok: count.optional(),
  errors: count.optional(),
  walls: count.optional(),
  empty: count.optional(),
  checks: count.optional(),
  cases: count.optional(),
  findings: count.optional(),
  seeds: count.optional(),
  forms: count.optional(),
});

const auditSpan = z
  .strictObject({
    step: timelineLabel,
    snapshot: z
      .string()
      .regex(/^(?:[0-9]{1,6}|m[a-f0-9]{64})$/)
      .optional(),
    startMs: count,
    endMs: count,
    page: count.optional(),
    failed: z.boolean().optional(),
    records: count.optional(),
    gaps: count.optional(),
    model: timelineLabel.optional(),
    provider: timelineLabel.optional(),
    attempt: count.optional(),
    inputTokens: count.optional(),
    outputTokens: count.optional(),
    cacheTokens: count.optional(),
    microUsd: count.optional(),
    input: stepData.optional(),
    results: stepData.optional(),
  })
  .refine((row) => row.endMs >= row.startMs);

export const seoAuditTimelineSchema = z
  .strictObject({
    spans: z.array(auditSpan).min(1).max(1500),
    omitted: count,
  })
  .refine((value) => Buffer.byteLength(JSON.stringify(value)) <= 1_000_000)
  .openapi("SeoAuditTimeline");

/** Display-only breakdown of a full-audit receipt. It never changes the charge. */
export const seoFullAuditCostDetailSchema = z
  .strictObject({
    version: z.literal(1),
    timeline: seoAuditTimelineSchema.optional(),
    models: detailRows(
      z.strictObject({
        model: detailText,
        provider: detailText.nullable(),
        calls: count,
        // null: a call with no known price (a direct, non-Gateway call).
        microUsd: detailMicroUsd.nullable(),
      }),
    ),
    dataForSeo: detailRows(
      z.strictObject({
        endpoint: detailText,
        reads: count,
        microUsd: detailMicroUsd,
      }),
    ),
    otherApi: detailRows(
      z.strictObject({
        provider: detailText,
        reads: count,
        microUsd: detailMicroUsd.nullable(),
      }),
    ).optional(),
    steps: detailRows(
      z.strictObject({
        step: detailText,
        modelMicroUsd: detailMicroUsd,
        dataForSeoMicroUsd: detailMicroUsd,
        otherApiMicroUsd: detailMicroUsd,
      }),
    ),
  })
  .openapi("SeoFullAuditCostDetail");

/** A request to crawl the next pages of a full audit's crawl, after the person approves the price. */
export const requestSeoCrawlNextSchema = z
  .strictObject({
    /** The crawl Snapshot to go on from: the workspace's `availableActions.continueCrawlFrom`. */
    continues: seoSnapshotIdSchema,
    price: crawlApproval,
    idempotencyKey: z.string().trim().min(8).max(128),
  })
  .openapi("RequestSeoCrawlNext");
export type RequestSeoCrawlNext = z.infer<typeof requestSeoCrawlNextSchema>;
