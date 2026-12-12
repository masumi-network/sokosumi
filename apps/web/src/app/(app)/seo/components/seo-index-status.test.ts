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
  it("takes seo-bot's answer only for a page the audit did not review", () => {
    const noindex = {
      ...page,
      verdict: "NEUTRAL" as const,
      coverageState: "Excluded by 'noindex' tag",
      derived: { fine: true },
    } as Parameters<typeof seoIndexPageFine>[0];
    const issue = { status: "issue", evidence: [] } as unknown as Parameters<
      typeof seoIndexPageFine
    >[1][number];
    expect(seoIndexPageFine(noindex, [])).toBe(true);
    // seo-bot never sees the audit's note that the page should be indexed.
    expect(seoIndexPageFine(noindex, [issue])).toBe(false);
  });
});
