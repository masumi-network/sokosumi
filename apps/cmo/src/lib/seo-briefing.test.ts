import type { CmoSeo, CmoSeoSuggestion } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";
import { brandShare, needsOk, resultLine } from "./seo-briefing";

const item = (
  id: string,
  over: Partial<CmoSeoSuggestion> = {},
): CmoSeoSuggestion => ({
  id,
  kind: "page_change",
  source: "cuso",
  title: id,
  keyword: null,
  pageUrl: null,
  why: "",
  body: "",
  newText: "New",
  currentText: null,
  element: null,
  draft: null,
  sources: [],
  evidence: [],
  status: "open",
  createdAt: new Date("2026-12-01T00:00:00Z"),
  doneAt: null,
  verifiedAt: null,
  ...over,
});

const seo = (over: Partial<CmoSeo>): CmoSeo =>
  ({
    pageChanges: [],
    articles: [],
    landingPages: [],
    searchConsole: { totals: null },
    ...over,
  }) as CmoSeo;

describe("needsOk", () => {
  const changes = ["a", "b", "c", "d"].map((id) => item(id));

  it("shows Today’s exact review even when the first three places were already taken", () => {
    const { first, later } = needsOk(
      seo({ pageChanges: changes, next: ["a", "b", "c"] }),
      "d",
    );
    expect(first.map((step) => step.item.id)).toEqual(["d", "a", "b"]);
    expect(later.map((step) => step.item.id)).toEqual(["c"]);
  });

  it("leads with Core's order and keeps the rest for later", () => {
    const { first, later } = needsOk(
      seo({ pageChanges: changes, next: ["d", "gone", "b"] }),
    );
    expect(first.map((step) => step.item.id)).toEqual(["d", "b", "a"]);
    expect(later.map((step) => step.item.id)).toEqual(["c"]);
  });

  it("leads with what is open when Core ranks only what has its own card", () => {
    const article = item("art", { kind: "article" });
    const { first, later } = needsOk(
      seo({ articles: [article], next: ["fix1", "fix2", "idea1"] }),
    );
    expect(first.map((step) => step.item.id)).toEqual(["art"]);
    expect(later).toEqual([]);
  });

  it("falls back to the first three for a Core that sends no order", () => {
    const { first, later } = needsOk(seo({ pageChanges: changes }));
    expect(first.map((step) => step.item.id)).toEqual(["a", "b", "c"]);
    expect(later.map((step) => step.item.id)).toEqual(["d"]);
  });
});

describe("brandShare", () => {
  it("is the brand's tenths when it is most clicks, else null", () => {
    expect(brandShare(seo({ brandClicks: { brand: 71, other: 29 } }))).toBe(7);
    expect(
      brandShare(seo({ brandClicks: { brand: 40, other: 60 } })),
    ).toBeNull();
    expect(brandShare(seo({ brandClicks: { brand: 0, other: 0 } }))).toBeNull();
    expect(brandShare(seo({}))).toBeNull();
  });

  it("takes the share of all clicks when Core stored only the top searches", () => {
    const totals = { clicks: 1100 } as NonNullable<
      CmoSeo["searchConsole"]["totals"]
    >;
    expect(
      brandShare(
        seo({
          brandClicks: { brand: 500, other: 0 },
          searchConsole: { totals } as CmoSeo["searchConsole"],
        }),
      ),
    ).toBeNull();
  });
});

describe("resultLine", () => {
  const impact = (state: NonNullable<CmoSeoSuggestion["impact"]>["state"]) => ({
    state,
    changedAt: new Date("2026-12-01T00:00:00Z"),
    windowStart: "2026-12-02",
    windowEnd: "2026-12-29",
  });

  it("never calls fewer clicks a win", () => {
    expect(resultLine(item("x", { impact: impact("down") }))).toMatch(
      /^It did not help/,
    );
    expect(resultLine(item("x", { impact: impact("up") }))).toMatch(
      /^It helped/,
    );
  });

  it("puts the page's own clicks after the verdict, also when they point the other way", () => {
    const line = resultLine(
      item("x", {
        impact: { ...impact("up"), clicksBefore: 1105, clicksAfter: 933 },
      }),
    );
    expect(line).toMatch(/^It helped/);
    expect(line).toContain(
      "about 1,105 in 28 days before, about 933 in the 28 days after",
    );
  });

  it("promises no comparison for a change found live with no day marked", () => {
    expect(resultLine(item("x", { status: "verified" }))).toContain(
      "not compared",
    );
    expect(
      resultLine(
        item("x", { status: "verified", doneAt: new Date("2026-12-01") }),
      ),
    ).toContain("Too early");
  });

  it("says when the comparison lands while it waits", () => {
    expect(resultLine(item("x", { impact: impact("waiting") }))).toContain(
      "29 Dec",
    );
  });
});
