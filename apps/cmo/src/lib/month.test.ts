import type { CmoOverview } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";

import { cmoOverview, cmoStrategy } from "../test-fixtures/cmo";
import { monthRevision, type PolledOverview, withHeldMonth } from "./month";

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

  it("puts the held month back into a poll that left it out", async () => {
    const held = cmoOverview({
      approvedStrategy: cmoStrategy,
      postRevisions: { p1: 2 },
    });
    const now = { ...held, botStatus: "RUNNING" };
    const {
      strategy: _strategy,
      approvedStrategy: _approvedStrategy,
      media: _media,
      postRevisions: _postRevisions,
      ...polled
    } = now;

    const shown = withHeldMonth(polled, held);

    expect(shown.botStatus).toBe("RUNNING");
    expect(shown.approvedStrategy).toBe(held.approvedStrategy);
    expect(shown.strategy).toBe(held.strategy);
    expect(shown.postRevisions).toBe(held.postRevisions);
    expect(shown.media).toBe(held.media);
  });

  it("takes a poll's own month over the held one, a removed strategy too", () => {
    const held = cmoOverview({ approvedStrategy: cmoStrategy });
    const polled: PolledOverview = cmoOverview({
      strategy: null,
      approvedStrategy: null,
    });

    const shown = withHeldMonth(polled, held);

    expect(shown.strategy).toBeNull();
    expect(shown.approvedStrategy).toBeNull();
  });
});
