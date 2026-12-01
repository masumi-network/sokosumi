import { describe, expect, it } from "vitest";
import {
  seoFirstPageCheckBody,
  seoPageFixCheckBody,
} from "./seo-first-check-model";
import {
  SEO_TEST_PAGE,
  SEO_TEST_SCOPE,
  seoTestWorkspace,
} from "./seo-test-fixture";

describe("seoFirstPageCheckBody", () => {
  it("asks a new audit for a free HTML check of its scope in the page's market", () => {
    const workspace = seoTestWorkspace();
    workspace.pages[0].url = "https://example.de/";
    expect(seoFirstPageCheckBody(workspace, "first-check-key")).toEqual({
      kind: "page_check",
      scopeId: SEO_TEST_SCOPE,
      expectedScopeVersion: 2,
      keywords: [],
      countryCode: "DE",
      languageCode: "de",
      devices: ["mobile", "desktop"],
      competitorUrls: [],
      maxProviderCalls: 0,
      idempotencyKey: "first-check-key",
    });
  });

  it("starts nothing when the workspace cannot request a check", () => {
    const workspace = seoTestWorkspace();
    workspace.availableActions.canRequestAnalysis = false;
    expect(seoFirstPageCheckBody(workspace, "first-check-key")).toBeNull();
  });

  it("checks one page only, in the market of the check that found the fix, whatever the scope holds", () => {
    const workspace = seoTestWorkspace();
    const other = {
      ...workspace.pages[0],
      id: "other-page",
      url: "https://example.com/pricing/",
    };
    workspace.pages.push(other);
    workspace.scope.pageIds.push(other.id);
    workspace.pages[0].url = "https://example.de/";
    const body = seoPageFixCheckBody(
      workspace,
      { pageId: SEO_TEST_PAGE, countryCode: "DE", languageCode: "de" },
      "fix-check-key",
    );
    // No page group: the audit's scope and its version stay out of the request.
    expect(body).not.toHaveProperty("scopeId");
    expect(body).not.toHaveProperty("expectedScopeVersion");
    expect(body).toEqual({
      kind: "page_check",
      pageIds: [SEO_TEST_PAGE],
      keywords: [],
      countryCode: "DE",
      languageCode: "de",
      devices: ["mobile", "desktop"],
      competitorUrls: [],
      maxProviderCalls: 0,
      idempotencyKey: "fix-check-key",
    });
  });

  it("starts no fix check when the workspace cannot request a check", () => {
    const workspace = seoTestWorkspace();
    workspace.availableActions.canRequestAnalysis = false;
    expect(
      seoPageFixCheckBody(
        workspace,
        { pageId: SEO_TEST_PAGE, countryCode: "US", languageCode: "en" },
        "fix-check-key",
      ),
    ).toBeNull();
  });
});
