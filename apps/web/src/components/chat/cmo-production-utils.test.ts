import type { CmoOverview } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";

import {
  cmoCalendarEntryKind,
  cmoChannelLabel,
  cmoLiveStage,
  cmoMonthCounts,
  cmoPlanDateRange,
  cmoPlanDays,
  cmoProductionShare,
} from "./cmo-production-utils";

const baseProduction: CmoOverview["production"] = {
  state: "running",
  ready: 10,
  total: 20,
  written: 15,
  pictured: 5,
  needPictures: 10,
  finishedAt: null,
  pillars: null,
  level: "all_in",
  beyondPlan: [],
  parkedForChannel: [],
  withoutPicture: [],
  retryAt: null,
  writerFailed: false,
  floor: null,
};

describe("cmo-production-utils", () => {
  it("computes production share from written, pictured, and ready counts", () => {
    // steps = 20 * 2 + 10 = 50, done = 15 + 5 + 10 = 30 -> 60%
    expect(cmoProductionShare(baseProduction)).toBe(60);
    expect(cmoProductionShare({ ...baseProduction, state: "ready" })).toBe(100);
    expect(
      cmoProductionShare({
        ...baseProduction,
        total: 0,
        written: 0,
        pictured: 0,
        needPictures: 0,
        ready: 0,
      }),
    ).toBe(0);
  });

  it("derives the active live generation stage", () => {
    expect(cmoLiveStage({ ...baseProduction, state: "planning" })).toBe(
      "planning",
    );
    expect(cmoLiveStage(baseProduction)).toBe("writing");
    expect(cmoLiveStage({ ...baseProduction, written: 20 })).toBe("media");
    expect(cmoLiveStage({ ...baseProduction, written: 20, pictured: 10 })).toBe(
      "scheduling",
    );
    expect(cmoLiveStage({ ...baseProduction, state: "ready" })).toBeNull();
    expect(cmoLiveStage({ ...baseProduction, state: "stuck" })).toBeNull();
  });

  it("maps channel names and calendar entry kinds", () => {
    expect(cmoChannelLabel("linkedin")).toBe("LinkedIn");
    expect(cmoChannelLabel("google_ads")).toBe("Google Ads");
    expect(cmoChannelLabel("custom")).toBe("custom");

    expect(
      cmoCalendarEntryKind({
        id: "1",
        date: "2026-12-02",
        channel: "linkedin",
        format: "image_post",
        title: "Launch post",
      } as never),
    ).toBe("post");
    expect(
      cmoCalendarEntryKind({
        id: "2",
        date: "2026-12-03",
        channel: "google_ads",
        format: "search_ad",
        title: "Search campaign",
      } as never),
    ).toBe("ad");
    expect(
      cmoCalendarEntryKind({
        id: "3",
        date: "2026-12-04",
        channel: "seo",
        format: "article",
        title: "Guide",
      } as never),
    ).toBe("article");
    expect(
      cmoCalendarEntryKind({
        id: "4",
        date: "2026-12-05",
        channel: "newsletter",
        format: "issue",
        title: "Monthly digest",
      } as never),
    ).toBe("newsletter");
  });

  it("builds Monday-first plan days and date range", () => {
    const entries = [
      { id: "1", date: "2026-12-03", channel: "x", format: "post", title: "A" },
      { id: "2", date: "2026-12-09", channel: "x", format: "post", title: "B" },
    ] as never;
    const days = cmoPlanDays(entries);
    // Dec 3 2026 is Thursday -> starts Monday Nov 30; Dec 9 is Wednesday -> ends Sunday Dec 13 (14 days)
    expect(days[0]).toBe("2026-11-30");
    expect(days.at(-1)).toBe("2026-12-13");
    expect(days).toHaveLength(14);

    const range = cmoPlanDateRange(entries);
    expect(range?.start.toISOString()).toBe("2026-12-03T00:00:00.000Z");
    expect(range?.end.toISOString()).toBe("2026-12-09T00:00:00.000Z");
  });

  it("counts active month posts excluding skipped, beyondPlan, and parked", () => {
    const overview = {
      production: {
        ...baseProduction,
        ready: 2,
        total: 3,
        beyondPlan: ["e4"],
        parkedForChannel: ["e5"],
      },
      approvedStrategy: {
        calendar: [
          { id: "e1", status: "scheduled" },
          { id: "e2", status: "scheduled" },
          { id: "e3", status: "draft" },
          { id: "e4", status: "draft" },
          { id: "e5", status: "draft" },
          { id: "e6", status: "skipped" },
        ],
      },
    } as unknown as CmoOverview;
    expect(cmoMonthCounts(overview)).toEqual({ ready: 2, total: 3 });
  });
});
