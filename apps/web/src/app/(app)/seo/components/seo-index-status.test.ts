import { describe, expect, it } from "vitest";
import { seoIndexPageFine, seoOtherCanonical } from "./seo-index-status";

const page = {
  pageUrl: "https://example.com/a",
  verdict: "PASS" as const,
  coverageState: null,
  robotsTxtState: null,
  lastCrawlTime: null,
  googleCanonical: null,
  userCanonical: null,
};

describe("seoOtherCanonical", () => {
  it("names Google's canonical only when it differs from the one the page asks for", () => {
    const other = "https://example.com/b";
    expect(seoOtherCanonical(page)).toBeNull();
    expect(
      seoOtherCanonical({ ...page, googleCanonical: page.pageUrl }),
    ).toBeNull();
    // The page's own canonical tag points elsewhere and Google agrees.
    expect(
      seoOtherCanonical({
        ...page,
        googleCanonical: other,
        userCanonical: other,
      }),
    ).toBeNull();
    expect(seoOtherCanonical({ ...page, googleCanonical: other })).toBe(other);
  });
});

describe("seoIndexPageFine", () => {
  it("takes seo-bot's answer unless the audit reviewed the page on or after Google's read", () => {
    const noindex = {
      ...page,
      verdict: "NEUTRAL" as const,
      coverageState: "Excluded by 'noindex' tag",
      checkedAt: new Date("2026-12-10T08:00:00.000Z"),
      derived: { fine: true },
    } as Parameters<typeof seoIndexPageFine>[0];
    const issue = (checkedAt: string) =>
      ({ status: "issue", evidence: [], checkedAt }) as unknown as Parameters<
        typeof seoIndexPageFine
      >[1][number];
    const fine = (checkedAt?: string) => {
      const notes = checkedAt ? [issue(checkedAt)] : [];
      return seoIndexPageFine(noindex, notes, notes);
    };
    expect(fine()).toBe(true);
    // seo-bot never sees the audit's note that the page should be indexed.
    expect(fine("2026-12-10T23:00:00.000Z")).toBe(false);
    // A note from an earlier day describes an older Google result.
    expect(fine("2026-12-09T23:00:00.000Z")).toBe(true);
  });
});
