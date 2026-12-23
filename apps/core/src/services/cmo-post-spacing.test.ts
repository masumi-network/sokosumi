import { describe, expect, it } from "vitest";

import {
  type CmoRespacePost,
  cmoPieceKey,
  cmoRespacePlan,
  cmoSpacedPick,
  cmoSpacingFits,
} from "./cmo-post-spacing";

const at = (hhmm: string) =>
  Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

describe("cmoSpacingFits", () => {
  const taken = [
    { networks: ["x"], at: at("09:00") },
    { networks: ["instagram", "tiktok"], at: at("13:00") },
  ];

  it("keeps two posts on one network 3 hours apart", () => {
    expect(cmoSpacingFits(["x"], at("11:59"), taken)).toBe(false);
    expect(cmoSpacingFits(["x"], at("12:00"), taken)).toBe(true);
    expect(cmoSpacingFits(["tiktok"], at("15:30"), taken)).toBe(false);
  });

  it("keeps different pieces on other networks an hour apart", () => {
    expect(cmoSpacingFits(["linkedin"], at("09:45"), taken)).toBe(false);
    expect(cmoSpacingFits(["linkedin"], at("10:00"), taken)).toBe(true);
  });
});

describe("cmoSpacedPick", () => {
  it("takes the first candidate that fits", () => {
    const taken = [{ networks: ["x"], at: at("08:30") }];
    expect(
      cmoSpacedPick(["x"], [at("10:30"), at("12:30"), at("15:00")], taken),
    ).toEqual({ at: at("12:30"), fits: true });
  });

  it("comes closest when nothing fits", () => {
    const taken = [
      { networks: ["x"], at: at("09:00") },
      { networks: ["x"], at: at("12:00") },
    ];
    expect(cmoSpacedPick(["x"], [at("10:00"), at("10:30")], taken)).toEqual({
      at: at("10:30"),
      fits: false,
    });
  });
});

describe("cmoPieceKey", () => {
  it("is shared by a video's copies, a commercial's posts and an entry's linked copies", () => {
    expect(
      cmoPieceKey({
        id: "p1",
        planning: { id: "m-1@instagram", videoOf: "m-1" },
      }),
    ).toBe("m-1");
    expect(cmoPieceKey({ id: "p2", planning: { id: "m-1@youtube" } })).toBe(
      "m-1",
    );
    expect(
      cmoPieceKey({ id: "p3", planning: { commercialJobId: "job-1" } }),
    ).toBe("job-1");
    expect(cmoPieceKey({ id: "p4", planning: null })).toBe("p4");
  });
});

describe("cmoRespacePlan", () => {
  const now = new Date("2026-12-22T06:00:00.000Z");
  const post = (
    id: string,
    provider: string,
    time: string,
    overrides: Partial<CmoRespacePost> = {},
  ): CmoRespacePost => ({
    id,
    provider,
    piece: id,
    scheduledAt: new Date(`2026-12-23T${time}:00.000Z`),
    movable: true,
    ...overrides,
  });

  it("moves a crowded post to the nearest time on its day that fits, keeping its minute", () => {
    const moves = cmoRespacePlan({
      timeZone: "UTC",
      now,
      posts: [
        post("a", "x", "08:41"),
        post("b", "x", "10:33"),
        post("c", "instagram", "10:40"),
      ],
    });
    expect(moves).toEqual([
      expect.objectContaining({
        id: "b",
        to: new Date("2026-12-23T11:48:00.000Z"),
        reason: "1h 52m from another post on x (rule: 3h)",
      }),
    ]);
  });

  it("moves cross-posted copies together and never moves what is pinned", () => {
    const moves = cmoRespacePlan({
      timeZone: "UTC",
      now,
      posts: [
        post("owner", "linkedin", "12:00", { movable: false }),
        post("short-tt", "tiktok", "12:20", { piece: "short" }),
        post("short-ig", "instagram", "12:20", { piece: "short" }),
      ],
    });
    expect(moves.map((move) => move.id)).toEqual(["short-tt", "short-ig"]);
    expect(new Set(moves.map((move) => move.to.toISOString()))).toEqual(
      new Set(["2026-12-23T13:05:00.000Z"]),
    );
  });

  it("moves a post to the next day when its own day is full, never into the past", () => {
    const full = Array.from({ length: 16 }, (_, hour) =>
      post(`x${hour}`, "x", `${String(6 + hour).padStart(2, "0")}:10`, {
        movable: false,
      }),
    );
    const moves = cmoRespacePlan({
      timeZone: "UTC",
      now: new Date("2026-12-23T20:00:00.000Z"),
      posts: [...full, post("late", "x", "21:40")],
    });
    expect(moves).toEqual([
      expect.objectContaining({
        id: "late",
        to: new Date("2026-12-24T21:40:00.000Z"),
      }),
    ]);
  });
});
