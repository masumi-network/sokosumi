import { describe, expect, it } from "vitest";
import {
  cmoOverview,
  cmoStrategy,
  cmoStrategyVersion,
} from "../test-fixtures/cmo";
import {
  dayIn,
  gapReason,
  greeting,
  monthEntries,
  monthMade,
  monthProgress,
  needsYou,
  todayLine,
  tomorrowPosts,
  waitingLine,
  weekAround,
  withMonthGap,
} from "./today";

const approved = cmoStrategyVersion(new Date("2026-10-01T09:00:00Z"));

describe("needsYou", () => {
  it("only asks approvers to review prepared website wording", () => {
    const seoReview = { id: "pricing", title: "Clarify the price" };
    const items = (viewerCanApprove: boolean) =>
      needsYou(cmoOverview({ viewerCanApprove, seoReview })).filter(
        (row) => row.view === "seo",
      );
    expect(items(true)).toMatchObject([
      { id: "seo-pricing", detail: seoReview.title },
    ]);
    expect(items(false)).toEqual([]);
  });
  it("lists a strategy to approve, posts to approve and a network posts wait for", () => {
    const items = needsYou(
      cmoOverview({
        drafts: [
          {
            id: "d1",
            provider: "x",
            text: "Hello",
            status: "NEEDS_APPROVAL",
            revision: 0,
            scheduledAt: null,
            publishedUrl: null,
            media: [],
            heldForReview: false,
          },
        ],
      }),
    );
    expect(items.map((item) => [item.id, item.view])).toEqual([
      ["strategy", "strategy"],
      ["drafts", "calendar"],
      ["connect", "channels"],
    ]);
    expect(items[1]?.title).toBe("1 post needs approval");
    expect(items[2]?.title).toBe("Connect LinkedIn");
    expect(items[2]?.detail).toBe("1 post is written and waits for it.");
  });

  it("asks once for every network posts wait for, so the list stays short", () => {
    const overview = cmoOverview();
    const strategy = overview.strategy;
    if (!strategy) throw new Error("fixture has a strategy");
    const [first] = strategy.calendar;
    if (!first) throw new Error("fixture has an entry");
    const waiting = ["x", "instagram", "facebook", "x"].map((channel, n) => ({
      ...first,
      id: `w${n}`,
      channel,
      status: "draft" as const,
    }));
    const items = needsYou({
      ...overview,
      strategy: { ...strategy, calendar: [first, ...waiting] },
    }).filter((item) => item.view === "channels");
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toBe("Connect LinkedIn, X, Instagram and Facebook");
    expect(items[0]?.detail).toBe("5 posts are written and wait for them.");
    expect(items[0]?.action).toBe("Open Channels");
  });

  it("is empty once everything is approved and connected", () => {
    expect(
      needsYou(
        cmoOverview({
          ...approved,
          channels: [
            {
              id: "c1",
              provider: "linkedin",
              status: "ACTIVE",
              accountName: "acme",
            } as never,
          ],
        }),
      ),
    ).toEqual([]);
  });

  it("puts running out of credits first", () => {
    const overview = cmoOverview(approved);
    const items = needsYou({
      ...overview,
      billing: { ...overview.billing, availableCredits: 0 },
    });
    expect(items[0]?.id).toBe("credits");
    expect(items[0]?.view).toBe("settings");
  });
});

describe("the week", () => {
  it("shows the two days before the day, the day and the four after", () => {
    expect(weekAround("2026-11-19")).toEqual([
      "2026-11-17",
      "2026-11-18",
      "2026-11-19",
      "2026-11-20",
      "2026-11-21",
      "2026-11-22",
      "2026-11-23",
    ]);
    // Across a month's and a year's end too.
    expect(weekAround("2026-12-01")[0]).toBe("2026-11-29");
    expect(weekAround("2026-12-29")[6]).toBe("2027-01-02");
  });

  it("takes the day in Cuso's time zone, not the server's", () => {
    const late = new Date("2026-11-19T23:30:00Z");
    expect(dayIn("Europe/Berlin", late)).toBe("2026-11-20");
    expect(dayIn("America/Los_Angeles", late)).toBe("2026-11-19");
    expect(dayIn("Not/AZone", late)).toBe("2026-11-19");
  });

  it("greets by the hour where Cuso works", () => {
    const at = new Date("2026-11-19T08:00:00Z");
    expect(greeting("Europe/Berlin", at)).toBe("Good morning");
    // Midnight in Los Angeles: no "Good evening" after the day turned.
    expect(greeting("America/Los_Angeles", at)).toBe("Hello");
    expect(
      greeting("America/Los_Angeles", new Date("2026-11-20T09:55:00Z")),
    ).toBe("Hello");
    expect(
      greeting("America/Los_Angeles", new Date("2026-11-20T04:00:00Z")),
    ).toBe("Good evening");
  });

  it("says in one line how many posts wait, for which networks", () => {
    const post = (id: string, channel: string) => ({
      id,
      date: "2026-11-21",
      channel,
      title: id,
      format: "post",
      status: "draft" as const,
      draft: "Words",
    });
    const overview = cmoOverview({
      ...cmoStrategyVersion(new Date("2026-11-02T09:00:00Z")),
      strategy: {
        ...cmoStrategy,
        calendar: [
          post("a", "youtube"),
          post("b", "instagram"),
          post("c", "instagram"),
          post("d", "tiktok"),
        ],
      },
      channels: [],
    });
    expect(waitingLine(overview)).toBe(
      "4 posts wait for YouTube, Instagram and TikTok.",
    );
    expect(waitingLine(cmoOverview({ strategy: null }))).toBeNull();
  });

  it("counts only made posts as written, so it agrees with the month bar", () => {
    const post = (id: string, format: string) => ({
      ...cmoStrategy.calendar[0],
      date: "2026-11-03",
      id,
      channel: "youtube",
      title: id,
      format,
      status: "draft" as const,
      draft: "Words",
    });
    const overview = cmoOverview({
      ...cmoStrategyVersion(new Date("2026-11-02T09:00:00Z")),
      strategy: {
        ...cmoStrategy,
        calendar: [post("made", "short"), post("making", "short")],
      },
      media: [
        { entryId: "made", kind: "video", url: "https://cdn.example/v.mp4" },
      ],
      channels: [],
    });
    expect(waitingLine(overview)).toBe("1 post waits for YouTube.");
    expect(
      monthProgress(monthEntries(overview), new Set(["made"])).written,
    ).toBe(1);
  });

  it("leaves a post that didn't go out to its own row, not the waiting count", () => {
    const post = (id: string, notSent?: string) => ({
      ...cmoStrategy.calendar[0],
      date: "2026-11-03",
      id,
      channel: "linkedin",
      title: id,
      format: "post",
      status: "draft" as const,
      draft: "Words",
      notSent,
    });
    const overview = cmoOverview({
      ...cmoStrategyVersion(new Date("2026-11-02T09:00:00Z")),
      strategy: {
        ...cmoStrategy,
        calendar: [post("waits"), post("failed", "LinkedIn refused it.")],
      },
      channels: [],
    });
    expect(waitingLine(overview)).toBe("1 post waits for LinkedIn.");
  });
});

it("counts the month by where each post stands", () => {
  const entry = (status: "idea" | "draft" | "scheduled" | "published") => ({
    id: status,
    date: "2026-11-02",
    channel: "x",
    title: status,
    format: "post",
    status,
  });
  expect(
    monthProgress(
      [
        entry("published"),
        entry("published"),
        entry("scheduled"),
        entry("draft"),
        entry("idea"),
        {
          ...entry("idea"),
          id: "ad",
          channel: "google_ads",
          format: "search ad",
        },
      ],
      new Set(),
    ),
  ).toEqual({
    out: 2,
    scheduled: 1,
    written: 1,
    notSent: 0,
    planned: 1,
    total: 5,
  });
});

it("counts a written post still waiting for its video as still to make", () => {
  const draft = {
    date: "2026-11-02",
    channel: "instagram",
    title: "Reel",
    format: "talking_video",
    status: "draft" as const,
  };
  expect(
    monthProgress(
      [
        { ...draft, id: "made" },
        { ...draft, id: "waits" },
      ],
      new Set(["made"]),
    ),
  ).toMatchObject({ written: 1, planned: 1, total: 2 });
});

it("counts a post that did not go out on its own and asks the owner to look", () => {
  const overview = cmoOverview();
  const calendar = overview.strategy?.calendar ?? [];
  const [first, ...rest] = calendar;
  if (!first) throw new Error("fixture has an entry");
  const failed = {
    ...first,
    status: "draft" as const,
    notSent: "LinkedIn refused it.",
  };
  const strategy = overview.strategy
    ? { ...overview.strategy, calendar: [failed, ...rest] }
    : null;
  const withFailed = { ...overview, strategy, approvedStrategy: strategy };
  expect(monthProgress(monthEntries(withFailed), new Set()).notSent).toBe(1);
  expect(needsYou(withFailed)).toContainEqual({
    id: "not-sent",
    title: "1 post didn't go out",
    detail: "LinkedIn refused it.",
    action: "See post",
    view: "calendar",
    entryId: first.id,
  });
});

it("leaves out the posts the plan bought does not make, as the Calendar does", () => {
  const overview = cmoOverview();
  const ids = (overview.strategy?.calendar ?? []).map((entry) => entry.id);
  const [beyond, ...made] = ids;
  if (!beyond) throw new Error("fixture has an entry");
  const month = monthEntries({
    ...overview,
    production: { ...overview.production, beyondPlan: [beyond] },
  });
  expect(month.map((entry) => entry.id).sort()).toEqual(made.sort());
});

it("counts the month once, as it goes out, whatever Core's run still makes", () => {
  const overview = cmoOverview();
  const calendar = overview.strategy?.calendar ?? [];
  const [first] = calendar;
  if (!first) throw new Error("fixture has an entry");
  const entry = (id: string, status: "idea" | "draft" | "scheduled") => ({
    ...first,
    id,
    status,
    draft: status === "idea" ? undefined : "Words",
  });
  const strategy = overview.strategy
    ? {
        ...overview.strategy,
        calendar: [
          entry("out", "scheduled"),
          entry("written", "draft"),
          entry("coming", "idea"),
          entry("beyond", "scheduled"),
        ],
      }
    : null;
  expect(
    monthMade(
      {
        ...overview,
        strategy,
        approvedStrategy: strategy,
        production: {
          ...overview.production,
          ready: 8,
          total: 11,
          beyondPlan: ["beyond"],
          parkedForChannel: [],
        },
      },
      new Date(`${first.date}T00:00:00Z`),
    ),
  ).toEqual({ ready: 2, total: 3 });
});

it("leaves out a post whose day passed before it was made: it never goes out", () => {
  // entry.fyi, 2026-11-23: three X posts of 22 Nov read "To make" all month.
  const overview = cmoOverview({ ...approved });
  const [first] = overview.strategy?.calendar ?? [];
  if (!first) throw new Error("fixture has an entry");
  const strategy = overview.strategy && {
    ...overview.strategy,
    calendar: [
      { ...first, id: "past", date: "2026-11-22", status: "idea" as const },
      {
        ...first,
        id: "sent",
        date: "2026-11-22",
        status: "published" as const,
      },
      { ...first, id: "next", date: "2026-11-24", status: "idea" as const },
    ],
  };
  const month = { ...overview, strategy, approvedStrategy: strategy };
  const now = new Date("2026-11-23T08:00:00Z");
  expect(monthEntries(month, now).map((entry) => entry.id)).toEqual([
    "sent",
    "next",
  ]);
  expect(monthMade(month, now)).toEqual({ ready: 1, total: 2 });
});

it("leaves a post X paused out of Needs you: it is still scheduled, and Core retries it", () => {
  const overview = cmoOverview();
  const [first, ...rest] = overview.strategy?.calendar ?? [];
  if (!first) throw new Error("fixture has an entry");
  const paused = {
    ...first,
    status: "scheduled" as const,
    notSent: "X paused our posting for now; Cuso will try again.",
  };
  const strategy = overview.strategy
    ? { ...overview.strategy, calendar: [paused, ...rest] }
    : null;
  const held = { ...overview, strategy, approvedStrategy: strategy };
  expect(needsYou(held).map((item) => item.id)).not.toContain("not-sent");
  expect(monthProgress(monthEntries(held), new Set())).toMatchObject({
    notSent: 0,
    scheduled: 1,
  });
});

describe("todayLine", () => {
  const hired = cmoOverview({ ...approved });
  const made = monthMade(hired);
  const at = (state: (typeof hired)["production"]["state"]) => ({
    ...hired,
    production: { ...hired.production, state },
  });

  it("keeps the foreground step visible when publishing is ready", () => {
    const data = at("ready");
    data.production.publishing = {
      scheduled: 1,
      scheduledChannels: ["x"],
      written: 0,
      waitingChannels: [],
      paused: 0,
      pausedChannels: [],
      draftId: null,
      needsApproval: 0,
    };
    expect(todayLine(data, 0)).toBe("Here's your publishing schedule.");
    const busy = {
      ...data,
      botStatus: "RUNNING" as const,
      activity: { step: "Reading replies", reasoning: null },
    };
    expect(todayLine(busy, 0)).toBe("I'm on it: Reading replies.");
    expect(todayLine(busy, 1)).toBe("One thing needs you.");
  });

  // cmo-v22: after payment Core plans the month before any post is made.
  it("says Cuso is planning the month, never that nothing needs doing", () => {
    expect(todayLine(at("planning"), 0)).toBe(
      "I'm planning your month, topic by topic. It takes a few minutes, then I make every post.",
    );
  });

  it("never says nothing needs doing while the month stopped half made", () => {
    const line = todayLine(at("stuck"), 0);
    expect(line).not.toMatch(/Nothing needs you|on its day/);
    expect(line).toBe(
      `I stopped making your month at ${made.ready} of ${made.total}. My last try made nothing new, so I try the rest again soon.`,
    );
  });

  it("says when a stopped month is tried again, in the owner's time", () => {
    const stopped = at("stuck");
    const line = todayLine(
      {
        ...stopped,
        timeZone: "Europe/Zurich",
        production: {
          ...stopped.production,
          retryAt: new Date(Date.now() + 60_000).toISOString(),
        },
      },
      0,
    );
    expect(line).toMatch(/so I try the rest again (tomorrow )?at \d\d:\d\d\.$/);
  });

  it("says a month stopped by Core's writer is our fault, not Cuso's", () => {
    const stopped = at("stuck");
    const line = todayLine(
      {
        ...stopped,
        timeZone: "Europe/Zurich",
        production: {
          ...stopped.production,
          writerFailed: true,
          retryAt: new Date(Date.now() + 60_000).toISOString(),
        },
      },
      0,
    );
    expect(line).toMatch(
      new RegExp(
        `^Your month is delayed at ${made.ready} of ${made.total}\\. Something on our side stopped it; I try again (tomorrow )?at \\d\\d:\\d\\d\\.$`,
      ),
    );
  });

  it("says a month Core stopped writing is not tried again, without a retry time", () => {
    const stopped = at("stuck");
    const line = todayLine(
      {
        ...stopped,
        production: {
          ...stopped.production,
          writerFailed: true,
          retryAt: null,
        },
      },
      0,
    );
    expect(line).toBe(
      "I couldn't finish this month's posts. Our team has been told, and I won't try again on my own.",
    );
    expect(line).not.toMatch(/again soon|try again \(/);
  });

  it("does not promise more posts when the calendar is already ready", () => {
    expect(todayLine(at("starting"), 0)).toBe(
      "1 post is ready on your calendar.",
    );
  });

  // A running month counts its posts; one with none shows nowhere.
  const running = {
    ...at("running"),
    production: { ...hired.production, state: "running" as const, total: 1 },
  };

  it("names the month beside what needs the owner, never hiding it", () => {
    expect(todayLine(running, 1)).toBe(
      "One thing needs you. 1 post is ready on your calendar.",
    );
    expect(todayLine(at("planning"), 1)).toBe(
      "One thing needs you. I'm still planning your month.",
    );
    expect(todayLine(at("stuck"), 2)).toBe(
      "2 things need you. Your month continues soon.",
    );
    // Posts already made: it started, then could not resume.
    expect(todayLine(at("blocked"), 1)).toBe(
      "One thing needs you. I couldn't resume your month yet.",
    );
    // Nothing made or written: it has not started.
    const unstarted = at("blocked");
    expect(
      todayLine(
        {
          ...unstarted,
          strategy: null,
          approvedStrategy: null,
          production: { ...unstarted.production, ready: 0, written: 0 },
        },
        1,
      ),
    ).toBe("One thing needs you. Your month hasn't started yet.");
    const givenUp = at("stuck");
    expect(
      todayLine(
        {
          ...givenUp,
          production: {
            ...givenUp.production,
            writerFailed: true,
            retryAt: null,
          },
        },
        1,
      ),
    ).toBe("One thing needs you. I couldn't finish this month's posts.");
    expect(todayLine(at("ready"), 1)).toBe(
      "One thing needs you. The rest is on me.",
    );
  });

  it("leaves the month out while Cuso is paused or out of credits: their banners speak", () => {
    expect(todayLine({ ...running, subscriptionActive: false }, 1)).toBe(
      "One thing needs you. The rest is on me.",
    );
    expect(
      todayLine(
        { ...running, billing: { ...running.billing, availableCredits: 0 } },
        1,
      ),
    ).toBe("One thing needs you. The rest is on me.");
  });

  it("says nothing needs the owner only once the month is made", () => {
    expect(todayLine(at("ready"), 0)).toBe(
      "Check Calendar to see what's scheduled.",
    );
  });
});

it("shows only tomorrow's active account deliveries across the spring clock change", () => {
  const now = new Date("2026-03-28T22:45:00Z");
  const delivery = {
    status: "SCHEDULED" as const,
    connectionId: "current",
    scheduledAt: new Date("2026-03-29T21:59Z"),
  };
  const entry = {
    ...cmoStrategy.calendar[0]!,
    socialPostId: "a",
    date: "2026-03-29",
    status: "scheduled" as const,
    delivery,
  };
  const overview = cmoOverview({
    channels: [
      {
        id: "current",
        status: "ACTIVE",
        provider: "LinkedIn",
        handle: null,
        displayName: null,
        personalProfile: true,
      },
      {
        id: "old",
        status: "EXPIRED",
        provider: "linkedin",
        handle: null,
        displayName: null,
        personalProfile: true,
      },
    ],
    timeZone: "Europe/Berlin",
    approvedStrategy: {
      ...cmoStrategy,
      calendar: [
        entry,
        {
          ...entry,
          id: "expired",
          delivery: { ...delivery, connectionId: "old" },
        },
        {
          ...entry,
          id: "stale",
          delivery: { ...delivery, connectionId: "deleted" },
        },
        {
          ...entry,
          id: "today",
          delivery: { ...delivery, scheduledAt: new Date("2026-03-28T22:59Z") },
        },
        {
          ...entry,
          id: "later",
          delivery: { ...delivery, scheduledAt: new Date("2026-03-29T22:00Z") },
        },
        { ...entry, id: "missed", notSent: "Disconnected" },
        { ...entry, id: "draft", status: "draft" },
        { ...entry, id: "skipped", status: "skipped" },
        { ...entry, id: "beyond" },
        { ...entry, id: "parked" },
        { ...entry, id: "other", channel: "x" },
      ],
    },
    production: {
      ...cmoOverview().production,
      beyondPlan: ["beyond"],
      parkedForChannel: ["parked"],
    },
  });
  expect(tomorrowPosts(overview, now).map((post) => post.entry.id)).toEqual([
    "a",
  ]);
  expect(
    tomorrowPosts({ ...overview, subscriptionActive: false }, now),
  ).toEqual([]);
});

describe("withMonthGap", () => {
  const paused = {
    stage: "paused" as const,
    title: "Month delayed",
    countLabel: "tries again soon",
    detail: "Your month is delayed.",
    percent: 98,
  };
  const gap = {
    ready: 248,
    total: 252,
    missing: 4,
    mostly: true,
    givenUp: false,
    picturesOnly: true,
    ourSide: false,
    when: "at 14:00",
  };

  it("names what is missing and when he tries again, in the line Today renders", () => {
    expect(withMonthGap(paused, gap, true)).toEqual({
      ...paused,
      title: "Month almost made",
      detail:
        "248 of 252 posts are created. The last 4 still need their picture or video. His last try made nothing new, so he tries again at 14:00. Nothing for you to do.",
    });
    // Something else on Today needs the owner: never "nothing to do".
    expect(withMonthGap(paused, gap, false)?.detail).toBe(
      "248 of 252 posts are created. The last 4 still need their picture or video. His last try made nothing new, so he tries again at 14:00.",
    );
    expect(withMonthGap(paused, { ...gap, givenUp: true }, true)?.detail).toBe(
      "248 of 252 posts are created. He couldn't create the last 4, and our team has been told. He won't try again on his own. Nothing for you to do.",
    );
  });

  it("never counts zero missing posts when this month's are all made", () => {
    expect(gapReason({ ...gap, missing: 0, mostly: false })).toBe(
      "The rest still need their picture or video. My last try made nothing new, so I try again at 14:00.",
    );
  });

  it("keeps the stopped line when much of the month is missing", () => {
    expect(withMonthGap(paused, { ...gap, mostly: false }, true)).toBe(paused);
    expect(withMonthGap(paused, null, true)).toBe(paused);
  });
});
