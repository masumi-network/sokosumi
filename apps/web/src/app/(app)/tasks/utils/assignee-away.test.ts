import type { CompanyLeaveCalendarItem } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";

import { awayByUser, withAway } from "./assignee-away";

const leave = (
  userId: string | null,
  from: string,
  to: string,
): CompanyLeaveCalendarItem => ({
  kind: "companyLeave",
  person: null,
  id: `leave:${from}`,
  scheduledAt: new Date(`${from}T00:00:00.000Z`),
  leaveId: "22222222-2222-7222-8222-222222222222",
  personId: "33333333-3333-7333-8333-333333333333",
  personName: "Anna",
  userId,
  leaveKind: "HOLIDAY",
  date: from,
  from,
  to,
  allDay: true,
  sourceId: "workspace",
  sourceProjectId: null,
  sourceWorkspaceId: "11111111-1111-7111-8111-111111111111",
  sourceType: "WORKSPACE",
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

  it("skips people without an account", () => {
    const away = awayByUser([leave(null, "2026-12-08", "2026-12-12")]);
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
