import { describe, expect, it } from "vitest";
import { seoAuditPlan } from "./seo-audit-plan.js";

const page = (id: string, url: string, relatedToPageId?: string) => ({
  id,
  url,
  relatedToPageId,
});

describe("seoAuditPlan", () => {
  it("gives each host its own audit with the focus page first", () => {
    const plan = seoAuditPlan(
      [
        page("a2", "https://a.example/pricing"),
        page("a1", "https://a.example/"),
        page("b1", "https://b.example/"),
        page("b2", "https://b.example/blog"),
      ],
      ["a1", "b1"],
    );
    expect(plan).toEqual({
      audits: [
        { focusPageId: "a1", pageIds: ["a1", "a2"] },
        { focusPageId: "b1", pageIds: ["b1", "b2"] },
      ],
      pageCheckPageIds: [],
    });
  });

  it("sends a page with no focus page on its host to the page check", () => {
    const plan = seoAuditPlan(
      [
        page("a1", "https://a.example/"),
        page("c1", "https://c.example/"),
        page("blog", "https://blog.a.example/"),
      ],
      ["a1"],
    );
    expect(plan.audits).toEqual([{ focusPageId: "a1", pageIds: ["a1"] }]);
    expect(plan.pageCheckPageIds).toEqual(["c1", "blog"]);
  });

  it("puts a page with two focus pages on its host under the related one, else the first", () => {
    const pages = [
      page("x", "https://a.example/x"),
      page("y", "https://a.example/y"),
      page("z", "https://a.example/z", "y"),
      page("w", "https://a.example/w"),
    ];
    expect(seoAuditPlan(pages, ["y", "x"]).audits).toEqual([
      { focusPageId: "y", pageIds: ["y", "z", "w"] },
      { focusPageId: "x", pageIds: ["x"] },
    ]);
    expect(seoAuditPlan(pages, ["x", "y"]).audits).toEqual([
      { focusPageId: "x", pageIds: ["x", "w"] },
      { focusPageId: "y", pageIds: ["y", "z"] },
    ]);
  });

  it("ignores a related page that is on another host", () => {
    const plan = seoAuditPlan(
      [
        page("a1", "https://a.example/"),
        page("b1", "https://b.example/"),
        page("a2", "https://a.example/2", "b1"),
      ],
      ["a1", "b1"],
    );
    expect(plan.audits[0]).toEqual({
      focusPageId: "a1",
      pageIds: ["a1", "a2"],
    });
  });

  it("keeps every same-host page in one audit, past ten pages too", () => {
    const pages = Array.from({ length: 12 }, (_, index) =>
      page(`p${index}`, `https://a.example/${index}`),
    );
    const plan = seoAuditPlan(pages, ["p0"]);
    expect(plan.audits).toEqual([
      { focusPageId: "p0", pageIds: pages.map((item) => item.id) },
    ]);
    expect(plan.pageCheckPageIds).toEqual([]);
  });

  it("starts no full audit without a focus page", () => {
    expect(
      seoAuditPlan(
        [page("a1", "https://a.example/"), page("b1", "https://b.example/")],
        [],
      ),
    ).toEqual({ audits: [], pageCheckPageIds: ["a1", "b1"] });
  });

  it("sends every page to the page check when the other pages are on other hosts", () => {
    expect(
      seoAuditPlan(
        [
          page("b1", "https://b.example/"),
          page("a1", "https://a.example/"),
          page("b2", "https://b.example/2", "a1"),
          page("c1", "https://c.example/"),
        ],
        ["a1"],
      ),
    ).toEqual({
      audits: [{ focusPageId: "a1", pageIds: ["a1"] }],
      pageCheckPageIds: ["b1", "b2", "c1"],
    });
  });

  it("assigns a page listed twice once", () => {
    expect(
      seoAuditPlan(
        [
          page("a1", "https://a.example/"),
          page("a2", "https://a.example/2"),
          page("a2", "https://a.example/2"),
          page("c1", "https://c.example/"),
          page("c1", "https://c.example/"),
        ],
        ["a1"],
      ),
    ).toEqual({
      audits: [{ focusPageId: "a1", pageIds: ["a1", "a2"] }],
      pageCheckPageIds: ["c1"],
    });
  });

  it("combines www. and apex hosts into the same full audit while keeping other subdomains separate", () => {
    expect(
      seoAuditPlan(
        [
          page("apex", "https://battery-sensei.app/"),
          page("www1", "https://www.battery-sensei.app/features"),
          page("www2", "https://www.battery-sensei.app/guides"),
          page("docs", "https://docs.battery-sensei.app/help"),
        ],
        ["apex"],
      ),
    ).toEqual({
      audits: [{ focusPageId: "apex", pageIds: ["apex", "www1", "www2"] }],
      pageCheckPageIds: ["docs"],
    });
  });

  it("refuses a focus page that is not selected or listed twice", () => {
    const pages = [page("a1", "https://a.example/")];
    expect(() => seoAuditPlan(pages, ["missing"])).toThrow(
      "not a selected page",
    );
    expect(() => seoAuditPlan(pages, ["a1", "a1"])).toThrow("twice");
  });
});
