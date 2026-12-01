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
        page("www", "https://www.a.example/"),
      ],
      ["a1"],
    );
    expect(plan.audits).toEqual([{ focusPageId: "a1", pageIds: ["a1"] }]);
    expect(plan.pageCheckPageIds).toEqual(["c1", "www"]);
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

  it("moves pages past the audit limit to the page check", () => {
    const pages = Array.from({ length: 12 }, (_, index) =>
      page(`p${index}`, `https://a.example/${index}`),
    );
    const plan = seoAuditPlan(pages, ["p0"]);
    expect(plan.audits[0]?.pageIds).toHaveLength(10);
    expect(plan.pageCheckPageIds).toEqual(["p10", "p11"]);
  });

  it("refuses a focus page that is not selected or listed twice", () => {
    const pages = [page("a1", "https://a.example/")];
    expect(() => seoAuditPlan(pages, ["missing"])).toThrow(
      "not a selected page",
    );
    expect(() => seoAuditPlan(pages, ["a1", "a1"])).toThrow("twice");
  });
});
