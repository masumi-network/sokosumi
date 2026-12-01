import { describe, expect, it } from "vitest";

import { awayByUser, withAway } from "./assignee-away";

const leave = (userId: string | null, from: string, to: string) => ({
  kind: "companyLeave" as const,
  userId,
  from,
  to,
});

describe("awayByUser", () => {
  it("keys each member's leave by account", () => {
    const away = awayByUser([
      leave("anna", "2026-12-08", "2026-12-12"),
      leave("ben", "2026-12-10", "2026-12-10"),
    ]);
    expect(away.get("anna")).toEqual({ from: "2026-12-08", to: "2026-12-12" });
    expect(away.get("ben")).toEqual({ from: "2026-12-10", to: "2026-12-10" });
  });

  it("joins overlapping leave into the widest stretch", () => {
    const away = awayByUser([
      leave("anna", "2026-12-08", "2026-12-10"),
      leave("anna", "2026-12-09", "2026-12-15"),
    ]);
    expect(away.get("anna")).toEqual({ from: "2026-12-08", to: "2026-12-15" });
  });

  it("skips people without an account and other Calendar entries", () => {
    const away = awayByUser([
      leave(null, "2026-12-08", "2026-12-12"),
      { kind: "task" },
    ]);
    expect(away.size).toBe(0);
  });
});

describe("withAway", () => {
  it("marks members who are away and leaves the rest alone", () => {
    const options = [
      { id: "anna", kind: "user" as const },
      { id: "ben", kind: "user" as const },
      { id: "anna-bot", kind: "sokoBot" as const },
    ];
    const away = new Map([["anna", { from: "2026-12-08", to: "2026-12-12" }]]);
    expect(withAway(options, away)).toEqual([
      {
        id: "anna",
        kind: "user",
        away: { from: "2026-12-08", to: "2026-12-12" },
      },
      { id: "ben", kind: "user" },
      { id: "anna-bot", kind: "sokoBot" },
    ]);
  });
});
