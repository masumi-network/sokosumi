import { describe, expect, it } from "vitest";

import {
  competitors,
  noCompetitors,
} from "../app/design-system/app/competitors-fixture";
import { seo } from "../app/design-system/app/fixtures";
import {
  cmoOverview,
  cmoStrategy,
  cmoStrategyVersion,
} from "../test-fixtures/cmo";
import {
  competitorsLead,
  dayName,
  pageLead,
  seoLead,
  trendsLead,
} from "./page-lead";
import { isSiteFix } from "./seo-next";

const NOW = new Date("2026-11-20T10:00:00Z");
const BERLIN = "Europe/Berlin";
const approved = cmoStrategyVersion(new Date("2026-11-02T09:00:00Z"));
const linkedin = {
  id: "c1",
  provider: "linkedin",
  handle: "acme",
  displayName: "Acme",
  status: "ACTIVE",
  personalProfile: false,
};
const entry = (
  id: string,
  channel: string,
  status: "draft" | "scheduled" | "published" | "idea",
) => ({
  id,
  date: "2026-11-21",
  channel,
  title: `Post ${id}`,
  format: "post",
  status,
  draft: "Words",
});
const month = (entries: ReturnType<typeof entry>[]) => ({
  ...approved,
  strategy: { ...cmoStrategy, calendar: entries },
});
const review = (nextRunAt: Date) => ({
  routines: [
    {
      key: "cmo-weekly-review",
      name: "Weekly review",
      when: "Mondays at 09:00",
      description: "",
      nextRunAt,
      timezone: BERLIN,
    },
  ],
});

describe("dayName", () => {
  it("says today and tomorrow on Cuso's clock, else the weekday", () => {
    expect(dayName("2026-11-20T18:00:00Z", BERLIN, NOW)).toBe("today");
    // 23:30 UTC on Friday is already Saturday in Berlin.
    expect(dayName("2026-11-20T23:30:00Z", BERLIN, NOW)).toBe("tomorrow");
    expect(dayName("2026-11-23T08:00:00Z", BERLIN, NOW)).toBe("Monday");
  });
});

describe("pageLead", () => {
  it("leaves Today to its greeting", () => {
    expect(pageLead("today", cmoOverview(), NOW)).toBeNull();
  });

  it("gives the chat no lead: the thread starts at the top", () => {
    expect(pageLead("chat", cmoOverview(), NOW)).toBeNull();
  });

  it("counts the posts that wait for a network on Channels", () => {
    const overview = cmoOverview({
      ...month([entry("a", "facebook", "draft"), entry("b", "x", "draft")]),
      channels: [linkedin],
    });
    expect(pageLead("channels", overview, NOW)).toMatchObject({
      kicker: "Channels",
      title: "2 posts wait for you.",
    });
  });

  it("says how many networks are connected once nothing waits", () => {
    const overview = cmoOverview({
      ...month([entry("a", "linkedin", "scheduled")]),
      channels: [linkedin],
    });
    expect(pageLead("channels", overview, NOW)?.title).toBe(
      "1 network connected.",
    );
    expect(
      pageLead("channels", cmoOverview({ channels: [], strategy: null }), NOW)
        ?.title,
    ).toBe("Connect a network.");
  });

  it("names the day the first numbers come on Results", () => {
    const overview = cmoOverview({
      ...month([entry("a", "linkedin", "scheduled")]),
      ...review(new Date("2026-11-23T08:00:00Z")),
      posts: { draft: 0, scheduled: 1, published: 0, failed: 0 },
    });
    expect(pageLead("results", overview, NOW)?.title).toBe(
      "Numbers start Monday.",
    );
  });

  it("counts what is out once a weekly report read it", () => {
    const overview = cmoOverview({
      ...month([entry("a", "linkedin", "published")]),
      ...review(new Date("2026-11-23T08:00:00Z")),
      posts: { draft: 0, scheduled: 0, published: 1, failed: 0 },
      updates: [
        {
          id: "u1",
          kind: "weekly",
          headline: "Week one",
          at: new Date("2026-11-16T08:00:00Z"),
          revertible: false,
          revertedAt: null,
          posts: [],
          media: [],
        },
      ],
    });
    expect(pageLead("results", overview, NOW)?.title).toBe(
      "1 post out so far.",
    );
  });

  it("counts the month's posts on the Calendar, ads left out", () => {
    const overview = cmoOverview({
      ...month([
        entry("a", "linkedin", "scheduled"),
        entry("b", "x", "draft"),
        { ...entry("c", "google_ads", "draft"), format: "search_ad" },
      ]),
    });
    expect(pageLead("calendar", overview, NOW)).toEqual({
      kicker: "Calendar · November",
      title: "2 posts this month.",
    });
  });

  it("says what is being planned, not the examples, while a paid month is planned", () => {
    const overview = cmoOverview({
      ...month([
        entry("a", "linkedin", "draft"),
        entry("b", "x", "draft"),
        entry("c", "instagram", "draft"),
        entry("d", "tiktok", "draft"),
      ]),
    });
    const planning = {
      ...overview,
      production: {
        ...overview.production,
        state: "planning" as const,
        floor: { promised: 216, made: 0 },
      },
    };
    expect(pageLead("calendar", planning, NOW)).toEqual({
      kicker: "Calendar · November",
      title: "At least 216 posts are being planned.",
    });
  });

  it("dates the approval on Strategy and leaves its goal the headline", () => {
    expect(pageLead("strategy", cmoOverview(approved), NOW)).toEqual({
      kicker: "Strategy · approved 2 Nov",
    });
    expect(pageLead("strategy", cmoOverview(), NOW)?.kicker).toBe(
      "Strategy · draft",
    );
  });
});

const withoutConsole = {
  ...seo,
  searchConsole: { ...seo.searchConsole, totals: null, previousTotals: null },
};

describe("seoLead", () => {
  it("leads with clicks from Google and their trend once Search Console is in", () => {
    const { brandClicks: _, ...plain } = seo;
    expect(seoLead(plain, BERLIN, NOW)).toEqual({
      kicker: "SEO · acme.io on Google",
      title: "412 clicks from Google.",
      line: "In the last 28 days, +12% on the 28 days before.",
    });
  });

  it("leads with the name when most clicks come from it, so the count does not read as a win", () => {
    expect(seoLead(seo, BERLIN, NOW)).toEqual({
      kicker: "SEO · acme.io on Google",
      title: "Most people find you by typing your name.",
      line: "Where Google names the search, 7 in 10 clicks came from your name. 412 clicks in all. In the last 28 days, +12% on the 28 days before.",
    });
  });

  it("counts the page changes to make without Search Console", () => {
    const seo = { ...withoutConsole };
    const open = seo.pageChanges.filter(
      (c) => c.status === "open" && !isSiteFix(c),
    ).length;
    expect(seoLead(seo, BERLIN, NOW).title).toBe(
      `${open} ${open === 1 ? "change" : "changes"} to make.`,
    );
    expect(seoLead(seo, BERLIN, NOW).kicker).toMatch(
      /^SEO · audit of acme\.io, /,
    );
    // The line speaks of the changes, never "each one" after the checks.
    expect(seoLead(seo, BERLIN, NOW).line).toMatch(
      /checks passed\. (The change|Each change) below comes with the exact new text to copy\.( Next check \w+\.)?$/,
    );
  });

  it("names the technical fixes as the builder's, and says when the next check runs", () => {
    const fixes = withoutConsole.pageChanges.filter(
      (c) => c.status === "open" && isSiteFix(c),
    );
    expect(fixes.length).toBeGreaterThan(0);
    const lead = seoLead(
      {
        ...withoutConsole,
        pageChanges: fixes,
        audit: {
          ...withoutConsole.audit,
          nextRunAt: new Date("2026-11-23T06:00:00Z"),
        },
      },
      BERLIN,
      NOW,
    );
    expect(lead.title).toBe(
      `${fixes.length} ${fixes.length === 1 ? "fix" : "fixes"} for whoever builds your site.`,
    );
    expect(lead.line).toMatch(/send it on\. Next check Monday\.$/);
  });

  it("says nothing is to change, and when the first audit runs", () => {
    const seo = withoutConsole;
    const done = { ...seo, pageChanges: [] };
    expect(seoLead(done, BERLIN, NOW).title).toBe("Nothing to change.");
    const fresh = {
      ...done,
      audit: { ...seo.audit, latest: null },
    };
    expect(seoLead(fresh, BERLIN, NOW)).toMatchObject({
      kicker: "SEO",
      title: "First audit Monday.",
    });
  });
});

describe("competitorsLead", () => {
  it("names the check's calendar day in every time zone", () => {
    const feed = competitors.feed;
    if (!feed) throw new Error("fixture has no feed");
    const zone = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
    try {
      // A check day is stored as midnight UTC, the evening before in LA.
      expect(
        competitorsLead({
          ...competitors,
          feed: { ...feed, checkDay: "2026-11-19" },
        }).kicker,
      ).toBe("Competitors · checked 19 Nov");
    } finally {
      process.env.TZ = zone;
    }
  });

  it("leads with the big moves", () => {
    const big = competitors.feed?.items.filter((item) => item.big).length ?? 0;
    expect(competitorsLead(competitors).title).toBe(
      big === 1 ? "One big move this week." : `${big} big moves this week.`,
    );
  });

  it("calls a week without a move quiet, and an empty list empty", () => {
    const feed = competitors.feed;
    if (!feed) throw new Error("fixture has no feed");
    expect(
      competitorsLead({ ...competitors, feed: { ...feed, items: [] } }).title,
    ).toBe("A quiet week.");
    expect(
      competitorsLead({
        ...competitors,
        feed: {
          ...feed,
          items: feed.items.map((item) => ({ ...item, big: false })),
        },
      }).title,
    ).toMatch(/^(One move|\d+ moves) this week\.$/);
    expect(competitorsLead({ ...noCompetitors, competitors: [] }).title).toBe(
      "Nobody watched yet.",
    );
  });
});

describe("trendsLead", () => {
  it("explains an empty watchlist before accounts are added", () => {
    expect(
      trendsLead({
        breakoutsCount: 0,
        risingCount: 0,
        watchedCount: 0,
        maxSources: 15,
        platform: null,
        windowDays: 14,
      }),
    ).toEqual({
      kicker: "What's working",
      title: "No accounts watched yet.",
      line: "Watch up to 15 accounts in your market to spot repeatable post formats as they take off.",
    });
  });

  it("counts breakouts and rising formats with active filter scope", () => {
    expect(
      trendsLead({
        breakoutsCount: 3,
        risingCount: 2,
        watchedCount: 8,
        maxSources: 15,
        platform: "tiktok",
        windowDays: 7,
      }),
    ).toEqual({
      kicker: "What's working · TikTok · last 7 days",
      title: "3 breakout posts right now.",
      line: "2 rising formats showing up across networks and in your market right now.",
    });
  });

  it("handles filtered and unfiltered quiet states cleanly", () => {
    expect(
      trendsLead({
        breakoutsCount: 0,
        risingCount: 0,
        watchedCount: 5,
        maxSources: 15,
        platform: "linkedin",
        windowDays: 14,
      }).title,
    ).toBe("No breakout posts on LinkedIn yet.");

    expect(
      trendsLead({
        breakoutsCount: 0,
        risingCount: 0,
        watchedCount: 5,
        maxSources: 15,
        platform: null,
        windowDays: 14,
      }).title,
    ).toBe("Watching 5 accounts.");
  });

  it("reports load failures honestly without claiming zero watched accounts", () => {
    expect(
      trendsLead({
        breakoutsCount: 0,
        risingCount: 0,
        watchedCount: null,
        maxSources: 15,
        platform: null,
        windowDays: 14,
        breakoutsFailed: true,
        watchlistFailed: true,
      }),
    ).toEqual({
      kicker: "What's working",
      title: "What's working did not load.",
    });

    expect(
      trendsLead({
        breakoutsCount: 0,
        risingCount: 0,
        watchedCount: 3,
        maxSources: 15,
        platform: null,
        windowDays: 14,
        breakoutsFailed: true,
      }).title,
    ).toBe("Breakout posts did not load.");

    expect(
      trendsLead({
        breakoutsCount: 0,
        risingCount: 0,
        watchedCount: null,
        maxSources: 15,
        platform: null,
        windowDays: 14,
        watchlistFailed: true,
      }).title,
    ).toBe("Your watched accounts did not load.");
  });
});
