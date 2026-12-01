import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createSeoMonitorSchema,
  requestSeoAnalysisSchema,
} from "./project-seo.schema";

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
