import type { CmoOverview } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";

import { cmoOverview, cmoStrategy } from "../test-fixtures/cmo";
import { monthRevision, withHeldMonth, withoutHeldMonth } from "./month";

const changed = {
  ...cmoStrategy,
  calendar: cmoStrategy.calendar.map((entry) => ({
    ...entry,
    title: `${entry.title}, rewritten`,
  })),
};

describe("the month a poll sends", () => {
  it("names the month by its content", async () => {
    const overview = cmoOverview({ approvedStrategy: cmoStrategy });
    expect(await monthRevision(overview)).toBe(
      await monthRevision(cmoOverview({ approvedStrategy: cmoStrategy })),
    );
    expect(await monthRevision(overview)).not.toBe(
      await monthRevision(cmoOverview({ approvedStrategy: changed })),
    );
    // What is not the month leaves its revision alone.
    const running: CmoOverview = { ...overview, botStatus: "RUNNING" };
    expect(await monthRevision(overview)).toBe(await monthRevision(running));
  });

  it("leaves out the plans, calendars, media and post revisions the client already holds", async () => {
    const overview = cmoOverview({
      approvedStrategy: cmoStrategy,
      media: [{ entryId: "e1", kind: "image", url: "https://blob/e1.jpg" }],
      postRevisions: { p1: 2 },
    });
    const revision = await monthRevision(overview);

    const polled = await withoutHeldMonth(overview, revision);

    expect(polled.monthRevision).toBe(revision);
    expect(polled).not.toHaveProperty("strategy");
    expect(polled).not.toHaveProperty("approvedStrategy");
    expect(polled).not.toHaveProperty("media");
    expect(polled).not.toHaveProperty("postRevisions");
    expect(JSON.stringify(polled)).not.toContain(
      cmoStrategy.calendar[0]?.title,
    );
    expect(polled.botStatus).toBe("IDLE");
  });

  it("sends the whole month when the client holds another or none", async () => {
    const overview = cmoOverview({ approvedStrategy: changed });
    const held = await monthRevision(
      cmoOverview({ approvedStrategy: cmoStrategy }),
    );

    for (const known of [held, undefined]) {
      const polled = await withoutHeldMonth(overview, known);
      expect(polled.approvedStrategy).toEqual(changed);
      expect(polled.strategy).toEqual(overview.strategy);
      expect(polled.monthRevision).toBe(await monthRevision(overview));
    }
  });

  it("puts the held month back into a poll that left it out", async () => {
    const held = cmoOverview({
      approvedStrategy: cmoStrategy,
      postRevisions: { p1: 2 },
    });
    const now = { ...held, botStatus: "RUNNING" };
    const polled = await withoutHeldMonth(now, await monthRevision(held));

    const shown = withHeldMonth(polled, held);

    expect(shown.botStatus).toBe("RUNNING");
    expect(shown.approvedStrategy).toBe(held.approvedStrategy);
    expect(shown.strategy).toBe(held.strategy);
    expect(shown.postRevisions).toBe(held.postRevisions);
    expect(shown.media).toBe(held.media);
  });

  it("takes a poll's own month over the held one, a removed strategy too", async () => {
    const held = cmoOverview({ approvedStrategy: cmoStrategy });
    const polled = await withoutHeldMonth(
      cmoOverview({ strategy: null, approvedStrategy: null }),
      await monthRevision(held),
    );

    const shown = withHeldMonth(polled, held);

    expect(shown.strategy).toBeNull();
    expect(shown.approvedStrategy).toBeNull();
  });
});
