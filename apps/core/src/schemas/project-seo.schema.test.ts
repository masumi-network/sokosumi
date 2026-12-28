import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createSeoMonitorSchema,
  requestSeoAnalysisSchema,
  seoDateSchema,
} from "./project-seo.schema";
import { seoProductCompetitorSchema } from "./project-seo-product-competitors.schema";

describe("SEO calendar date", () => {
  it("accepts exactly the dates a Date round trip accepts", () => {
    const roundTrip = (value: string) => {
      const date = new Date(`${value}T00:00:00Z`);
      return (
        Number.isFinite(date.getTime()) &&
        date.toISOString().slice(0, 10) === value
      );
    };
    for (const year of ["0000", "0004", "1900", "2000", "2024", "2026", "9999"])
      for (let month = 0; month <= 13; month++)
        for (let day = 0; day <= 32; day++) {
          const value = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          expect(seoDateSchema.safeParse(value).success, value).toBe(
            roundTrip(value),
          );
        }
  });

  it("refuses a value that is not a plain YYYY-MM-DD date", () => {
    for (const value of [
      "",
      "2026-1-01",
      "2026-01-1",
      "26-01-01",
      "02026-01-01",
      "+2026-01-01",
      "2026/01/01",
      "2026.01.01",
      "2026-01-01T00:00:00Z",
      " 2026-01-01",
      "2026-01-01 ",
      "2026-01-01\n",
      "abcd-ef-gh",
      "2026-0a-01",
      "２０２６-01-01",
    ])
      expect(
        seoDateSchema.safeParse(value).success,
        JSON.stringify(value),
      ).toBe(false);
  });
});

describe("SEO analysis request", () => {
  it("refuses a full-audit USD limit below one page's reserve, as the worker does", () => {
    const request = (usd: number) =>
      requestSeoAnalysisSchema.safeParse({
        kind: "audit_full",
        scopeId: randomUUID(),
        expectedScopeVersion: 1,
        countryCode: "US",
        languageCode: "en",
        idempotencyKey: "full-audit-limit-test",
        fullAuditLimits: { usd, seconds: 900 },
      }).success;
    expect(request(0.32)).toBe(false);
    expect(request(0.33)).toBe(true);
  });

  it("uses the worker time ceiling for full audits", () => {
    const request = (seconds: number) =>
      requestSeoAnalysisSchema.safeParse({
        kind: "audit_full",
        scopeId: randomUUID(),
        expectedScopeVersion: 1,
        countryCode: "US",
        languageCode: "en",
        idempotencyKey: "full-audit-time-test",
        fullAuditLimits: { usd: 5, seconds },
      }).success;
    expect(request(3_600)).toBe(true);
    expect(request(3_601)).toBe(true);
    expect(request(5_400)).toBe(true);
    expect(request(5_401)).toBe(false);
  });
});

describe("Google Analytics approval", () => {
  it("requires a selected property and full access when the audit depends on Analytics", () => {
    const analysis = {
      kind: "audit_full",
      pageIds: [randomUUID()],
      countryCode: "US",
      languageCode: "en",
      idempotencyKey: "analytics-approval",
      requireAnalytics: true,
    };
    const selected = { ...analysis, analyticsPropertyId: "properties/123" };
    expect(requestSeoAnalysisSchema.safeParse(analysis).success).toBe(false);
    expect(requestSeoAnalysisSchema.safeParse(selected).success).toBe(true);
    expect(
      requestSeoAnalysisSchema.safeParse({
        ...selected,
        allowLimitedAudit: true,
      }).success,
    ).toBe(false);
    expect(
      requestSeoAnalysisSchema.safeParse({ ...selected, kind: "page_check" })
        .success,
    ).toBe(false);
  });
});

describe("SEO focus page properties", () => {
  it("accepts one property for each focus page only", () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const issues = (extra: Record<string, unknown>) =>
      requestSeoAnalysisSchema
        .safeParse({
          kind: "audit_full",
          pageIds: [a, b],
          countryCode: "US",
          languageCode: "en",
          idempotencyKey: "focus-property-test",
          ...extra,
        })
        .error?.issues.map((issue) => issue.path);
    const entry = (pageId: string) => ({
      pageId,
      propertyId: "sc-domain:a.test",
    });
    expect(
      issues({
        primaryPageIds: [a, b],
        focusSearchConsoleProperties: [entry(b)],
      }),
    ).toBeUndefined();
    for (const extra of [
      { focusSearchConsoleProperties: [entry(a)] },
      { primaryPageIds: [a], focusSearchConsoleProperties: [entry(b)] },
      {
        primaryPageIds: [a, b],
        focusSearchConsoleProperties: [entry(a), entry(a)],
      },
    ])
      expect(issues(extra)).toEqual([["focusSearchConsoleProperties"]]);
  });
});

describe("SEO monitor request", () => {
  it("refuses focus pages, which only a one-off full audit uses", () => {
    const pageId = randomUUID();
    const monitor = (extra: Record<string, unknown>) =>
      createSeoMonitorSchema.safeParse({
        operationId: randomUUID(),
        rule: {
          expr: "0 9 * * *",
          timezone: "UTC",
          endsMode: "NEVER",
          targetRunCount: null,
        },
        analysis: {
          kind: "audit_full",
          pageIds: [pageId],
          countryCode: "US",
          languageCode: "en",
          idempotencyKey: "monitor-focus-test",
          ...extra,
        },
      });
    expect(monitor({}).success).toBe(true);
    expect(
      monitor({ primaryPageIds: [pageId] }).error?.issues.map(
        (issue) => issue.path,
      ),
    ).toEqual([["analysis", "primaryPageIds"]]);
  });
});

describe("SEO product competitor schema", () => {
  it("parses audit-detected and project-tracked product competitors", () => {
    const parsed = seoProductCompetitorSchema.parse({
      id: randomUUID(),
      name: "AlDente",
      host: "apphousekitchen.com",
      websiteUrl: "https://apphousekitchen.com/",
      pricingUrl: null,
      source: "both",
      priceModel: "freemium",
      priceQuote: "Free & Pro",
      estimatedMonthlyVisits: 10710,
      keywordCount: 68,
      trackedCompetitorId: null,
      auditStatus: "product",
    });
    expect(parsed.name).toBe("AlDente");
    expect(parsed.pricingUrl).toBeNull();
    expect(parsed.auditStatus).toBe("product");
  });
});
