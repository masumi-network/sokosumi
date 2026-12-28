import { describe, expect, it } from "vitest";
import { keywordGroups } from "./seo-keyword-rows-model";
import {
  defaultKeywordStatusFilter,
  filterKeywordsByStatus,
  formatKeywordSort,
  keywordStatusCounts,
  nextKeywordSort,
  orderKeywords,
  parseKeywordSort,
} from "./seo-keyword-sort";
import { seoTestKeyword } from "./seo-test-fixture";

const groups = keywordGroups([
  seoTestKeyword({
    id: "p1",
    keyword: "alpha battery",
    position: 3,
    positionStatus: "ranked",
    volume: 100,
    difficulty: 45,
    conversion: "medium",
  }),
  seoTestKeyword({
    id: "p2",
    keyword: "beta cycles",
    position: 14,
    positionStatus: "ranked",
    volume: 500,
    difficulty: 12,
    conversion: "high",
  }),
  seoTestKeyword({
    id: "miss",
    keyword: "gamma charge",
    position: null,
    positionStatus: "not_in_range",
    checkedResults: 18,
    volume: 900,
    difficulty: 8,
    conversion: "low",
  }),
]).checked;

describe("seo-keyword-sort", () => {
  it("counts and filters ranked, page-1, and not-found keywords", () => {
    expect(keywordStatusCounts(groups)).toEqual({
      all: 3,
      ranked: 2,
      firstPage: 1,
      notFound: 1,
    });
    expect(
      filterKeywordsByStatus(groups, "ranked").map((g) => g.lead.id),
    ).toEqual(["p1", "p2"]);
    expect(
      filterKeywordsByStatus(groups, "firstPage").map((g) => g.lead.id),
    ).toEqual(["p1"]);
    expect(
      filterKeywordsByStatus(groups, "notFound").map((g) => g.lead.id),
    ).toEqual(["miss"]);
  });

  it("cycles sort direction and orders missing values last", () => {
    const first = nextKeywordSort(null, "volume");
    expect(first).toEqual({ key: "volume", ascending: false });
    expect(formatKeywordSort(first)).toBe("volume:desc");
    expect(parseKeywordSort("volume:desc")).toEqual(first);
    expect(nextKeywordSort(first, "volume")).toEqual({
      key: "volume",
      ascending: true,
    });
    expect(
      nextKeywordSort({ key: "volume", ascending: true }, "volume"),
    ).toBeNull();

    expect(
      orderKeywords(groups, { key: "volume", ascending: false }).map(
        (g) => g.lead.id,
      ),
    ).toEqual(["miss", "p2", "p1"]);
    expect(
      orderKeywords(groups, { key: "difficulty", ascending: true }).map(
        (g) => g.lead.id,
      ),
    ).toEqual(["miss", "p2", "p1"]);
    expect(
      orderKeywords(groups, { key: "conversion", ascending: false }).map(
        (g) => g.lead.id,
      ),
    ).toEqual(["p2", "p1", "miss"]);
    expect(
      orderKeywords(groups, { key: "position", ascending: true }).map(
        (g) => g.lead.id,
      ),
    ).toEqual(["p1", "p2", "miss"]);
  });

  it("defaults to ranked only when a subset of checked keywords ranks", () => {
    expect(
      defaultKeywordStatusFilter({
        all: 203,
        ranked: 6,
        firstPage: 1,
        notFound: 197,
      }),
    ).toBe("ranked");
    expect(
      defaultKeywordStatusFilter({
        all: 5,
        ranked: 5,
        firstPage: 3,
        notFound: 0,
      }),
    ).toBe("all");
    expect(
      defaultKeywordStatusFilter({
        all: 5,
        ranked: 0,
        firstPage: 0,
        notFound: 5,
      }),
    ).toBe("all");
  });
});
