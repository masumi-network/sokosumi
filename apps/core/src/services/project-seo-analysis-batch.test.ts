import { randomUUID } from "node:crypto";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import { conflict } from "@/helpers/error";
import type { RequestSeoAnalysis } from "@/schemas/project-seo.schema";
import {
  seoAnalysisBatchChildren,
  seoBatchChildError,
} from "./project-seo-analysis-batch";

const [aHome, aPricing, bHome] = [randomUUID(), randomUUID(), randomUUID()];
const pages = [
  { id: aHome, url: "https://a.example.test/" },
  { id: aPricing, url: "https://a.example.test/pricing" },
  { id: bHome, url: "https://b.example.test/" },
];
const request = (extra: Partial<RequestSeoAnalysis>) =>
  ({
    kind: "audit_full",
    pageIds: pages.map((page) => page.id),
    primaryPageIds: [aHome, bHome],
    countryCode: "US",
    languageCode: "en",
    idempotencyKey: "focus-property-batch",
    ...extra,
  }) as RequestSeoAnalysis;
const propertyOf = (children: ReturnType<typeof seoAnalysisBatchChildren>) =>
  Object.fromEntries(
    children.map((child) => [
      child.focusPageId,
      child.input.searchConsolePropertyId,
    ]),
  );

describe("sibling pages of a focus page audit", () => {
  it("keeps a selected Analytics property on one site even when both sites have a homepage", () => {
    const analytics = {
      requireAnalytics: true as const,
      analyticsPropertyId: "properties/123",
    };
    expect(() => seoAnalysisBatchChildren(request(analytics), pages)).toThrow(
      /one site/,
    );
    const sameSite = seoAnalysisBatchChildren(
      request({ ...analytics, primaryPageIds: [aHome, aPricing] }),
      pages,
    );
    expect(
      sameSite
        .filter((child) => child.focusPageId)
        .map((child) => child.input.analyticsPropertyId),
    ).toEqual(["properties/123", "properties/123"]);
    expect(
      sameSite.find((child) => !child.focusPageId)?.input.analyticsPropertyId,
    ).toBeUndefined();
  });

  it("refuses a batch whose audit would leave out more pages than the worker accepts", () => {
    // All pages of one site: the worker accepts at most 10 excluded pages per audit.
    const site = Array.from({ length: 13 }, (_, index) => ({
      id: randomUUID(),
      url: `https://a.example.test/page-${index}`,
    }));
    expect(() =>
      seoAnalysisBatchChildren(
        request({
          pageIds: undefined,
          primaryPageIds: [site[0]!.id, site[1]!.id, site[2]!.id],
        }),
        site,
      ),
    ).toThrow("Select fewer pages of one site for focus-page audits");
  });

  it("sends no sibling pages to an audit that is full, so three full audits of one site start", () => {
    const focus = Array.from({ length: 3 }, (_, index) => ({
      id: randomUUID(),
      url: `https://a.example.test/focus-${index}`,
    }));
    // Nine secondary pages for each focus page: each audit reads 10 pages and adds none.
    const secondary = Array.from({ length: 27 }, (_, index) => ({
      id: randomUUID(),
      url: `https://a.example.test/page-${index}`,
      relatedToPageId: focus[index % 3]!.id,
    }));
    const children = seoAnalysisBatchChildren(
      request({
        pageIds: undefined,
        primaryPageIds: focus.map((page) => page.id),
      }),
      [...focus, ...secondary],
    );
    expect(
      children.map((child) => [child.pages.length, child.excludePageUrls]),
    ).toEqual([
      [10, undefined],
      [10, undefined],
      [10, undefined],
    ]);
  });
});

describe("Search Console property of each focus page audit", () => {
  it("uses the property chosen for a focus page, else the shared property where it covers the audit", () => {
    const children = seoAnalysisBatchChildren(
      request({
        searchConsolePropertyId: "sc-domain:a.example.test",
        focusSearchConsoleProperties: [
          { pageId: bHome, propertyId: "https://b.example.test/" },
        ],
      }),
      pages,
    );
    expect(propertyOf(children)).toEqual({
      [aHome]: "sc-domain:a.example.test",
      [bHome]: "https://b.example.test/",
    });
    expect(children[0]?.input).not.toHaveProperty(
      "focusSearchConsoleProperties",
    );
  });

  it("leaves an audit the shared property does not cover to the property Core can choose alone", () => {
    expect(
      propertyOf(
        seoAnalysisBatchChildren(
          request({ searchConsolePropertyId: "sc-domain:a.example.test" }),
          pages,
        ),
      ),
    ).toEqual({ [aHome]: "sc-domain:a.example.test", [bHome]: undefined });
  });

  it("names the focus page and its site when its audit needs a property choice", () => {
    const [, b] = seoAnalysisBatchChildren(request({}), pages);
    const error = seoBatchChildError(
      conflict("Choose a Search Console property.", {
        kind: CORE_API_ERROR_KINDS.SEO_GSC_PROPERTY,
        extensions: { searchConsolePropertyIds: ["https://b.example.test/"] },
      }),
      b!,
    );
    expect(error).toMatchObject({
      status: 409,
      message: "Choose a Search Console property. Site: b.example.test.",
      cause: {
        kind: CORE_API_ERROR_KINDS.SEO_GSC_PROPERTY,
        extensions: {
          focusPageId: bHome,
          searchConsolePropertyIds: ["https://b.example.test/"],
        },
      },
    });
  });
});

describe("focus pages of one batch", () => {
  it("refuses two encodings of one URL before they start two paid audits", () => {
    const encoded = randomUUID();
    const about = randomUUID();
    const scope = [
      ...pages,
      { id: about, url: "https://a.example.test/about" },
      { id: encoded, url: "https://a.example.test/%61bout" },
    ];
    expect(() =>
      seoAnalysisBatchChildren(
        request({
          pageIds: scope.map((page) => page.id),
          primaryPageIds: [about, encoded],
        }),
        scope,
      ),
    ).toThrow(
      expect.objectContaining({
        status: 400,
        message:
          "Select each audit page once, including equivalent URL encodings",
      }),
    );
  });

  it("refuses two encodings of one URL that the free page check would read twice", () => {
    const about = randomUUID();
    const encoded = randomUUID();
    const scope = [
      ...pages,
      // No focus page on this host: both pages go to the page check, not to a full audit.
      { id: about, url: "https://c.example.test/about" },
      { id: encoded, url: "https://c.example.test/%61bout" },
    ];
    expect(() =>
      seoAnalysisBatchChildren(
        request({ pageIds: scope.map((page) => page.id) }),
        scope,
      ),
    ).toThrow(
      expect.objectContaining({
        status: 400,
        message:
          "Select each audit page once, including equivalent URL encodings",
      }),
    );
  });
});
