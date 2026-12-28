import { describe, expect, it } from "vitest";
import {
  seoQueueCategoryCounts,
  seoQueueForCategory,
} from "./seo-action-counts";

type Queue = Parameters<typeof seoQueueCategoryCounts>[0];

const action = (id: string) =>
  ({ observationId: "o1", id }) as Queue["remainingActions"][number];
const finding = (rowId: string) => ({ rowId }) as Queue["unplanned"][number];

function queue(rows: Partial<Queue>): Queue {
  return {
    planSteps: [],
    planDismissed: [],
    remainingActions: [],
    actionLevers: new Map(),
    evidence: [],
    unplanned: [],
    earlier: [],
    contentPlans: [],
    seasonalIdeas: [],
    crawlItems: [],
    researchItems: [],
    ...rows,
  };
}

describe("seoQueueCategoryCounts", () => {
  it("counts a content action and a content check under Content, and each row once", () => {
    const counts = seoQueueCategoryCounts(
      queue({
        remainingActions: [action("a1"), action("a2")],
        actionLevers: new Map([["o1:a1", "content"]]),
        unplanned: [finding("VA-02"), finding("AC-23")],
      }),
    );

    expect(counts).toMatchObject({ all: 4, content: 2, other: 2 });
    expect(
      counts.plan +
        counts.content +
        counts.site +
        counts.earlier +
        counts.other,
    ).toBe(counts.all);
  });

  it("shows a content plan step and current and earlier content issues once, without unrelated steps", () => {
    const rows = queue({
      planSteps: [{ kind: "content" }, { kind: "links" }] as Queue["planSteps"],
      earlier: [finding("VA-01"), finding("AC-01")],
      unplanned: [finding("C-03")],
    });
    expect(seoQueueCategoryCounts(rows)).toMatchObject({
      all: 5,
      content: 3,
      plan: 2,
      earlier: 2,
      internal_links: 1,
    });
    const content = seoQueueForCategory(rows, "content");
    expect(content.planSteps).toEqual([rows.planSteps[0]]);
    expect(content.earlier).toEqual([rows.earlier[0]]);
    expect(content.unplanned).toEqual(rows.unplanned);
  });
});

it("keeps sitemap work in Foundations and out of sales measurement", () => {
  const rows = queue({
    researchItems: [
      {
        id: "sitemap",
        kind: "search_console_actions",
        target: "indexing",
        count: 1,
        urls: [],
      },
      {
        id: "stage",
        kind: "partial_research",
        target: "pages",
        count: 1,
        urls: [],
      },
    ],
  });
  expect(seoQueueForCategory(rows, "foundations").researchItems).toEqual([
    rows.researchItems[0],
  ]);
  expect(seoQueueForCategory(rows, "measurement").researchItems).toEqual([
    rows.researchItems[1],
  ]);
  expect(seoQueueCategoryCounts(rows)).toMatchObject({
    site: 2,
    all: 2,
    foundations: 1,
    measurement: 1,
  });
});
