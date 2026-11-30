import { describe, expect, it } from "vitest";
import { orderKeywordIdeas } from "./seo-keyword-idea-sort";
import type { SeoKeywordGroup } from "./seo-keyword-rows-model";

function idea(keyword: string, languageCode: string | null) {
  return {
    lead: { id: keyword, keyword, pageUrl: null, languageCode },
    volume: null,
    difficulty: null,
  } as unknown as SeoKeywordGroup;
}

const byKeyword = (ideas: SeoKeywordGroup[]) =>
  orderKeywordIdeas(ideas, new Map(), { key: "keyword", ascending: true }).map(
    ({ lead }) => lead.keyword,
  );

describe("keyword sort language", () => {
  it("sorts by the ideas' own language when they share one", () => {
    // Spanish puts "ñ" after "n"; English rules read "ñu" as "nu", before "nz".
    expect(byKeyword([idea("ñu", "es"), idea("nz", "es")])).toEqual([
      "nz",
      "ñu",
    ]);
    // Regions of one language still sort by that language.
    expect(byKeyword([idea("ñu", "es-ES"), idea("nz", "es-MX")])).toEqual([
      "nz",
      "ñu",
    ]);
  });

  it("sorts mixed or malformed languages by one fixed language", () => {
    expect(byKeyword([idea("nz", "es"), idea("ñu", "en")])).toEqual([
      "ñu",
      "nz",
    ]);
    expect(byKeyword([idea("nz", "e s"), idea("ñu", "e s")])).toEqual([
      "ñu",
      "nz",
    ]);
    for (const language of [null, "", "xx"])
      expect(byKeyword([idea("nz", language), idea("ñu", language)])).toEqual([
        "ñu",
        "nz",
      ]);
  });
});
