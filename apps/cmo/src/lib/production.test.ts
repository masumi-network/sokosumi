import type { CmoOverview } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";

import {
  cmoOverview,
  cmoStrategy,
  cmoStrategyVersion,
} from "../test-fixtures/cmo";
import {
  liveMonthGeneration,
  monthGivenUp,
  monthStatus,
  onlyLaterPostsLeft,
  planningLine,
  productionShare,
  productionSteps,
  readyThroughLabel,
  retryWhen,
  stoppedNote,
  withoutPictureLine,
} from "./production";
import { todayLine } from "./today";

const production = {
  state: "running" as const,
  ready: 0,
  total: 10,
  written: 0,
  pictured: 0,
  needPictures: 6,
  finishedAt: null,
  pillars: null,
  level: "all_in" as const,
  beyondPlan: [],
  parkedForChannel: [],
  withoutPicture: [],
  retryAt: null,
  writerFailed: false,
  floor: null,
};

describe("production progress", () => {
  it("moves while Cuso writes, before any piece is finished", () => {
    expect(productionShare(production)).toBe(0);
    expect(productionShare({ ...production, written: 5 })).toBe(19);
    expect(
      productionShare({ ...production, written: 10, pictured: 6, ready: 10 }),
    ).toBe(100);
    expect(productionShare({ ...production, state: "ready" })).toBe(100);
  });

  it("names both passes, and words alone when nothing needs a picture", () => {
    expect(productionSteps({ ...production, written: 4, pictured: 1 })).toBe(
      "Words 4 of 10 · Pictures 1 of 6",
    );
    expect(productionSteps({ ...production, needPictures: 0 })).toBe(
      "Words 0 of 10",
    );
  });

  it("says when a stopped month is tried again, in the owner's time zone", () => {
    const now = new Date("2026-11-23T02:00:00Z");
    expect(retryWhen("2026-11-23T05:16:00Z", "Europe/Zurich", now)).toBe(
      "at 06:16",
    );
    expect(retryWhen("2026-11-23T09:00:00Z", "America/Los_Angeles", now)).toBe(
      "tomorrow at 01:00",
    );
    expect(retryWhen(null, "Europe/Zurich", now)).toBe("soon");
  });

  it("names the posts whose picture never fit the brand", () => {
    expect(withoutPictureLine(production)).toBeNull();
    expect(withoutPictureLine({ ...production, withoutPicture: ["a"] })).toBe(
      "1 post has no picture: none he made fit your brand, so it stays a draft.",
    );
  });
});

describe("stoppedNote", () => {
  const stuck = { ...production, state: "stuck" as const, written: 4 };
  const at = new Date(Date.now() + 60_000).toISOString();

  it("says a month Core gave up on is not tried again, and never 'soon'", () => {
    const given = { ...stuck, writerFailed: true, retryAt: null };
    expect(monthGivenUp(given)).toBe(true);
    expect(stoppedNote(given, 10, "UTC")).toBe(
      "He couldn't finish this month's posts. Our team has been told, and he won't try again on his own.",
    );
  });

  it("keeps the retry time for a month that runs again", () => {
    const ours = { ...stuck, writerFailed: true, retryAt: at };
    expect(monthGivenUp(ours)).toBe(false);
    expect(stoppedNote(ours, 10, "UTC")).toMatch(
      /^Words 4 of 10 · Pictures 0 of 6\. Something on our side stopped him\. We're fixing it, and he tries again (tomorrow )?at \d\d:\d\d\.$/,
    );
    expect(stoppedNote({ ...stuck, retryAt: at }, 10, "UTC")).toMatch(
      /His last try made nothing new, so he tries the rest again (tomorrow )?at \d\d:\d\d\.$/,
    );
  });

  it("is only for a stopped month", () => {
    expect(
      monthGivenUp({ ...production, writerFailed: true, retryAt: null }),
    ).toBe(false);
  });
});

describe("planningLine", () => {
  it("names the plan's minimum while Core plans the month, and nothing after", () => {
    expect(
      planningLine({
        ...production,
        state: "planning",
        floor: { promised: 1204, made: 0 },
      }),
    ).toBe("At least 1,204 posts are being planned.");
    expect(planningLine({ ...production, state: "planning" })).toBe(
      "Your month is being planned.",
    );
    expect(planningLine(production)).toBeNull();
  });
});

describe("liveMonthGeneration", () => {
  const approved = cmoStrategyVersion(new Date("2026-11-01T09:00:00Z"));

  it("reports planning stage with the real plan floor while calendar holds only examples", () => {
    const overview = cmoOverview({
      ...approved,
      strategy: {
        ...cmoStrategy,
        channels: [
          { channel: "x", cadence: "4 a day" },
          { channel: "linkedin", cadence: "4 a week" },
        ],
        monthWriter: { state: "examples", attempts: 0 },
      },
      production: {
        ...production,
        state: "planning",
        total: 6,
        level: "all_in",
      },
    });
    const live = liveMonthGeneration(overview);
    expect(live).toMatchObject({
      stage: "planning",
      title: "Planning your month, topic by topic",
      percent: null,
      hasVisuals: true,
    });
    expect(live?.countLabel).toBe("At least 128 posts");
    expect(live?.detail).not.toMatch(/\b6 posts\b/);
  });

  it("says when he tries again while planning waits between tries", () => {
    const overview = cmoOverview({
      ...approved,
      timeZone: "UTC",
      strategy: {
        ...cmoStrategy,
        monthWriter: { state: "writing", attempts: 3, stalled: 3 },
      },
      production: {
        ...production,
        state: "planning",
        retryAt: "2026-12-18T22:34:00.000Z",
      },
    });
    const live = liveMonthGeneration(
      overview,
      new Date("2026-12-18T19:40:00Z"),
    );
    expect(live).toMatchObject({
      stage: "planning",
      title: "Planning is taking longer",
      countLabel: "tries again at 22:34",
      percent: null,
    });
    expect(live?.detail).toBe(
      "He couldn't plan every post yet. He tries the rest again at 22:34. You can close this tab; we'll email you as soon as all your posts are ready.",
    );
  });

  it("keeps showing active production for the approved strategy even when a newer unapproved draft exists", () => {
    const newerDraft = cmoStrategyVersion(null);
    const overview = cmoOverview({
      ...newerDraft,
      strategy: { ...cmoStrategy, summary: "Unapproved draft edit" },
      approvedStrategy: {
        ...cmoStrategy,
        channels: [
          { channel: "x", cadence: "4 a day" },
          { channel: "linkedin", cadence: "4 a week" },
        ],
        monthWriter: { state: "examples", attempts: 0 },
      },
      production: {
        ...production,
        state: "planning",
        total: 6,
        level: "all_in",
      },
    });
    expect(liveMonthGeneration(overview)).toMatchObject({
      stage: "planning",
      countLabel: "At least 128 posts",
    });
  });

  it("goes quiet once today and tomorrow are ready and only later posts are left", () => {
    const now = new Date("2026-12-20T16:00:00Z");
    const later = (unreadyFrom: string | null) =>
      cmoOverview({
        ...approved,
        production: {
          ...production,
          state: "running",
          total: 54,
          written: 54,
          pictured: 32,
          needPictures: 43,
          ready: 43,
          unreadyFrom,
        },
      });
    // NMKR, 2026-12-20: everything through the 23rd ready, videos for the 24th on.
    const quiet = later("2026-12-24");
    expect(onlyLaterPostsLeft(quiet, now)).toBe(true);
    expect(liveMonthGeneration(quiet, now)).toBeNull();
    expect(readyThroughLabel(quiet)).toBe("23 Dec");
    expect(todayLine(quiet, 0, now)).toBe(
      "Everything through 23 Dec is ready. I'm making the rest.",
    );

    // Tomorrow's post still waits: the strip stays.
    const tomorrow = later("2026-12-21");
    expect(onlyLaterPostsLeft(tomorrow, now)).toBe(false);
    expect(liveMonthGeneration(tomorrow, now)).toMatchObject({
      stage: "media",
      title: "Making visuals and videos",
    });
    expect(onlyLaterPostsLeft(later(null), now)).toBe(false);
  });

  it("reports writing, visuals, and scheduling stages using Core's active production cohort", () => {
    const writing = cmoOverview({
      ...approved,
      production: {
        ...production,
        state: "running",
        total: 20,
        written: 8,
        pictured: 0,
        needPictures: 10,
        ready: 4,
      },
    });
    expect(liveMonthGeneration(writing)).toMatchObject({
      stage: "writing",
      title: "Writing your posts",
      countLabel: "4 of 20 ready",
      hasVisuals: true,
    });

    const visuals = cmoOverview({
      ...approved,
      production: {
        ...production,
        state: "running",
        total: 20,
        written: 20,
        pictured: 6,
        needPictures: 10,
        ready: 14,
      },
    });
    expect(liveMonthGeneration(visuals)).toMatchObject({
      stage: "media",
      title: "Making visuals and videos",
      countLabel: "14 of 20 ready",
      hasVisuals: true,
    });

    // Connected text post written and awaiting scheduling: never claims "1 of 1 ready" or "Making visuals".
    const awaitingSchedule = cmoOverview({
      ...approved,
      production: {
        ...production,
        state: "running",
        total: 1,
        written: 1,
        pictured: 0,
        needPictures: 0,
        ready: 0,
      },
    });
    expect(liveMonthGeneration(awaitingSchedule)).toMatchObject({
      stage: "scheduling",
      title: "Scheduling your posts",
      countLabel: "0 of 1 ready",
      percent: 50,
      hasVisuals: false,
    });

    // Mixed case: one X image post exhausted visual retries (withoutPicture) and one LinkedIn text
    // post awaits scheduling -> excludes terminal withoutPicture from visual stage and readyCount.
    const exhaustedImagePlusScheduling = cmoOverview({
      ...approved,
      production: {
        ...production,
        state: "running",
        total: 2,
        written: 2,
        pictured: 0,
        needPictures: 1,
        withoutPicture: ["x-image-1"],
        ready: 0,
      },
    });
    expect(liveMonthGeneration(exhaustedImagePlusScheduling)).toMatchObject({
      stage: "scheduling",
      title: "Scheduling your posts",
      detail:
        "0 of 2 ready · 1 without picture. Scheduling on your connected accounts, and we'll email you as soon as everything is ready.",
      countLabel: "0 of 2 ready",
      percent: 40,
      hasVisuals: false,
    });

    // One abandoned image plus one still-pending image stays in media stage with matching pill + detail totals.
    const oneAbandonedOnePendingImage = cmoOverview({
      ...approved,
      production: {
        ...production,
        state: "running",
        total: 3,
        written: 3,
        pictured: 0,
        needPictures: 2,
        withoutPicture: ["x-image-1"],
        ready: 0,
      },
    });
    expect(liveMonthGeneration(oneAbandonedOnePendingImage)).toMatchObject({
      stage: "media",
      title: "Making visuals and videos",
      detail:
        "Words 3 of 3 · Pictures 0 of 1 · 1 without picture. Posts appear on Calendar as each visual finishes, and we'll email you once the whole month is done.",
      countLabel: "0 of 3 ready",
      hasVisuals: true,
    });

    // Writing stage when only picture piece was already abandoned hides Visuals and omits raw Pictures count.
    const writingWithOnlyAbandonedImage = cmoOverview({
      ...approved,
      production: {
        ...production,
        state: "running",
        total: 2,
        written: 1,
        pictured: 0,
        needPictures: 1,
        withoutPicture: ["x-image-1"],
        ready: 0,
      },
    });
    expect(liveMonthGeneration(writingWithOnlyAbandonedImage)).toMatchObject({
      stage: "writing",
      title: "Writing your posts",
      detail:
        "Words 1 of 2 · 1 without picture. Posts appear on Calendar as they are ready, and we'll email you once the whole month is done.",
      countLabel: "0 of 2 ready",
      hasVisuals: false,
    });
  });

  it("returns null when ready, stuck, blocked, unapproved, paused, or out of credits", () => {
    expect(
      liveMonthGeneration(
        cmoOverview({
          ...approved,
          production: { ...production, state: "ready" },
        }),
      ),
    ).toBeNull();
    expect(
      liveMonthGeneration(
        cmoOverview({
          ...approved,
          production: { ...production, state: "stuck" },
        }),
      ),
    ).toBeNull();
    expect(
      liveMonthGeneration(
        cmoOverview({
          ...approved,
          subscriptionActive: false,
          production: { ...production, state: "running" },
        }),
      ),
    ).toBeNull();
    expect(
      liveMonthGeneration(
        cmoOverview({
          approvedStrategy: null,
          production: { ...production, state: "running" },
        }),
      ),
    ).toBeNull();
  });
});

describe("monthStatus", () => {
  const approved = cmoStrategyVersion(new Date("2026-11-01T09:00:00Z"));
  const made = { ...production, ready: 4, written: 10, pictured: 2 };
  const at = (patch: Partial<CmoOverview["production"]>) =>
    cmoOverview({
      ...approved,
      timeZone: "UTC",
      production: { ...made, ...patch },
    });
  const soon = new Date(Date.now() + 60_000).toISOString();

  it("is the live month while Core makes it", () => {
    expect(monthStatus(at({ state: "running" }))).toMatchObject({
      stage: "media",
      countLabel: "4 of 10 ready",
    });
  });

  it("keeps a month that stopped on our side on screen, with when it runs again", () => {
    expect(
      monthStatus(at({ state: "stuck", writerFailed: true, retryAt: soon })),
    ).toEqual({
      stage: "paused",
      title: "Month delayed",
      countLabel: expect.stringMatching(
        /^tries again (tomorrow )?at \d\d:\d\d$/,
      ),
      detail: expect.stringMatching(
        /^Something on our side stopped him\. We're fixing it, and he tries again (tomorrow )?at \d\d:\d\d\.$/,
      ),
      percent: productionShare(made),
    });
  });

  it("says when the month runs again against the caller's clock", () => {
    const retryAt = "2026-11-11T14:00:00Z";
    const stuck = at({ state: "stuck", writerFailed: true, retryAt });
    expect(monthStatus(stuck, new Date("2026-11-11T08:00:00Z"))).toMatchObject({
      countLabel: "tries again at 14:00",
      detail: expect.stringMatching(/tries again at 14:00\.$/),
    });
    expect(monthStatus(stuck, new Date("2026-11-10T20:00:00Z"))).toMatchObject({
      countLabel: "tries again tomorrow at 14:00",
      detail: expect.stringMatching(/tries again tomorrow at 14:00\.$/),
    });
  });

  it("says a run that made nothing new is tried again", () => {
    expect(monthStatus(at({ state: "stuck", retryAt: soon }))).toMatchObject({
      stage: "paused",
      detail: expect.stringMatching(
        /^His last try made nothing new, so he tries the rest again (tomorrow )?at \d\d:\d\d\.$/,
      ),
    });
  });

  it("says a month Core gave up on is with our team, never when it runs again", () => {
    expect(
      monthStatus(at({ state: "stuck", writerFailed: true, retryAt: null })),
    ).toMatchObject({
      stage: "paused",
      title: "Month stopped",
      countLabel: "our team has been told",
      detail:
        "He couldn't finish this month's posts. Our team has been told, and he won't try again on his own.",
    });
  });

  it("says a month that could not start keeps trying", () => {
    expect(
      monthStatus(at({ state: "blocked", ready: 0, written: 0 })),
    ).toMatchObject({
      stage: "paused",
      title: "Month not started yet",
      countLabel: "trying every ten minutes",
      detail:
        "He couldn't start your month yet. He keeps trying every ten minutes.",
    });
  });

  it("says a partially made blocked month is paused instead of not started yet", () => {
    expect(
      monthStatus(
        at({ state: "blocked", ready: 305, total: 329, written: 329 }),
      ),
    ).toMatchObject({
      stage: "paused",
      title: "Month paused",
      countLabel: "trying every ten minutes",
      detail:
        "He couldn't resume your month yet. He keeps trying every ten minutes.",
    });
  });

  it("says a month the owner paused waits for him, and never that it is being made", () => {
    const paused = at({ state: "paused", ready: 12, total: 40, written: 20 });
    expect(liveMonthGeneration(paused)).toBeNull();
    expect(monthStatus(paused)).toMatchObject({
      stage: "paused",
      title: "Month paused",
      countLabel: "until you say go on",
      detail:
        "You asked him to pause. He makes no new posts until you tell him to go on. Scheduled posts still go out.",
    });
  });

  it("is nothing once the month is made, or while Cuso is paused or out of credits", () => {
    expect(monthStatus(at({ state: "ready" }))).toBeNull();
    const stuck = at({ state: "stuck", retryAt: soon });
    expect(monthStatus({ ...stuck, subscriptionActive: false })).toBeNull();
    expect(
      monthStatus({
        ...stuck,
        billing: { ...stuck.billing, availableCredits: 0 },
      }),
    ).toBeNull();
  });
});
