import { expect, it } from "vitest";

import { cmoOverview, cmoStrategyVersion } from "../test-fixtures/cmo";
import { buildThread, cusoPose, cusoStatus } from "./thread";

const NOW = new Date("2026-11-05T12:00:00Z");
const approved = cmoStrategyVersion(new Date("2026-11-01T09:00:00Z"));
const channel = {
  id: "c1",
  provider: "linkedin" as const,
  handle: "acme",
  displayName: "Acme",
  status: "ACTIVE" as const,
  personalProfile: false,
};

it("maps waiting states to needs-you and research to reading", () => {
  expect(cusoPose(cmoOverview(), NOW)).toBe("needs-you");
  expect(cusoPose(cmoOverview({ learning: "running" }), NOW)).toBe("reading");
});

it("reports for a day after a filed update once hired and running", () => {
  expect(
    cusoPose(
      cmoOverview({
        ...approved,
        channels: [channel],
        updates: [
          {
            id: "u1",
            kind: "daily",
            headline: "Scheduled two posts",
            at: new Date("2026-11-05T09:00:00Z"),
            revertible: false,
            revertedAt: null,
            posts: [],
            media: [],
          },
        ],
      }),
      NOW,
    ),
  ).toBe("reporting");
});

it("says it couldn't start when the month is blocked, not on schedule", () => {
  const hired = cmoOverview({ ...approved, channels: [channel] });
  expect(cusoStatus(hired)).toBe("On schedule");
  expect(
    cusoStatus({
      ...hired,
      production: { ...hired.production, state: "blocked" },
    }),
  ).toBe("Couldn't start");
});

it("says paused when the owner paused the month, not on schedule", () => {
  const hired = cmoOverview({ ...approved, channels: [channel] });
  expect(
    cusoStatus({
      ...hired,
      production: { ...hired.production, state: "paused" },
    }),
  ).toBe("Paused");
});

it("says the month stopped when it stopped half made, not on schedule", () => {
  const hired = cmoOverview({ ...approved, channels: [channel] });
  expect(
    cusoStatus({
      ...hired,
      production: { ...hired.production, state: "stuck" },
    }),
  ).toBe("Month stopped");
});

it("deduplicates same-turn Cuso replies against request cards, orders underway above work, and supersedes finished underway checklists", () => {
  const overview = cmoOverview({
    ...approved,
    hiredAt: new Date("2026-12-17T09:00:00Z"),
    updates: [
      {
        id: "rep-1",
        kind: "request",
        headline: "The image for your December 19 X post is underway",
        done: ["Started a survey graphic."],
        upNext: ["Attach the graphic when it's ready."],
        at: new Date("2026-12-17T10:41:02Z"),
        revertible: false,
        revertedAt: null,
        posts: [],
        media: [],
      },
      {
        id: "rep-2",
        kind: "request",
        headline: "Your December 19 X post now has its image",
        done: ["Added the survey graphic."],
        at: new Date("2026-12-17T10:42:05Z"),
        revertible: false,
        revertedAt: null,
        posts: [],
        media: [],
      },
    ],
  });

  const items = buildThread(
    overview,
    [
      {
        id: "user-1",
        fromCuso: false,
        author: "Patrick",
        content: "add an image",
        createdAt: "2026-12-17T10:40:00.000Z",
      },
      {
        id: "msg-t1-echo",
        fromCuso: true,
        author: "Cuso",
        content: "I started a survey graphic.",
        createdAt: "2026-12-17T10:40:59.000Z",
        turnId: "turn-1",
        trace: { steps: ["Started graphic"], thoughts: [] },
      },
      {
        id: "rep-1",
        fromCuso: true,
        author: "Cuso",
        content: "The image for your December 19 X post is underway",
        createdAt: "2026-12-17T10:41:02.000Z",
        turnId: "turn-1",
      },
      {
        id: "rep-2",
        fromCuso: true,
        author: "Cuso",
        content: "Your December 19 X post now has its image",
        createdAt: "2026-12-17T10:42:05.000Z",
        turnId: "turn-2",
      },
      {
        id: "msg-t2-echo",
        fromCuso: true,
        author: "Cuso",
        content: "I added the survey graphic.",
        createdAt: "2026-12-17T10:42:07.000Z",
        turnId: "turn-2",
      },
    ],
    [
      {
        id: "img-1",
        kind: "image",
        state: "ready",
        at: new Date("2026-12-17T10:40:55Z"),
        title: "Survey graphic",
        url: "https://example.com/survey.png",
        by: null,
        text: null,
        readable: false,
        files: [],
        table: null,
        people: [],
        total: null,
        steps: [],
        turnId: null,
        sourceTurnId: "turn-1",
      },
    ],
  );

  const visible = items
    .filter((item) => item.kind !== "welcome" && item.kind !== "connect")
    .map((item) =>
      item.kind === "message"
        ? `msg:${item.message.id}`
        : item.kind === "update"
          ? `upd:${item.update.id}:${item.superseded ? "superseded" : "live"}${item.trace ? ":trace" : ""}`
          : item.kind === "work"
            ? `work:${item.work.id}`
            : item.kind,
    );

  expect(visible).toEqual([
    "msg:user-1",
    "upd:rep-1:superseded:trace",
    "work:img-1",
    "upd:rep-2:live",
  ]);
});
