import { describe, expect, it } from "vitest";
import { cmoOverview } from "../test-fixtures/cmo";
import {
  dismissedChannelSet,
  generatesOnDate,
  isDailyReactiveEntry,
  isDismissedIdea,
  nextRollingBatch,
  parkedByChannel,
  parkedEntryIds,
  parkedPostsNote,
  upcomingEntryIds,
  upcomingHorizonNote,
} from "./parked";
import { monthEntries, monthMade } from "./today";

describe("parked channels and active month counts", () => {
  const calendar = [
    {
      id: "li-1",
      date: "2026-11-10",
      time: "09:00",
      channel: "linkedin",
      format: "text",
      title: "Connected LinkedIn post",
      status: "scheduled" as const,
      draft: "Ready.",
    },
    {
      id: "ig-1",
      date: "2026-11-11",
      time: "10:00",
      channel: "instagram",
      format: "carousel",
      title: "Parked Instagram carousel",
      status: "idea" as const,
    },
    {
      id: "ig-2",
      date: "2026-11-13",
      time: "10:00",
      channel: "instagram",
      format: "short_video",
      title: "Parked Instagram reel",
      status: "idea" as const,
    },
    {
      id: "fb-1",
      date: "2026-11-14",
      time: "11:00",
      channel: "facebook",
      format: "post",
      title: "Turned off Facebook post",
      status: "idea" as const,
    },
  ];

  const base = cmoOverview({
    channels: [
      {
        id: "c1",
        provider: "linkedin",
        handle: "acme",
        displayName: "Acme",
        status: "ACTIVE",
        personalProfile: false,
      },
    ],
    approvedStrategy: {
      month: "2026-11",
      summary: "Summary",
      goals: [],
      channels: [
        { channel: "linkedin", cadence: "2 a week" },
        { channel: "instagram", cadence: "2 a week" },
        { channel: "facebook", cadence: "1 a week" },
      ],
      pillars: [],
      mix: [],
      calendar,
      questions: [],
      dismissedChannels: ["facebook"],
    },
    strategy: {
      month: "2026-11",
      summary: "Summary",
      goals: [],
      channels: [
        { channel: "linkedin", cadence: "2 a week" },
        { channel: "instagram", cadence: "2 a week" },
        { channel: "facebook", cadence: "1 a week" },
      ],
      pillars: [],
      mix: [],
      calendar,
      questions: [],
      dismissedChannels: ["facebook"],
    },
    production: {
      ...cmoOverview().production,
      parkedForChannel: ["ig-1", "ig-2", "fb-1"],
    },
  });

  it("groups parked posts by strategy channel and omits dismissed channels", () => {
    expect(parkedEntryIds(base)).toEqual(new Set(["ig-1", "ig-2", "fb-1"]));
    expect(dismissedChannelSet(base)).toEqual(new Set(["facebook"]));
    const groups = parkedByChannel(base);
    expect(groups.map((item) => [item.channel, item.count])).toEqual([
      ["instagram", 2],
    ]);
  });

  it("excludes parked and dismissed ideas from active monthEntries and monthMade counts", () => {
    const now = new Date("2026-11-05T08:00:00Z");
    expect(monthEntries(base, now).map((item) => item.id)).toEqual(["li-1"]);
    expect(monthMade(base, now)).toEqual({ ready: 1, total: 1 });
  });

  it("never hides already-written drafts even if the channel was dismissed", () => {
    const written = {
      ...calendar[3]!,
      status: "draft" as const,
      draft: "Already written.",
    };
    expect(
      isDismissedIdea(written, new Set(["facebook"]), new Set(["linkedin"])),
    ).toBe(false);
    expect(
      isDismissedIdea(
        calendar[3]!,
        new Set(["facebook"]),
        new Set(["linkedin"]),
      ),
    ).toBe(true);
  });

  it("ignores a stored dismissal of a channel that is not social", () => {
    const stored = cmoOverview({
      ...base,
      approvedStrategy: {
        ...base.approvedStrategy!,
        dismissedChannels: ["newsletter", "Facebook"],
      },
    });
    expect([...dismissedChannelSet(stored)]).toEqual(["facebook"]);
  });

  it("formats a plain parked-posts note listing unconnected channels", () => {
    expect(parkedPostsNote(base)).toBe("+ 2 more when you connect Instagram");
    const multi = cmoOverview({
      ...base,
      approvedStrategy: {
        ...base.approvedStrategy!,
        channels: [
          { channel: "linkedin", cadence: "2 a week" },
          { channel: "instagram", cadence: "2 a week" },
          { channel: "facebook", cadence: "1 a week" },
          { channel: "youtube", cadence: "1 a week" },
        ],
        calendar: [
          ...calendar,
          {
            id: "yt-1",
            date: "2026-11-15",
            time: "12:00",
            channel: "youtube",
            format: "short_video",
            title: "Parked YouTube Short",
            status: "idea" as const,
          },
        ],
        dismissedChannels: [],
      },
      production: {
        ...base.production,
        parkedForChannel: ["ig-1", "ig-2", "fb-1", "yt-1"],
      },
    });
    expect(parkedPostsNote(multi)).toBe(
      "+ 4 more when you connect Instagram, Facebook, and YouTube",
    );
    expect(
      parkedPostsNote(
        cmoOverview({
          ...base,
          production: { ...base.production, parkedForChannel: [] },
        }),
      ),
    ).toBeNull();
  });

  it("computes rolling 7-day horizon dates, next batch, and daily reactive badges", () => {
    expect(generatesOnDate("2026-12-20", 7)).toBe("2026-12-13");
    const rolling = cmoOverview({
      ...base,
      approvedStrategy: {
        ...base.approvedStrategy!,
        calendar: [
          ...calendar,
          {
            id: "li-future-1",
            date: "2026-11-22",
            time: "09:00",
            channel: "linkedin",
            format: "post",
            title: "Future LinkedIn post",
            status: "idea" as const,
          },
          {
            id: "li-future-2",
            date: "2026-11-22",
            time: "14:00",
            channel: "linkedin",
            format: "post",
            title: "Second future post",
            status: "idea" as const,
          },
        ],
      },
      production: {
        ...base.production,
        upcomingForHorizon: ["li-future-1", "li-future-2"],
        horizonDays: 7,
        horizonUntil: "2026-11-17",
      },
    });
    expect(upcomingEntryIds(rolling)).toEqual(
      new Set(["li-future-1", "li-future-2"]),
    );
    expect(nextRollingBatch(rolling)).toEqual({
      postDate: "2026-11-22",
      generatesOn: "2026-11-15",
      count: 2,
      totalUpcoming: 2,
    });
    expect(upcomingHorizonNote(rolling)).toBe(
      "2 more planned for this month, generated automatically 7 days ahead",
    );
    expect(
      isDailyReactiveEntry({
        ...calendar[0]!,
        angle: "news_share",
      }),
    ).toBe(true);
    expect(
      isDailyReactiveEntry({
        ...calendar[0]!,
        angle: "breaking_news",
      }),
    ).toBe(true);
    expect(
      isDailyReactiveEntry({
        ...calendar[0]!,
        why: "Reacting to today's news release",
      }),
    ).toBe(true);
    // Evergreen monthly slots using a trend format are not daily news adds.
    expect(
      isDailyReactiveEntry({
        ...calendar[0]!,
        angle: "trend_adapted",
      }),
    ).toBe(false);
    expect(isDailyReactiveEntry(calendar[0]!)).toBe(false);
  });
});
