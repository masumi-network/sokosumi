import { expect, it } from "vitest";
import { keywordGroups } from "./seo-keyword-rows-model";
import {
  assessKeywordIdeas,
  ideaFilterCounts,
  offeredIdeaFilters,
  priorityFirst,
  shortlistCause,
} from "./seo-keyword-shortlist";
import { seoTestKeyword } from "./seo-test-fixture";

// AWR July 2026: position 10 = 0.81 %, position 3 = 6.02 % (apps/core keyword-clicks.ts).
const clicksOf = (volume: number, now = 0) => ({
  now,
  top10: Math.round(volume * 0.0081),
  top3: Math.round(volume * 0.0602),
  top1: Math.round(volume * 0.1938),
});

function idea(
  id: string,
  volume: number,
  over: Partial<Parameters<typeof seoTestKeyword>[0]> = {},
) {
  return seoTestKeyword({
    id,
    keyword: id,
    source: "opportunity",
    saved: false,
    position: null,
    positionStatus: "unavailable",
    conversion: "high",
    difficulty: 10,
    volume,
    clicks: clicksOf(volume),
    ...over,
  });
}

const reasons = (rows: ReturnType<typeof idea>[]) => {
  const review = assessKeywordIdeas(keywordGroups(rows).ideas);
  return Object.fromEntries(
    rows.map((row) => [row.id, review.get(row.id)?.reason]),
  );
};

it("recommends from 5 more clicks at position 3, also when position 10 adds none", () => {
  // 75 searches: +5 at #3 and +1 at #10; 74 searches: +4 at #3.
  expect(reasons([idea("enough", 75), idea("short", 74)])).toEqual({
    enough: "priority",
    short: "smallGain",
  });
  // At #10 with 100 searches: 1 click now, +0 at #10, +5 at #3.
  expect(reasons([idea("tenth", 100, { clicks: clicksOf(100, 1) })])).toEqual({
    tenth: "priority",
  });
  expect(
    reasons([
      idea("ranked", 500, { clicks: clicksOf(500, 30) }),
      idea("unmeasured", 500, { clicks: null }),
    ]),
  ).toEqual({ ranked: "noGain", unmeasured: "gainUnknown" });
});

it("keeps a missing conversion apart from a low one", () => {
  expect(
    reasons([
      idea("unassessed", 500, { conversion: null }),
      idea("weak", 500, { conversion: "low" }),
      idea("hard", 500, { difficulty: 30 }),
      idea("unknown", 500, { difficulty: null }),
    ]),
  ).toEqual({
    unassessed: "needsAssessment",
    weak: "low",
    hard: "competition",
    unknown: "difficultyUnknown",
  });
});

it("names the cause when no idea is recommended", () => {
  const cause = (rows: ReturnType<typeof idea>[]) =>
    shortlistCause(assessKeywordIdeas(keywordGroups(rows).ideas));
  expect(cause([idea("ok", 500), idea("hard", 500, { difficulty: 70 })])).toBe(
    null,
  );
  expect(cause([])).toBe(null);
  expect(
    cause([
      idea("a", 500, { conversion: null }),
      idea("b", 500, { conversion: null }),
      idea("c", 500, { difficulty: 70 }),
    ]),
  ).toBe("needsAssessment");
  expect(
    cause([
      idea("a", 500, { conversion: "medium" }),
      idea("b", 500, { conversion: null }),
    ]),
  ).toBe("fit");
  expect(
    cause([
      idea("a", 500, { difficulty: 70 }),
      idea("b", 500, { conversion: "low" }),
    ]),
  ).toBe("competition");
  expect(cause([idea("a", 500, { difficulty: 70 }), idea("b", 40)])).toBe(
    "demand",
  );
  // A missing measurement counts toward its cause: unknown difficulty, unknown gain.
  expect(cause([idea("a", 500, { difficulty: null })])).toBe("competition");
  expect(cause([idea("a", 500, { clicks: null })])).toBe("demand");
});

it("orders recommended ideas first, then by clicks at position 3, then audit order", () => {
  const rows = [
    idea("low", 40),
    idea("small", 100),
    idea("large", 1000),
    idea("tieA", 100),
  ];
  const { ideas } = keywordGroups(rows);
  const review = assessKeywordIdeas(ideas);
  expect(
    ideas
      .toReversed()
      .toSorted((a, b) =>
        priorityFirst(review.get(a.lead.id), review.get(b.lead.id)),
      )
      .map((g) => g.lead.id),
  ).toEqual(["large", "small", "tieA", "low"]);
});

it("shows the SEO bot's decision on an idea and never recomputes it; a check from before it keeps the old rule", () => {
  const decided = (
    reason: "recommended" | "rankUnknown" | "competition" | "smallGain",
  ) => ({ recommended: reason === "recommended", reason });
  const rows = [
    // The rule here would recommend it; the SEO bot does not know the rank.
    idea("unranked", 5000, { recommendation: decided("rankUnknown") }),
    // The rule here would find too few clicks; the SEO bot recommends it.
    idea("bot pick", 10, { recommendation: decided("recommended") }),
    // The opportunity row's decision wins over the gap row's.
    idea("both", 5000, { recommendation: decided("competition") }),
    idea("both", 5000, {
      id: "both gap",
      source: "gap",
      recommendation: decided("smallGain"),
    }),
    // An older check's decision says nothing about the newest one, which is from before it.
    idea("old check", 5000),
    idea("old check", 5000, {
      id: "old check older",
      observationId: "observation-0",
      observedAt: new Date("2026-10-01T08:00:00Z"),
      recommendation: decided("rankUnknown"),
    }),
    // A check from before the decision keeps the old rule.
    idea("legacy", 74),
  ];
  const ideas = keywordGroups(rows).ideas;
  const review = assessKeywordIdeas(ideas);
  const reasonOf = (keyword: string) =>
    review.get(ideas.find((group) => group.lead.keyword === keyword)!.lead.id)
      ?.reason;
  expect(
    Object.fromEntries(
      ["unranked", "bot pick", "both", "old check", "legacy"].map((k) => [
        k,
        reasonOf(k),
      ]),
    ),
  ).toEqual({
    unranked: "rankUnknown",
    "bot pick": "priority",
    both: "competition",
    "old check": "priority",
    legacy: "smallGain",
  });
  // Active seasonal still leads over the SEO bot's decision.
  const seasonal = assessKeywordIdeas(ideas, new Set(["unranked"]));
  expect(
    seasonal.get(ideas.find((g) => g.lead.keyword === "unranked")!.lead.id)
      ?.reason,
  ).toBe("priority");
});

it("keeps seasonal demand and old recommendations from overriding fit or navigation", () => {
  const values = [
    "illustrated stories",
    "other.site",
    "Other login",
    "other alternatives",
  ];
  const rows = values.map((term, i) =>
    idea(term, 9000, {
      fit: i === 0 ? "partial" : "direct",
      recommendation: { recommended: true, reason: "recommended" },
      observationId: "old",
    }),
  );
  const { ideas } = keywordGroups(rows);
  const review = assessKeywordIdeas(
    ideas,
    new Set(values.map((k) => k.toLowerCase())),
  );
  expect(values.map((k) => review.get(k)?.reason)).toEqual([
    "experiment",
    "observe",
    "observe",
    "priority",
  ]);
});

it("counts the ideas an action already names and offers that filter only when it narrows the list", () => {
  const rows = [idea("a", 5000), idea("b", 4000), idea("c", 10)];
  const { ideas } = keywordGroups(rows);
  const review = assessKeywordIdeas(ideas);
  const counts = ideaFilterCounts(ideas, review, new Set(["b"]));
  expect(counts.inActions).toBe(1);
  expect(counts.all).toBe(3);
  expect(offeredIdeaFilters(counts)).toContain("inActions");
  // No action names an idea, or every idea is in one: the filter would change nothing.
  expect(
    offeredIdeaFilters(ideaFilterCounts(ideas, review, new Set())),
  ).not.toContain("inActions");
  expect(
    offeredIdeaFilters(
      ideaFilterCounts(ideas, review, new Set(["a", "b", "c"])),
    ),
  ).not.toContain("inActions");
});
