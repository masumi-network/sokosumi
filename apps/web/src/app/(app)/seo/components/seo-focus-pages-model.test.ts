import { describe, expect, it } from "vitest";
import {
  seoDefaultFocusPageIds,
  seoFocusPlan,
  seoFocusSite,
  seoPagesByHost,
  seoSelectedFocusPageIds,
  seoSendsFocusPages,
  seoToggleFocusPage,
} from "./seo-focus-pages-model";
import { seoTestWorkspace } from "./seo-test-fixture";

function hosts() {
  const workspace = seoTestWorkspace();
  const [home] = workspace.pages;
  const page = (id: string, url: string, day: number, related = false) => ({
    ...home,
    id,
    url,
    relationship: related ? ("related" as const) : ("primary" as const),
    relatedToPageId: related ? home.id : null,
    createdAt: new Date(`2026-01-0${day}T12:00:00Z`),
  });
  // Added before the home page, so the oldest selected page is a related one.
  workspace.pages = [
    page("pricing", "https://example.com/pricing", 1, true),
    { ...home, createdAt: new Date("2026-01-02T12:00:00Z") },
    page("blog", "https://blog.example.com/", 3),
    page("shop", "https://shop.example.com/", 4),
  ];
  workspace.scope.pageIds = workspace.pages.map((item) => item.id);
  return { workspace, home: home.id };
}

describe("SEO focus pages", () => {
  it("opens on the first selected page that stands alone, else the first selected page", () => {
    const { workspace, home } = hosts();
    expect(seoDefaultFocusPageIds(workspace)).toEqual([home]);
    workspace.scope.pageIds = ["pricing"];
    expect(seoDefaultFocusPageIds(workspace)).toEqual(["pricing"]);
  });

  it("distinguishes focus pages with different query strings", () => {
    const urls = [
      "https://example.com/?lang=en",
      "https://example.com/?lang=de",
    ];
    expect(urls.map((url) => seoFocusSite(url, urls))).toEqual([
      "example.com/?lang=en",
      "example.com/?lang=de",
    ]);
  });

  it("names the protocol of focus pages that differ only in it", () => {
    const urls = ["http://example.com/", "https://example.com/"];
    expect(urls.map((url) => seoFocusSite(url, urls))).toEqual([
      "http://example.com/",
      "https://example.com/",
    ]);
    // The same page twice needs no protocol.
    const twice = ["https://example.com/", "https://example.com/"];
    expect(twice.map((url) => seoFocusSite(url, twice))).toEqual([
      "example.com/",
      "example.com/",
    ]);
  });

  it("adds focus pages up to three and keeps the last one", () => {
    let focus = ["a"];
    for (const id of ["b", "c", "d"])
      focus = seoToggleFocusPage(focus, id, true);
    expect(focus).toEqual(["a", "b", "c"]);
    focus = seoToggleFocusPage(focus, "a", false);
    focus = seoToggleFocusPage(focus, "b", false);
    expect(seoToggleFocusPage(focus, "c", false)).toEqual(["c"]);
  });

  it("drops a focus page that left the selection, so the plan never reads it", () => {
    const { workspace, home } = hosts();
    workspace.scope.pageIds = [home, "blog"];
    const focus = seoSelectedFocusPageIds(workspace, ["shop", home, "gone"]);
    expect(focus).toEqual([home]);
    expect(seoFocusPlan(workspace, focus).audits).toHaveLength(1);
  });

  it("prices each focus page as a full audit and checks the other sites for free", () => {
    const { workspace, home } = hosts();
    const one = seoFocusPlan(workspace, [home]);
    expect(one.audits).toEqual([
      { focusPageId: home, pageIds: [home, "pricing"] },
    ]);
    expect(one.pageCheckPages.map((page) => page.id)).toEqual(["blog", "shop"]);
    expect(one.credits).toBe(750);
    expect(seoFocusPlan(workspace, [home, "blog"]).credits).toBe(1500);
  });

  it("names no focus page for a one-site audit that starts on its first page, so the sitemap choice stays", () => {
    const { workspace, home } = hosts();
    workspace.scope.pageIds = [home, "pricing"];
    // The related page is the oldest, so Core would start on it: the home page must be named.
    expect(seoSendsFocusPages(workspace, [home])).toBe(true);
    expect(seoSendsFocusPages(workspace, ["pricing"])).toBe(false);
    workspace.scope.pageIds = [home, "pricing", "blog"];
    expect(seoSendsFocusPages(workspace, ["pricing"])).toBe(true);
  });

  it("groups apex and www. pages under one site host and keeps single-audit mode", () => {
    const workspace = seoTestWorkspace();
    const [home] = workspace.pages;
    workspace.pages = [
      {
        ...home,
        id: "apex",
        url: "https://example.com/",
        createdAt: new Date("2026-01-01T12:00:00Z"),
      },
      {
        ...home,
        id: "www",
        url: "https://www.example.com/features",
        createdAt: new Date("2026-01-02T12:00:00Z"),
      },
    ];
    workspace.scope.pageIds = ["apex", "www"];
    expect(
      seoPagesByHost(workspace).map((group) => [
        group.host,
        group.pages.map((p) => p.id),
      ]),
    ).toEqual([["example.com", ["apex", "www"]]]);
    expect(seoSendsFocusPages(workspace, ["apex"])).toBe(false);
  });
});
