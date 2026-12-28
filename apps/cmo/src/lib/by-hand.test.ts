import { expect, it } from "vitest";
import { cusoMood } from "../components/app/cuso-status";
import {
  cmoOverview,
  cmoStrategy,
  cmoStrategyVersion,
} from "../test-fixtures/cmo";
import {
  bestTime,
  composeUrl,
  firstWeekPosts,
  linkOnNetwork,
  postsToShareToday,
} from "./by-hand";
import { monthEntries, todayAttention, todayLine } from "./today";

const NOW = new Date("2026-11-05T12:00:00Z");

function byHand(patch: Parameters<typeof cmoOverview>[0] = {}) {
  const strategy = {
    ...cmoStrategy,
    month: "2026-11",
    channels: [
      { channel: "x", cadence: "daily" },
      { channel: "instagram", cadence: "daily" },
    ],
    calendar: [
      {
        id: "x1",
        date: "2026-11-05",
        time: "12:20",
        channel: "x",
        title: "Launch day",
        format: "post",
        status: "draft" as const,
        draft: "We launched.",
        socialPostId: "p-x1",
      },
      {
        id: "ig1",
        date: "2026-11-05",
        time: "18:00",
        channel: "instagram",
        title: "Behind the scenes",
        format: "post",
        status: "draft" as const,
        draft: "A look inside.",
        socialPostId: "p-ig1",
      },
      {
        id: "x0",
        date: "2026-11-05",
        time: "08:00",
        channel: "x",
        title: "Morning note",
        format: "post",
        status: "published" as const,
        draft: "Good morning.",
        socialPostId: "p-x0",
        postedBy: "owner" as const,
      },
      {
        id: "x2",
        date: "2026-11-06",
        channel: "x",
        title: "Tomorrow",
        format: "post",
        status: "draft" as const,
        draft: "Tomorrow's words.",
        socialPostId: "p-x2",
      },
    ],
  };
  return cmoOverview({
    ...cmoStrategyVersion(new Date("2026-11-01T09:00:00Z")),
    strategy,
    approvedStrategy: strategy,
    timeZone: "UTC",
    postingMode: "self",
    media: [
      {
        entryId: "ig1",
        kind: "image",
        url: "https://blob.example/ig1.png",
      } as ReturnType<typeof cmoOverview>["media"][number],
    ],
    ...patch,
  });
}

it("lists today's made posts to share and the ones the owner posted", () => {
  const overview = byHand();
  const { left, posted } = postsToShareToday(
    overview,
    monthEntries(overview, NOW),
    "2026-11-05",
  );
  expect(left.map((entry) => entry.id)).toEqual(["x1", "ig1"]);
  expect(posted.map((entry) => entry.id)).toEqual(["x0"]);
  expect(
    postsToShareToday(
      byHand({ postingMode: "cuso" }),
      monthEntries(overview, NOW),
      "2026-11-05",
    ).left,
  ).toEqual([]);
});

it("counts today's posts as the one number Today, the badge and Cuso's pill say", () => {
  const overview = byHand();
  const attention = todayAttention(overview, NOW);
  expect(attention.share).toBe(2);
  expect(attention.needs.some((item) => item.id === "connect")).toBe(false);
  expect(todayLine(overview, attention.count, NOW)).toMatch(
    /^2 posts left for today/,
  );
  const mood = cusoMood(overview, NOW);
  expect(mood.line).toBe("2 posts to share today");
  expect(mood.pose).toBe("reporting");
});

it("opens each network's own compose page with the words", () => {
  expect(composeUrl("x", "Hi & bye")).toBe(
    "https://x.com/intent/post?text=Hi%20%26%20bye",
  );
  expect(composeUrl("LinkedIn", "Hi")).toBe(
    "https://www.linkedin.com/feed/?shareActive=true&text=Hi",
  );
  expect(composeUrl("instagram", "Hi")).toBeNull();
});

it("takes a post link only from the post's own network", () => {
  expect(linkOnNetwork("x", "https://twitter.com/acme/status/1")).toBe(true);
  expect(linkOnNetwork("instagram", "https://www.instagram.com/p/abc")).toBe(
    true,
  );
  expect(linkOnNetwork("x", "https://evil.com/x.com")).toBe(false);
  expect(linkOnNetwork("x", "javascript:alert(1)")).toBe(false);
});

it("says a missed time is still fine today", () => {
  expect(bestTime({ time: "12:20" }, "09:00")).toBe("best at 12:20");
  expect(bestTime({ time: "12:20" }, "13:00")).toBe("still fine today");
});

it("counts the first week per network from today", () => {
  const counts = firstWeekPosts(
    [
      { channel: "x", date: "2026-11-05" },
      { channel: "x", date: "2026-11-11" },
      { channel: "x", date: "2026-11-12" },
      { channel: "instagram", date: "2026-11-04" },
      { channel: "blog", date: "2026-11-06" },
    ],
    ["x", "instagram"],
    "2026-11-05",
  );
  expect([...counts]).toEqual([["x", 2]]);
});
