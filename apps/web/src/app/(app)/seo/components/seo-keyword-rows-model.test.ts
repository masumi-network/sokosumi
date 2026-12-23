import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";
import { contentPlanningIdeas } from "./seo-content-planning-model";
import {
  keywordGroups,
  keywordPage,
  keywordPositions,
  keywordReadFailed,
  keywordSummary,
  seoDifficultyBand,
  workspaceKeywordGroups,
} from "./seo-keyword-rows-model";

import { seoTestObservation, seoTestWorkspace } from "./seo-test-fixture";

type Keyword = ProjectSeoWorkspace["keywords"][number];

let next = 0;
function row(patch: Partial<Keyword>): Keyword {
  next += 1;
  return {
    id: `k${next}`,
    keyword: "battery app",
    pageUrl: "https://example.com/",
    targetPageId: null,
    saved: false,
    countryCode: "US",
    languageCode: "en",
    source: "focus",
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
    version: 0,
    ...patch,
  };
}
const notFound = {
  positionStatus: "not_in_range",
  checkedResults: 17,
} as const;

describe("SEO keyword rows", () => {
  it("shows a keyword once, with one position read per device, mobile first", () => {
    const { checked, ideas } = keywordGroups([
      row({ device: "desktop", ...notFound, volume: 140 }),
      row({ device: "mobile", positionStatus: "ranked", position: 8 }),
      // The same keyword again as a competitor gap, in another letter case.
      row({
        keyword: "Battery App",
        source: "gap",
        volume: 90,
        intent: "commercial",
      }),
    ]);
    expect(ideas).toEqual([]);
    expect(checked).toHaveLength(1);
    expect(checked[0].reads.map((read) => read.device)).toEqual([
      "mobile",
      "desktop",
    ]);
    expect(checked[0]).toMatchObject({
      best: 8,
      volume: 140,
      sources: ["focus", "gap"],
    });
  });

  it("keeps the same keyword apart per page and per market", () => {
    const { checked } = keywordGroups([
      row({ device: "mobile", ...notFound }),
      row({
        device: "mobile",
        ...notFound,
        pageUrl: "https://example.com/guide",
      }),
      row({
        device: "mobile",
        ...notFound,
        countryCode: "DE",
        languageCode: "de",
      }),
    ]);
    expect(checked).toHaveLength(3);
  });

  it("lists a keyword without a position read as an idea, unless it is tracked", () => {
    const { checked, ideas } = keywordGroups([
      row({ keyword: "idea small", source: "opportunity", volume: 10 }),
      row({ keyword: "idea big", source: "gap", volume: 200 }),
      row({ keyword: "tracked", source: "saved", saved: true, version: 1 }),
    ]);
    expect(checked.map((group) => group.lead.keyword)).toEqual(["tracked"]);
    // The most searched idea leads.
    expect(ideas.map((group) => group.lead.keyword)).toEqual([
      "idea big",
      "idea small",
    ]);
  });

  it("puts ideas with a high or medium conversion estimate first, and keeps the checked order by rank", () => {
    const idea = (keyword: string, patch: Partial<Keyword>) =>
      row({ keyword, source: "opportunity", ...patch });
    const { checked, ideas } = keywordGroups([
      idea("most searched", { volume: 900 }),
      idea("low", { volume: 500, conversion: "low" }),
      idea("high small", {
        volume: 50,
        difficulty: null,
        clicks: null,
        conversion: "high",
        feature: "Low battery alerts",
      }),
      idea("high big", { volume: 70, conversion: "high" }),
      // A newer check that gives no estimate lists the keyword first: the estimate of the other row stays.
      // It has more searches than both "high" ideas: only the level puts it after them.
      row({ keyword: "medium", source: "gap", volume: 80 }),
      idea("medium", { volume: 80, conversion: "medium" }),
      // An older check named a feature; the newest estimate names none, so none shows.
      idea("medium", { conversion: "high", feature: "Older feature" }),
      row({
        keyword: "rank 8",
        positionStatus: "ranked",
        position: 8,
        difficulty: null,
        clicks: null,
        conversion: "high",
      }),
      row({ keyword: "rank 3", positionStatus: "ranked", position: 3 }),
    ]);
    expect(ideas.map((group) => group.lead.keyword)).toEqual([
      "high big",
      "high small",
      "medium",
      // No estimate is not worse than "low": the two share a place, the most searched first.
      "most searched",
      "low",
    ]);
    expect(ideas[1]).toMatchObject({
      difficulty: null,
      clicks: null,
      conversion: "high",
      feature: "Low battery alerts",
    });
    expect(ideas[2]).toMatchObject({
      difficulty: null,
      clicks: null,
      conversion: "medium",
      feature: null,
      sources: ["gap", "opportunity"],
    });
    expect(ideas[3]).toMatchObject({ conversion: null, feature: null });
    // A read keyword shows its estimate; its place is still by rank.
    expect(checked.map((group) => group.lead.keyword)).toEqual([
      "rank 3",
      "rank 8",
    ]);
    expect(checked[1].conversion).toBe("high");
  });

  it("dates an estimate that comes from an older check than the shown rank", () => {
    const audit = {
      positionStatus: "ranked",
      position: 9,
      observationId: "audit",
      observedAt: new Date("2026-11-01T10:00:00.000Z"),
    } as const;
    // A newer rank refresh reads the position and gives no estimate.
    const refresh = row({
      source: "rank_refresh",
      positionStatus: "ranked",
      position: 4,
      observationId: "refresh",
      observedAt: new Date("2026-11-20T10:00:00.000Z"),
    });
    const [older] = keywordGroups([
      refresh,
      row({
        ...audit,
        conversion: "high",
        feature: "Alerts",
        intentClass: "comparison",
        fit: "direct",
      }),
    ]).checked;
    // The reason comes from the check that gave the level, like the date.
    expect(older).toMatchObject({
      best: 4,
      conversion: "high",
      estimateAt: audit.observedAt,
      intentClass: "comparison",
      fit: "direct",
    });
    // The estimate of the check whose rank shows needs no date.
    const [same] = keywordGroups([
      row({ ...audit, conversion: "high" }),
    ]).checked;
    expect(same).toMatchObject({ conversion: "high", estimateAt: null });
  });

  it("keeps a tracked keyword first and a failed read out of the ideas", () => {
    const { checked, ideas } = keywordGroups([
      row({ keyword: "rank 3", positionStatus: "ranked", position: 3 }),
      // The check set out to read it; the read failed.
      row({ keyword: "read failed", device: "mobile" }),
      // The check lists the tracked keyword as a gap first; the tracked row carries the saved choice.
      row({ keyword: "tracked", source: "gap" }),
      row({ keyword: "tracked", source: "saved", saved: true, version: 4 }),
    ]);
    expect(ideas).toEqual([]);
    expect(checked.map((group) => group.lead.keyword)).toEqual([
      "tracked",
      "rank 3",
      "read failed",
    ]);
    expect(checked[0].lead.version).toBe(4);
  });

  it("takes the newest read of a device", () => {
    // Rows come newest first.
    const { checked } = keywordGroups([
      row({ device: "mobile", positionStatus: "ranked", position: 9 }),
      row({ device: "mobile", positionStatus: "ranked", position: 3 }),
    ]);
    expect(checked[0].reads.map((read) => read.position)).toEqual([9]);
  });

  it("shows the reads of a keyword's newest check only", () => {
    const old = {
      observationId: "old",
      observedAt: new Date("2026-09-01T12:00:00Z"),
      positionStatus: "ranked",
    } as const;
    const fresh = {
      ...old,
      observationId: "new",
      observedAt: new Date("2026-11-10T12:00:00Z"),
    };
    const { checked } = keywordGroups([
      // The newer check lists the keyword once, without a device.
      row({ keyword: "audit", source: "ranked", position: 4, ...fresh }),
      row({ keyword: "audit", device: "mobile", position: 9, ...old }),
      row({ keyword: "audit", device: "desktop", position: 12, ...old }),
      // The newer check read one device only: the old desktop read is not its result.
      // The dates decide, not the order of the rows.
      row({ keyword: "one device", device: "desktop", position: 12, ...old }),
      row({ keyword: "one device", device: "mobile", position: 3, ...fresh }),
    ]);
    expect(
      checked.map((group) => [
        group.lead.keyword,
        group.best,
        group.reads.map((read) => [read.device, read.position]),
      ]),
    ).toEqual([
      ["one device", 3, [["mobile", 3]]],
      ["audit", 4, [[null, 4]]],
    ]);
  });

  it.each(["focus", "rank_refresh"])(
    "keeps an unavailable %s attempt from falling back to an older device's rank",
    (source) => {
      const { checked } = keywordGroups([
        row({
          source,
          device: "mobile",
          observationId: "new",
          observedAt: new Date("2026-11-13T12:00:00Z"),
        }),
        row({
          source,
          device: "desktop",
          observationId: "old",
          observedAt: new Date("2026-11-12T12:00:00Z"),
          positionStatus: "ranked",
          position: 3,
        }),
      ]);
      expect(checked).toHaveLength(1);
      expect(checked[0].reads).toEqual([]);
      expect(checked[0].best).toBeNull();
      expect(keywordReadFailed(checked[0])).toBe(true);
    },
  );

  it("keeps a saved choice and unread ideas from replacing the newest actual position attempt", () => {
    const { checked } = keywordGroups([
      ...["saved", "gap", "opportunity"].map((source) =>
        row({
          source,
          saved: source === "saved",
          version: source === "saved" ? 1 : 0,
          observationId: source === "saved" ? null : "new",
          observedAt: new Date("2026-11-13T12:00:00Z"),
        }),
      ),
      row({
        device: "desktop",
        observationId: "old",
        observedAt: new Date("2026-11-12T12:00:00Z"),
        positionStatus: "ranked",
        position: 3,
      }),
    ]);
    expect(checked[0].reads.map((read) => read.observationId)).toEqual(["old"]);
    expect(checked[0].best).toBe(3);
    expect(keywordReadFailed(checked[0])).toBe(false);
  });

  it("cuts the keywords of a check, tracked from the start, and keeps the reader's choices over the cut", () => {
    const fromCheck = Array.from({ length: 12 }, (_, index) =>
      row({
        keyword: `check ${index}`,
        saved: true,
        positionStatus: "ranked",
        position: index + 2,
      }),
    );
    const { checked } = keywordGroups([
      ...fromCheck,
      // The reader stopped tracking the best ranked keyword: it goes last.
      row({
        keyword: "stopped",
        version: 2,
        positionStatus: "ranked",
        position: 1,
      }),
      row({ keyword: "own", source: "saved", saved: true, version: 1 }),
    ]);
    expect(checked[0].lead.keyword).toBe("own");
    expect(checked.at(-1)?.lead.keyword).toBe("stopped");
    const page = keywordPage(checked, 10);
    // The stopped keyword stays in view, at the end: its "Track" is the way back.
    expect(page.rows.map((group) => group.lead.keyword)).toEqual([
      "own",
      ...fromCheck.slice(0, 10).map((item) => item.keyword),
      "stopped",
    ]);
    expect(page.more).toBe(2);
  });

  it("cuts the list after the reader's keywords, so they never push every read out of view", () => {
    const tracked = Array.from({ length: 10 }, (_, index) =>
      row({
        keyword: `tracked ${index}`,
        source: "saved",
        saved: true,
        version: 1,
      }),
    );
    const read = Array.from({ length: 12 }, (_, index) =>
      row({
        keyword: `read ${index}`,
        positionStatus: "ranked",
        position: index + 1,
      }),
    );
    const { checked } = keywordGroups([...read, ...tracked]);
    const page = keywordPage(checked, 10);
    expect(page.rows).toHaveLength(20);
    expect(page.rows.at(-1)?.lead.keyword).toBe("read 9");
    expect(page.more).toBe(2);
    expect(keywordPage(checked.slice(0, 15), 10).more).toBe(0);
    // A fold that would hide one row hides none.
    const eleven = keywordGroups(read.slice(0, 11)).checked;
    expect(keywordPage(eleven, 10)).toMatchObject({ more: 0 });
    expect(keywordPage(eleven, 10).rows).toHaveLength(11);
  });

  it("tells a failed read from a keyword no check has read", () => {
    const { checked } = keywordGroups([
      row({ keyword: "failed", device: "mobile" }),
      row({ keyword: "tracked", source: "saved", saved: true }),
      // A tracked keyword the check lists only as a gap was not read either.
      row({ keyword: "tracked gap", source: "gap", saved: true }),
    ]);
    expect(
      checked.map((group) => [group.lead.keyword, keywordReadFailed(group)]),
    ).toEqual([
      ["tracked", false],
      ["tracked gap", false],
      ["failed", true],
    ]);
  });

  it("orders checked keywords by best rank, then by searches", () => {
    const { checked } = keywordGroups([
      row({
        keyword: "unranked big",
        device: "mobile",
        ...notFound,
        volume: 900,
      }),
      row({
        keyword: "rank 12",
        positionStatus: "ranked",
        position: 12,
        volume: 5,
      }),
      row({ keyword: "rank 3", positionStatus: "ranked", position: 3 }),
      row({
        keyword: "unranked small",
        device: "mobile",
        ...notFound,
        volume: 20,
      }),
    ]);
    expect(checked.map((group) => group.lead.keyword)).toEqual([
      "rank 3",
      "rank 12",
      "unranked big",
      "unranked small",
    ]);
  });

  it("sums up the result: read, found, on the first page, and the newest read", () => {
    const { checked } = keywordGroups([
      row({
        keyword: "a",
        device: "mobile",
        positionStatus: "ranked",
        position: 10,
        observedAt: new Date("2026-11-11T00:26:00.000Z"),
      }),
      row({
        keyword: "a",
        device: "desktop",
        positionStatus: "ranked",
        position: 14,
      }),
      row({
        keyword: "b",
        positionStatus: "ranked",
        position: 11,
        observedAt: new Date("2026-11-11T00:37:00.000Z"),
      }),
      row({ keyword: "c", device: "mobile", ...notFound }),
      row({ keyword: "c", device: "desktop", ...notFound, checkedResults: 16 }),
      // Tracked, but no position read: not part of the result.
      row({ keyword: "d", source: "saved", saved: true, version: 1 }),
    ]);
    expect(keywordSummary(checked)).toMatchObject({
      read: 3,
      found: 2,
      firstPage: 1,
      // Only the reads that did not find the page give the depth: the ranked rows have none.
      depth: { min: 16, max: 17 },
      newest: {
        keyword: "b",
        observedAt: new Date("2026-11-11T00:37:00.000Z"),
      },
    });
    // One miss without a depth: no number holds for every "Not found".
    const unknown = keywordGroups([
      row({ keyword: "c", device: "mobile", ...notFound }),
      row({ keyword: "e", ...notFound, checkedResults: null }),
    ]);
    expect(keywordSummary(unknown.checked).depth).toBeNull();
    // Every keyword found: nothing to explain.
    const found = keywordGroups([
      row({ keyword: "a", positionStatus: "ranked", position: 4 }),
    ]);
    expect(keywordSummary(found.checked).depth).toBeNull();
  });

  it("writes one position line where the devices agree, else one per device", () => {
    const mobile = row({ device: "mobile", ...notFound });
    const sameDepthDesktop = row({ device: "desktop", ...notFound });
    const desktop = row({ device: "desktop", ...notFound, checkedResults: 16 });
    // Same status and same checked depth: one line suffices.
    expect(keywordPositions([mobile, sameDepthDesktop])).toEqual([
      { device: null, position: null, checkedResults: 17 },
    ]);
    // Different checked depths keep one line per device so neither depth is misrepresented.
    expect(keywordPositions([mobile, desktop])).toEqual([
      { device: "desktop", position: null, checkedResults: 16 },
      { device: "mobile", position: null, checkedResults: 17 },
    ]);
    const ranked = (device: "mobile" | "desktop", position: number) =>
      row({ device, positionStatus: "ranked", position });
    expect(
      keywordPositions([ranked("mobile", 4), ranked("desktop", 4)]),
    ).toEqual([{ device: null, position: 4, checkedResults: null }]);
    expect(
      keywordPositions([ranked("mobile", 4), ranked("desktop", 9)]),
    ).toEqual([
      { device: "desktop", position: 9, checkedResults: null },
      { device: "mobile", position: 4, checkedResults: null },
    ]);
    // Found on one device only: both lines stay, desktop first although only mobile ranks.
    expect(keywordPositions([ranked("mobile", 4), desktop])).toEqual([
      { device: "desktop", position: null, checkedResults: 16 },
      { device: "mobile", position: 4, checkedResults: null },
    ]);
    // The reads come in any order; every row lists the devices in one order, so a column reads one device.
    expect(keywordPositions([desktop, ranked("mobile", 4)])).toEqual(
      keywordPositions([ranked("mobile", 4), desktop]),
    );
    // One read keeps its device: the other device was not read.
    expect(keywordPositions([mobile])).toEqual([
      { device: "mobile", position: null, checkedResults: 17 },
    ]);
  });
});

describe("seoDifficultyBand", () => {
  it("puts each difficulty in one band at the edges", () => {
    expect(seoDifficultyBand(null)).toBeNull();
    expect(seoDifficultyBand(0)).toBe("easy");
    expect(seoDifficultyBand(29)).toBe("easy");
    expect(seoDifficultyBand(30)).toBe("medium");
    expect(seoDifficultyBand(59)).toBe("medium");
    expect(seoDifficultyBand(60)).toBe("hard");
    expect(seoDifficultyBand(100)).toBe("hard");
  });
});

it("mixes recommendations after grouping ideas, including ideas from older audits", () => {
  const ideas = [
    row({
      keyword: "goal one",
      conversion: "high",
      volume: 50,
      difficulty: 41,
    }),
    row({
      keyword: "goal two",
      conversion: "high",
      volume: 90,
      difficulty: null,
    }),
    row({ keyword: "both", conversion: "high", volume: 10, difficulty: 29 }),
    row({
      keyword: "easy one",
      conversion: "medium",
      volume: 60,
      difficulty: 18,
    }),
    row({ keyword: "easy two", conversion: "low", volume: 50, difficulty: 0 }),
    row({ keyword: "unknown fit", volume: 900, difficulty: 5 }),
  ].map((item) => ({ ...item, source: "opportunity" }));
  expect(keywordGroups(ideas).ideas.map((group) => group.lead.keyword)).toEqual(
    ["both", "easy one", "goal one", "easy two", "goal two", "unknown fit"],
  );
});

it("preserves each broad audit's ranking across shared keywords and keeps earlier ideas after the latest audit", () => {
  const current = {
    observationId: "latest",
    observedAt: new Date("2026-11-02T00:00:00Z"),
    source: "opportunity",
  };
  const { ideas, checked } = keywordGroups([
    row({
      ...current,
      keyword: "runner up",
      ideaRank: 2,
      conversion: "high",
      difficulty: 1,
    }),
    row({
      ...current,
      keyword: "best idea",
      ideaRank: 1,
      position: 5,
      positionStatus: "ranked",
      saved: true,
    }),
    row({ ...current, keyword: "excluded gap", source: "gap", ideaRank: null }),
    row({
      ...current,
      keyword: "other page",
      pageUrl: "https://example.com/other",
      observedAt: new Date("2026-11-01T23:59:58Z"),
      ideaRank: 1,
    }),
    row({
      ...current,
      keyword: "older idea",
      observationId: "old",
      observedAt: new Date("2026-10-01T00:00:00Z"),
      ideaRank: 1,
    }),
    row({ keyword: "historic gap", source: "gap" }),
  ]);
  expect(ideas.map((group) => group.lead.keyword)).toEqual([
    "best idea",
    "other page",
    "runner up",
    "older idea",
    "historic gap",
  ]);
  expect(checked.map((group) => group.lead.keyword)).toEqual(["best idea"]);
});

it("preserves all distinct ideas across pages and audits so filtering uses a complete reference set", () => {
  const latest = {
    source: "opportunity",
    observationId: "new",
    observedAt: new Date("2026-11-10T00:00:00Z"),
  };
  const rows = ["a", "b"].flatMap((page) =>
    Array.from({ length: 30 }, (_, i) =>
      row({
        ...latest,
        keyword: i === 0 ? "shared query" : page + " idea " + i,
        pageUrl: "https://example.com/" + page,
        ideaRank: i + 1,
      }),
    ),
  );
  const old = row({
    ...latest,
    keyword: "old query",
    observationId: "old",
    observedAt: new Date("2026-10-10T00:00:00Z"),
    ideaRank: 1,
  });
  const all = [old, ...rows];
  const { ideas } = keywordGroups(all);
  expect(ideas).toHaveLength(60);
  expect(
    ideas.filter((group) => group.lead.keyword === "shared query"),
  ).toHaveLength(1);
  expect(ideas[0].lead.pageUrl).toBe("https://example.com/a");
  expect(ideas.some((group) => group.lead.keyword === "old query")).toBe(true);
  expect(
    keywordGroups(all.toReversed()).ideas.map((group) => group.lead.id),
  ).toEqual(ideas.map((group) => group.lead.id));
  expect(
    keywordGroups(all.filter((item) => item.keyword === "b idea 29")).ideas[0]
      .lead.keyword,
  ).toBe("b idea 29");
  const legacy = Array.from({ length: 51 }, (_, i) =>
    row({ source: "gap", keyword: "historic " + i }),
  );
  expect(keywordGroups(legacy).ideas).toHaveLength(51);
  const workspace = seoTestWorkspace();
  workspace.keywords = legacy;
  workspace.observations = [
    {
      ...seoTestObservation(workspace),
      kind: "audit_full",
      checklistBreakdown: {
        passed: 0,
        flagged: 0,
        gaps: [],
        research: [
          {
            scope: "page",
            pageUrl: "https://example.com/",
            stages: [],
            rankedKeywordIdeas: true,
          },
        ],
      },
    },
  ];
  expect(workspaceKeywordGroups(workspace).ideas).toHaveLength(51);
  expect(workspaceKeywordGroups(workspace, [legacy[50]]).ideas).toHaveLength(1);
});

it("groups content ideas by audited offer and intent and requires a same-audit competitor observation for a gap", () => {
  const source = row({
    source: "opportunity",
    observationId: "current",
    keyword: "battery health",
    feature: "Battery condition",
    volume: 1000,
    conversion: "high",
    intent: "informational",
  });
  const rawGap = row({
    ...source,
    source: "gap",
    feature: null,
    conversion: null,
  });
  const related = row({ ...source, keyword: "battery condition" });
  const groups = keywordGroups([
    source,
    rawGap,
    related,
    { ...rawGap, keyword: related.keyword },
    { ...source, keyword: "battery capacity" },
    { ...rawGap, keyword: "battery capacity", observationId: "older" },
    { ...rawGap, keyword: "unrelated product" },
  ]).ideas;
  const plans = contentPlanningIdeas(groups);
  expect(plans.filter((p) => p.gap)).toHaveLength(1);
  expect(plans.find((p) => p.gap)?.related).toHaveLength(1);
  expect(plans.find((p) => !p.gap)?.idea.keyword).toBe("battery capacity");
  expect(plans.some((p) => p.idea.keyword === "unrelated product")).toBe(false);
});

it("keeps experiments and navigational queries out of content briefs, including related phrases", () => {
  const idea = row({
    source: "opportunity",
    observationId: "judged",
    recommendation: { recommended: true, reason: "recommended" },
    conversion: "high",
    volume: 1500,
    feature: "personalized gifts",
  });
  const related = [
    "rival.example",
    "login",
    "rival",
    "picture book",
    "rival alternatives",
  ];
  const groups = keywordGroups([
    {
      ...idea,
      keyword: "picture book",
      fit: "partial",
      contentPlan: { gap: false, related: [] },
    },
    { ...idea, keyword: "rival.example" },
    { ...idea, keyword: "rival" },
    {
      ...idea,
      keyword: "personalized book",
      fit: "direct",
      contentPlan: { gap: false, related },
    },
  ]).ideas;
  expect(
    contentPlanningIdeas(groups).map((p) => [p.idea.keyword, p.related]),
  ).toEqual([["personalized book", ["rival alternatives"]]]);
});

it("leads content plans with the ideas the SEO bot marks, and shows none for a side it leaves out", () => {
  const recommendation = { recommended: false, reason: "medium" as const };
  const base = row({
    source: "opportunity",
    observationId: "judged",
    feature: "Battery condition",
    volume: 1000,
    conversion: "high",
    intent: "informational",
    recommendation,
  });
  const groups = keywordGroups([
    // The rule here would lead with it; the SEO bot marks another idea.
    { ...base, keyword: "first by order" },
    {
      ...base,
      keyword: "bot lead",
      contentPlan: { gap: false, related: ["first by order"] },
    },
    // A gap the rule here would plan for; the SEO bot marks no gap plan.
    { ...base, keyword: "gap idea" },
    { ...base, keyword: "gap idea", source: "gap", recommendation: undefined },
  ]).ideas;
  expect(
    contentPlanningIdeas(groups).map((plan) => [
      plan.idea.keyword,
      plan.gap,
      plan.related,
    ]),
  ).toEqual([["bot lead", false, ["first by order"]]]);
});

it("keeps the SEO bot's content plan lead over an older check's inferred one, and across a broad duplicate", () => {
  const plan = (groups: ReturnType<typeof keywordGroups>) =>
    contentPlanningIdeas(groups.ideas, groups.planIdeas).map((item) => [
      item.idea.keyword,
      item.gap,
      item.related,
    ]);
  const idea = row({
    source: "opportunity",
    feature: "Battery condition",
    volume: 1000,
    conversion: "high",
    intent: "informational",
  });
  // An older check from before the SEO bot's decision lists its gap idea first.
  const legacy = { ...idea, observationId: "old", keyword: "legacy gap" };
  const marked = {
    ...idea,
    observationId: "new",
    keyword: "bot gap",
    recommendation: { recommended: true, reason: "recommended" as const },
    contentPlan: { gap: true, related: [] },
  };
  expect(
    plan(
      keywordGroups([
        legacy,
        { ...legacy, source: "gap" },
        marked,
        { ...marked, source: "gap", contentPlan: undefined },
      ]),
    ),
  ).toEqual([["bot gap", true, []]]);
  // All pages: page A lists the same keyword first, so the dedupe drops page B's marked lead.
  const broad = { ...marked, ideaRank: 1, contentPlan: undefined };
  expect(
    plan(
      keywordGroups([
        { ...broad, pageUrl: "https://example.com/a", conversion: "low" },
        {
          ...broad,
          ideaRank: 2,
          pageUrl: "https://example.com/b",
          contentPlan: { gap: false, related: ["battery tool"] },
        },
      ]),
    ),
  ).toEqual([["bot gap", false, ["battery tool"]]]);
});
