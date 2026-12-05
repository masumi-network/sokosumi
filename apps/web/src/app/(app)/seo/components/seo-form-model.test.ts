import { describe, expect, it } from "vitest";
import {
  allowedSeoAnalysisKinds,
  analysisSeoBody,
  defaultFullAuditSeconds,
  editSeoCommand,
  SEO_NO_RELATED_PAGE,
  seoAnalysisMaxCredits,
  seoMainPageId,
} from "./seo-form-model";
import {
  SEO_TEST_PAGE,
  SEO_TEST_SCOPE,
  seoTestWorkspace,
} from "./seo-test-fixture";

function analysisForm() {
  const form = new FormData();
  for (const [name, value] of Object.entries({
    kind: "rankings",
    countryCode: "DE",
    languageCode: "de",
    keywords: "stablecoins\nagent payments",
  }))
    form.set(name, value);
  form.append("devices", "mobile");
  form.append("devices", "desktop");
  return form;
}
describe("SEO form intent", () => {
  it("keeps the original keyword identity and version when its target page changes", () => {
    const workspace = seoTestWorkspace();
    const original = {
      id: "saved-keyword",
      keyword: "Original keyword",
      countryCode: "DE",
      languageCode: "de",
      pageUrl: workspace.pages[0].url,
      targetPageId: workspace.pages[0].id,
      saved: true,
      source: "saved",
      volume: null,
      intent: null,
      difficulty: null,
      clicks: null,
      conversion: null,
      feature: null,
      device: null,
      position: null,
      positionStatus: "unavailable" as const,
      checkedResults: null,
      observedAt: null,
      observationId: null,
      priority: "medium" as const,
      version: 3,
    };
    const form = new FormData();
    form.set("keyword", "A changed identity must be ignored");
    form.set("countryCode", "US");
    form.set("languageCode", "en");
    form.set("pageId", "another-page");
    form.set("priority", "high");
    expect(editSeoCommand("edit_keyword", form, workspace, original)).toEqual({
      kind: "save_keyword",
      body: {
        keyword: original.keyword,
        countryCode: "DE",
        languageCode: "de",
        pageId: "another-page",
        saved: true,
        priority: "high",
        expectedVersion: 3,
      },
    });
    form.set("pageId", "no-target-page");
    expect(
      editSeoCommand("edit_keyword", form, workspace, original).body,
    ).toMatchObject({ pageId: null, expectedVersion: 3 });
  });

  it("uses the worker's bounded time envelope for related-page audits", () => {
    expect(defaultFullAuditSeconds(2)).toBe(1170);
    expect(defaultFullAuditSeconds(10)).toBe(2850);
    expect(defaultFullAuditSeconds(100)).toBe(3600);
  });
  it("keeps selected group authority, market and the explicit request budget", () => {
    expect(analysisSeoBody(analysisForm(), seoTestWorkspace())).toMatchObject({
      scopeId: SEO_TEST_SCOPE,
      expectedScopeVersion: 2,
      countryCode: "DE",
      languageCode: "de",
      maxProviderCalls: 4,
      keywords: ["stablecoins", "agent payments"],
    });
  });
  it("never sends an executor identity from form data", () => {
    const form = analysisForm();
    form.set("coworkerId", "untrusted-task-worker");
    expect(analysisSeoBody(form, seoTestWorkspace())).not.toHaveProperty(
      "coworkerId",
    );
  });
  it.each(["rankings", "links", "audit_full", "audit_lite"])(
    "rejects unsupported paid %s even if form data includes it",
    (kind) => {
      const form = analysisForm();
      form.set("kind", kind);
      form.set("keywords", "stablecoins");
      if (kind === "audit_lite") form.append("analyses", "keyword.refresh");
      const workspace = seoTestWorkspace();
      workspace.availableActions.canUsePaidSearchData = false;
      expect(() => analysisSeoBody(form, workspace)).toThrow();
      delete workspace.availableActions.canUsePaidSearchData;
      expect(() => analysisSeoBody(form, workspace)).toThrow();
    },
  );
  it("rejects ambiguous full audits and broad scopes before requesting paid work", () => {
    const form = analysisForm();
    form.set("kind", "audit_full");
    expect(() => analysisSeoBody(form, seoTestWorkspace())).toThrow();
    form.set("kind", "rankings");
    expect(() =>
      analysisSeoBody(form, {
        ...seoTestWorkspace(),
        scope: {
          ...seoTestWorkspace().scope,
          pageIds: Array(11).fill(SEO_TEST_PAGE),
        },
      }),
    ).toThrow();
    form.set("keywords", "x".repeat(81));
    expect(() => analysisSeoBody(form, seoTestWorkspace())).toThrow();
  });
  it("sends the worker-compatible USD 5 and 90-minute envelope", () => {
    const form = analysisForm();
    form.set("kind", "audit_full");
    form.set("keywords", "stablecoins");
    const workspace = seoTestWorkspace();
    workspace.scope.pageIds.push("a658c5bb-3084-4b26-81ee-b3208ee5ab61");
    const body = analysisSeoBody(form, workspace);
    expect(body.fullAuditLimits).toEqual({ usd: 5, seconds: 5_400 });
    expect(body.maxProviderCalls).toBeUndefined();
  });
  it("asks for exactly the requests a focused check makes, and none for a page check", () => {
    const form = analysisForm();
    // Two keywords on two devices.
    expect(analysisSeoBody(form, seoTestWorkspace()).maxProviderCalls).toBe(4);
    form.set("kind", "page_check");
    expect(analysisSeoBody(form, seoTestWorkspace()).maxProviderCalls).toBe(0);
  });

  it("refuses a check that needs more requests than Core allows", () => {
    const form = analysisForm();
    form.set("kind", "links");
    form.set(
      "competitorUrls",
      Array.from(
        { length: 100 },
        (_, index) => `https://c${index}.example/`,
      ).join("\n"),
    );
    expect(() => analysisSeoBody(form, seoTestWorkspace())).toThrow(RangeError);
  });

  it("keeps Audit Lite modules explicit and omits unused prefilled competitors", () => {
    const form = analysisForm();
    form.set("kind", "page_check");
    form.set("competitorUrls", "https://competitor.example/");
    expect(analysisSeoBody(form, seoTestWorkspace()).competitorUrls).toEqual(
      [],
    );
    form.set("kind", "audit_lite");
    form.append("analyses", "page.inspect");
    form.append("analyses", "links.refresh");
    const body = analysisSeoBody(form, seoTestWorkspace());
    expect(body.analyses).toEqual(["page.inspect", "links.refresh"]);
    expect(body.keywords).toEqual([]);
    expect(body.competitorUrls).toEqual(["https://competitor.example/"]);
  });
  it("sends the same limits for a full audit of one page, never the form's own", () => {
    const form = analysisForm();
    form.set("kind", "audit_full");
    form.set("keywords", "stablecoins");
    form.set("usd", "10");
    form.set("seconds", "120");
    const body = analysisSeoBody(form, seoTestWorkspace());
    expect(body.fullAuditLimits).toEqual({ usd: 5, seconds: 5_400 });
    expect(body.maxProviderCalls).toBeUndefined();
  });

  it("relates a new page to the chosen page, and to none when the user says it stands alone", () => {
    const workspace = seoTestWorkspace();
    const main = seoMainPageId(workspace);
    expect(main).toBe(workspace.pages[0].id);
    const form = new FormData();
    form.set("url", "https://example.com/pricing");
    form.set("relatedToPageId", main);
    expect(editSeoCommand("page", form, workspace).body).toMatchObject({
      relationship: "related",
      relatedToPageId: main,
    });
    form.set("relatedToPageId", SEO_NO_RELATED_PAGE);
    const alone = editSeoCommand("page", form, workspace).body;
    expect(alone).toMatchObject({ relationship: "primary" });
    expect(alone).not.toHaveProperty("relatedToPageId");
  });

  it("adds a page or competitor typed without https://", () => {
    const workspace = seoTestWorkspace();
    const form = new FormData();
    form.set("url", " example.com/pricing ");
    expect(editSeoCommand("page", form, workspace).body).toMatchObject({
      url: "https://example.com/pricing",
    });
    expect(editSeoCommand("competitor", form, workspace).body).toMatchObject({
      url: "https://example.com/pricing",
    });
  });

  it("takes the first page that stands alone as the main page", () => {
    const workspace = seoTestWorkspace();
    const [first] = workspace.pages;
    workspace.pages = [
      {
        ...first,
        id: "related",
        relationship: "related",
        relatedToPageId: first.id,
      },
      first,
    ];
    expect(seoMainPageId(workspace)).toBe(first.id);
    workspace.pages = [];
    expect(seoMainPageId(workspace)).toBe(SEO_NO_RELATED_PAGE);
  });

  it("edits a group with its known version and selected membership", () => {
    const form = new FormData();
    form.set("name", "Search pages");
    form.append("pageIds", SEO_TEST_PAGE);
    expect(editSeoCommand("edit_scope", form, seoTestWorkspace())).toEqual({
      kind: "update_scope",
      scopeId: SEO_TEST_SCOPE,
      body: {
        name: "Search pages",
        pageIds: [SEO_TEST_PAGE],
        expectedVersion: 2,
      },
    });
  });
  it("includes the existing version when saving a previously unsaved keyword", () => {
    const workspace = seoTestWorkspace();
    workspace.keywords.push({
      id: "saved",
      keyword: "Stablecoins",
      countryCode: "DE",
      languageCode: "de",
      pageUrl: "https://example.com/",
      targetPageId: SEO_TEST_PAGE,
      saved: false,
      source: "saved",
      volume: null,
      intent: null,
      difficulty: null,
      clicks: null,
      conversion: null,
      feature: null,
      device: null,
      position: null,
      positionStatus: "unavailable",
      checkedResults: null,
      observedAt: null,
      observationId: null,
      priority: "medium",
      version: 3,
    });
    const form = new FormData();
    for (const [name, value] of Object.entries({
      keyword: "stablecoins",
      countryCode: "de",
      languageCode: "de",
      pageId: SEO_TEST_PAGE,
      priority: "high",
    }))
      form.set(name, value);
    expect(editSeoCommand("keyword", form, workspace)).toMatchObject({
      kind: "save_keyword",
      body: {
        expectedVersion: 3,
        countryCode: "DE",
        saved: true,
        priority: "high",
      },
    });
  });
});

describe("seoAnalysisMaxCredits", () => {
  it("shows the ceiling Core checks, and none while a limit field is not a valid value", () => {
    expect(seoAnalysisMaxCredits({ kind: "free" })).toBe(0);
    expect(seoAnalysisMaxCredits({ kind: "requests", count: 20 })).toBe(150);
    // A half-typed field must not throw while the person types.
    expect(seoAnalysisMaxCredits({ kind: "requests", count: 2.5 })).toBeNull();
    expect(seoAnalysisMaxCredits({ kind: "requests", count: 101 })).toBeNull();
  });
});

describe("full-audit price approval", () => {
  it("sends no price terms from the browser, and never the old fixed price", () => {
    const form = analysisForm();
    form.set("kind", "audit_full");
    form.set("keywords", "stablecoins");
    // A stale or forged maximum field never reaches the approval.
    form.set("fullAuditMaxCredits", "750");
    const body = analysisSeoBody(form, seoTestWorkspace());
    expect(body).not.toHaveProperty("fullAuditPrice");
    expect(body).not.toHaveProperty("fullAuditCredits");
  });

  it("allows scheduled full-audit monitors when selected pages combine apex and www. on one site", () => {
    const workspace = seoTestWorkspace();
    const [home] = workspace.pages;
    workspace.pages = [
      { ...home, id: "apex", url: "https://example.com/" },
      { ...home, id: "www", url: "https://www.example.com/features" },
    ];
    workspace.scope.pageIds = ["apex", "www"];
    expect(allowedSeoAnalysisKinds(true, workspace, true)).toContain(
      "audit_full",
    );
    workspace.pages.push({
      ...home,
      id: "blog",
      url: "https://blog.example.com/",
    });
    workspace.scope.pageIds = ["apex", "www", "blog"];
    expect(allowedSeoAnalysisKinds(true, workspace, true)).not.toContain(
      "audit_full",
    );
  });
});
