import { describe, expect, it } from "vitest";
import {
  isSeoStatisticsGapNote,
  SEO_STATISTICS_QUERY_FAILED_NOTE,
  SEO_STATISTICS_QUERY_ROWS_ANONYMIZED_NOTE,
  SEO_STATISTICS_SEARCH_CONSOLE_FINAL_DATA_NOTE,
  seoStatisticsKeywordRowsCutNote,
  seoStatisticsKeywordsLeftOutNote,
  seoStatisticsQueryRowsCutNote,
  seoStatisticsScopeNote,
} from "./seo-statistics-notes";

describe("isSeoStatisticsGapNote", () => {
  it.each([
    SEO_STATISTICS_SEARCH_CONSOLE_FINAL_DATA_NOTE,
    SEO_STATISTICS_QUERY_ROWS_ANONYMIZED_NOTE,
    seoStatisticsScopeNote(10, 12),
    seoStatisticsQueryRowsCutNote(500),
  ])("reads a routine or repeated note as no gap: %s", (note) => {
    expect(isSeoStatisticsGapNote(note)).toBe(false);
  });

  it.each([
    SEO_STATISTICS_QUERY_FAILED_NOTE,
    seoStatisticsKeywordRowsCutNote(25000),
    seoStatisticsKeywordsLeftOutNote(["kw (US)"], 25, 3),
    "A note from another writer.",
    `${seoStatisticsQueryRowsCutNote(500)} More.`,
  ])("reads any other note as a gap: %s", (note) => {
    expect(isSeoStatisticsGapNote(note)).toBe(true);
  });
});

describe("seoStatisticsKeywordsLeftOutNote", () => {
  const LEAD =
    "Daily positions are read for at most 25 tracked keywords in 3 countries Search Console can filter by, per sync. Not read this time: ";

  it("doubles a quote inside a name", () => {
    expect(
      seoStatisticsKeywordsLeftOutNote(['say "hi" (US)', "kw (DE)"], 25, 3),
    ).toBe(`${LEAD}"say ""hi"" (US)", "kw (DE)".`);
  });

  it("counts the names that do not fit in one note", () => {
    // 300 names of 20 characters do not fit in one 2000-character note.
    const many = Array.from(
      { length: 300 },
      (_, index) => `keyword ${String(index).padStart(5, "0")} (US)`,
    );
    const note = seoStatisticsKeywordsLeftOutNote(many, 25, 3);
    const named = note.match(/"[^"]+"/g) ?? [];
    expect(note.length).toBeLessThanOrEqual(2000);
    expect(named.length).toBeGreaterThan(0);
    expect(note.endsWith(` and ${300 - named.length} more.`)).toBe(true);
    // Not even the first name fits.
    expect(seoStatisticsKeywordsLeftOutNote(["x".repeat(2000)], 25, 3)).toBe(
      `${LEAD} and 1 more.`,
    );
  });
});
