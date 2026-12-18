import { describe, expect, it } from "vitest";
import { seoQueueCategoryCounts } from "./seo-action-counts";

type Queue = Parameters<typeof seoQueueCategoryCounts>[0];

const action = (id: string) =>
  ({ observationId: "o1", id }) as Queue["remainingActions"][number];
const finding = (rowId: string) => ({ rowId }) as Queue["unplanned"][number];

function queue(rows: Partial<Queue>): Queue {
  return {
    planSteps: [],
    planDismissed: [],
    remainingActions: [],
    contentActionKeys: new Set(),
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
        contentActionKeys: new Set(["o1:a1"]),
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
});
