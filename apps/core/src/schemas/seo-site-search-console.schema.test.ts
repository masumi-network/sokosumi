import { describe, expect, it } from "vitest";
import { seoIndexCoverageSchema } from "./seo-site-search-console.schema";

const row = (lastCrawlTime: string | null) => ({
  url: "https://example.com/a",
  verdict: "PASS",
  coverageState: "Submitted and indexed",
  lastCrawlTime,
  googleCanonical: null,
  userCanonical: null,
});
const coverage = (lastCrawlTime: string | null) => ({
  property: "sc-domain:example.com",
  batch: 0,
  batches: 1,
  total: 1,
  counts: { "Submitted and indexed": 1 },
  rows: [row(lastCrawlTime)],
  coverage: [],
});

describe("index coverage lastCrawlTime", () => {
  it.each([
    "2026-10-14T08:12:30Z",
    "2026-10-14T08:12:30.123456789Z",
    "2026-10-14T08:12:30+02:00",
    null,
  ])("accepts the instant Google returns: %s", (value) => {
    expect(seoIndexCoverageSchema.safeParse(coverage(value)).success).toBe(
      true,
    );
  });

  it.each(["not a time", "2026-10-14", "x".repeat(400)])(
    "rejects text that is no instant: %s",
    (value) => {
      expect(seoIndexCoverageSchema.safeParse(coverage(value)).success).toBe(
        false,
      );
    },
  );
});
