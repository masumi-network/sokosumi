import type { WorkspaceCalendarEntry } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";

import {
  addDays,
  dayKeyOf,
  foldCounts,
  hourOf,
  isLoop,
  lanes,
  loopIds,
  personColor,
  runCount,
  stitchCollapsed,
  weekStartOf,
} from "./calendar-model";

describe("lanes", () => {
  it("puts overlapping entries side by side and leaves the rest alone", () => {
    const out = lanes([
      { id: "a", start: 0, end: 60 },
      { id: "b", start: 30, end: 90 },
      { id: "c", start: 100, end: 120 },
      { id: "d", start: 110, end: 130 },
      { id: "e", start: 125, end: 140 },
    ]);
    const byId = Object.fromEntries(
      out.map((item) => [item.id, [item.lane, item.lanes]]),
    );
    expect(byId).toEqual({
      a: [0, 2],
      b: [1, 2],
      c: [0, 2],
      d: [1, 2],
      e: [0, 2],
    });
  });

  it("gives a lone entry the whole column", () => {
    expect(lanes([{ start: 5, end: 10 }])).toEqual([
      { start: 5, end: 10, lane: 0, lanes: 1 },
    ]);
  });
});

describe("days", () => {
  it("names the day and hour in the calendar's zone", () => {
    const at = new Date("2026-12-01T23:30:00.000Z");
    expect(dayKeyOf(at, "UTC")).toBe("2026-12-01");
    expect(dayKeyOf(at, "Europe/Berlin")).toBe("2026-12-02");
    expect(hourOf(at, "Europe/Berlin")).toBe(0.5);
  });

  it("starts the week on Monday", () => {
    expect(weekStartOf("2026-12-06")).toBe("2026-11-30");
    expect(weekStartOf("2026-11-30")).toBe("2026-11-30");
    expect(addDays("2026-11-30", 13)).toBe("2026-12-13");
  });
});

function run(id: string, at: string, count?: number): WorkspaceCalendarEntry {
  return {
    id,
    kind: "RUN",
    scheduleId: "s",
    scheduleRevision: 1,
    canChangeRun: false,
    taskId: null,
    taskName: "Lab",
    taskStatus: null,
    taskAssigneeId: null,
    taskAssigneeUserId: null,
    taskOwnerId: null,
    scheduledAt: new Date(at),
    originalScheduledAt: null,
    state: "PLANNED",
    sourceId: "workspace:w",
    sourceWorkspaceId: "11111111-1111-7111-8111-111111111111",
    sourceType: "WORKSPACE",
    sourceProjectId: null,
    person: null,
    ...(count === undefined ? {} : { count }),
  };
}

describe("loopIds", () => {
  it("marks a schedule's day with more than one run, raw or folded", () => {
    const entries = [
      run("a", "2026-12-01T07:00:00.000Z"),
      run("b", "2026-12-01T12:00:00.000Z"),
      run("c", "2026-12-02T07:00:00.000Z"),
      run("d", "2026-12-03T07:00:00.000Z", 4),
    ];
    const loops = loopIds(entries, "UTC");
    expect([...loops].sort()).toEqual(["a", "b", "d"]);
    expect(foldCounts(entries, loops, ["tasks"], "2026-12-01", "UTC")).toEqual([
      { type: "tasks", count: 2 },
    ]);
    expect(foldCounts(entries, loops, ["tasks"], "2026-12-03", "UTC")).toEqual([
      { type: "tasks", count: 4 },
    ]);
    expect(foldCounts(entries, loops, [], "2026-12-01", "UTC")).toEqual([]);
  });

  it("gives a person the same hue every time", () => {
    expect(personColor("user-1")).toBe(personColor("user-1"));
    expect(personColor("user-1")).toMatch(/^var\(--calendar-person-[0-5]\)$/);
  });
});

describe("stitchCollapsed", () => {
  it("sums a schedule's day that Core split across two pages", () => {
    const out = stitchCollapsed(
      [
        run("a", "2026-12-01T01:00:00.000Z", 3),
        run("b", "2026-12-01T22:00:00.000Z", 1),
        run("c", "2026-12-02T01:00:00.000Z", 2),
      ],
      "UTC",
    );
    expect(out.map((entry) => [entry.id, runCount(entry)])).toEqual([
      ["a", 4],
      ["c", 2],
    ]);
    expect(isLoop(out[0]!)).toBe(true);
    expect(isLoop(run("x", "2026-12-01T01:00:00.000Z"))).toBe(false);
  });
});
