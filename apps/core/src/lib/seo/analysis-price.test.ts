import {
  SEO_FULL_AUDIT_CREDITS,
  SEO_LIGHT_AUDIT_MIN_CREDITS,
  seoFullAuditPrice,
} from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { describe, expect, it } from "vitest";
import type { RequestSeoAnalysis } from "@/schemas/project-seo.schema";

import {
  requireSeoFullAuditPriceApproval,
  seoApprovedMinimumCredits,
} from "./analysis-price";

const price = seoFullAuditPrice();

function fullAudit(extra: Partial<RequestSeoAnalysis>): RequestSeoAnalysis {
  return { kind: "audit_full", ...extra } as RequestSeoAnalysis;
}

function refusal(input: RequestSeoAnalysis): HTTPException {
  try {
    requireSeoFullAuditPriceApproval(input);
  } catch (error) {
    if (error instanceof HTTPException) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("requireSeoFullAuditPriceApproval", () => {
  it("accepts the current cost-plus terms", () => {
    expect(() =>
      requireSeoFullAuditPriceApproval(fullAudit({ fullAuditPrice: price })),
    ).not.toThrow();
  });

  // SOKD-483: agents read maxCredits as a spending cap and were told the price changed.
  it("names fullAuditPrice.maxCredits instead of saying the price changed", () => {
    const error = refusal(
      fullAudit({
        fullAuditPrice: seoFullAuditPrice(SEO_FULL_AUDIT_CREDITS),
      }),
    );
    expect(error.status).toBe(409);
    expect(error.message).toContain("Leave out fullAuditPrice.maxCredits");
    expect(error.message).not.toContain("price changed");
  });

  it("tells a caller without a price which fullAuditPrice to send", () => {
    const error = refusal(fullAudit({}));
    expect(error.status).toBe(409);
    expect(error.message).toContain("fullAuditPrice");
    expect(error.message).not.toMatch(/cost_plus|markupPercent|50%/);
    expect(error.message).toContain(
      `"minimumCredits": ${SEO_FULL_AUDIT_CREDITS}`,
    );
  });

  it("keeps the stale-price refusal for a client that sends the old fixed credits", () => {
    const error = refusal(
      fullAudit({ fullAuditCredits: SEO_FULL_AUDIT_CREDITS }),
    );
    expect(error.status).toBe(409);
    expect(error.message).toContain("price changed");
  });
});

it("names the least one scheduled run costs, and nothing for terms without a minimum", () => {
  expect(seoApprovedMinimumCredits(fullAudit({ fullAuditPrice: price }))).toBe(
    SEO_FULL_AUDIT_CREDITS,
  );
  expect(
    seoApprovedMinimumCredits(
      fullAudit({ kind: "audit_lite", lightAudit: true }),
    ),
  ).toBe(SEO_LIGHT_AUDIT_MIN_CREDITS);
  // Schedules saved before the cost-plus price still run on their old budget.
  expect(seoApprovedMinimumCredits(fullAudit({}))).toBeUndefined();
  expect(
    seoApprovedMinimumCredits(fullAudit({ kind: "page_check" })),
  ).toBeUndefined();
});

it("requires the full bundled minimum before admission and refuses repeated or capped countries", async () => {
  const { requestSeoAnalysisSchema } = await import(
    "@/schemas/project-seo.schema"
  );
  const { seoAnalysisAdmissionCredits } = await import("./analysis-price");
  const at = { countryCode: "AT", languageCode: "de" };
  const terms = {
    ...price,
    version: 2,
    markets: [at],
    marketMinimumCredits: 500,
  };
  const input = {
    kind: "audit_full",
    countryCode: "DE",
    languageCode: "de",
    idempotencyKey: "approval",
    fullAuditPrice: terms,
  };
  const valid = requestSeoAnalysisSchema.parse(input);
  expect(seoAnalysisAdmissionCredits(valid, 1)).toBe(1250);
  for (const change of [
    { markets: [at, at] },
    { markets: [{ ...at, countryCode: "DE" }] },
    { maxCredits: 750 },
    { marketMinimumCredits: 100 },
    { markupPercent: 25 },
    { markets: [{ ...at, languageCode: "fr" }] },
  ])
    expect(
      requestSeoAnalysisSchema.safeParse({
        ...input,
        fullAuditPrice: { ...terms, ...change },
      }).success,
    ).toBe(false);
});

it("maps estimates to the same worker terms as valid legacy clients, never accepting a custom rate", async () => {
  const { seoFullAuditApprovalSchema, requestSeoCrawlNextSchema } =
    await import("@/schemas/seo-audit-price.schema");
  const single = { kind: "estimate", version: 1, minimumCredits: 750 };
  const extras = {
    version: 2,
    marketMinimumCredits: 500,
    markets: [
      { countryCode: "ES", languageCode: "es" },
      { countryCode: "DE", languageCode: "de" },
    ],
  };
  for (const extra of [{}, extras]) {
    const expected = { ...price, ...extra };
    expect(seoFullAuditApprovalSchema.parse({ ...single, ...extra })).toEqual(
      expected,
    );
    expect(seoFullAuditApprovalSchema.parse(expected)).toEqual(expected);
    expect(
      seoFullAuditApprovalSchema.safeParse({
        ...single,
        ...extra,
        markupPercent: 0,
      }).success,
    ).toBe(false);
    expect(
      seoFullAuditApprovalSchema.safeParse({ ...expected, markupPercent: 0 })
        .success,
    ).toBe(false);
  }
  const crawl = { continues: "a".repeat(64), idempotencyKey: "crawl-price" };
  const worker = { ...price, minimumCredits: 100 };
  for (const approved of [{ ...single, minimumCredits: 100 }, worker]) {
    expect(
      requestSeoCrawlNextSchema.parse({ ...crawl, price: approved }).price,
    ).toEqual(worker);
  }
  expect(
    requestSeoCrawlNextSchema.safeParse({ ...crawl, price: single }).success,
  ).toBe(false);
});
