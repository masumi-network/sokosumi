import { expect, it } from "vitest";
import { seoMarketEvidence } from "./seo-markets-model";
import { seoTestCheckedAudit } from "./seo-test-fixture";

it("joins historical country rows to the audited task and pages; excludes domestic and unobserved markets", () => {
  const data = seoTestCheckedAudit();
  data.observations[0] = {
    ...data.observations[0],
    kind: "audit_full",
    sourceTaskId: "old-audit",
  };
  const row = (key: string, impressions: number) => ({
    key,
    impressions,
    clicks: 0,
    averagePosition: 2,
    ctr: 0,
  });
  const owner = {
    taskId: "old-audit",
    propertyId: "example.com",
    pageUrls: [data.pages[0].url],
    measuredPages: [],
    from: new Date("2026-01-01"),
    to: new Date("2026-01-28"),
    opportunities: [],
    previous: null,
    queries: null,
    coverage: "complete" as const,
    impressions: 22,
    clicks: 0,
    ctr: 0,
    averagePosition: 2,
    countries: {
      rows: [
        row("US", 12),
        row("DE", 4),
        row("GB", 6),
        row("NO", 0),
        row("ZZZ", 8),
        row("XKX", 3),
      ],
      truncated: false,
      rowLimit: 10,
    },
  };
  data.auditSearchConsole = [owner];
  const result = seoMarketEvidence(data);
  expect(result.foreign.map((row) => row.key)).toEqual(["GB", "DE", "XKX"]);
  expect(result.primaryCountryCode).toBe("US");
  expect(result.primaryShare).toBeCloseTo(12 / 25, 5);
  expect(result.internationalShare).toBeCloseTo(13 / 25, 5);
  expect(result.foreign[0]?.share).toBeCloseTo(6 / 25, 5);
  // Search Console names no country for ZZZ: the shares leave it out and say how much. XKX names a country.
  expect(result.unidentifiedImpressions).toBe(8);
  data.auditSearchConsole = [
    { ...owner, pageUrls: [data.pages[0].url, "https://elsewhere.example/"] },
  ];
  expect(seoMarketEvidence(data).evidence).toBeUndefined();
  data.auditSearchConsole = [{ ...owner, taskId: "other-audit" }];
  expect(seoMarketEvidence(data).evidence).toBeUndefined();
  // A Kosovo audit (XK) finds its own Search Console row (XKX): it is the primary row, not a foreign one.
  data.auditSearchConsole = [owner];
  data.observations[0] = { ...data.observations[0], countryCode: "XK" };
  const kosovo = seoMarketEvidence(data);
  expect(kosovo.primaryRow?.key).toBe("XKX");
  expect(kosovo.foreign.map((row) => row.key)).toEqual(["US", "GB", "DE"]);
});
