import type { WorkspaceCalendarEntry } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";

import {
  addDays,
  dayKeyOf,
  defaultCalendar,
  foldCounts,
  hourOf,
  isLoop,
  lanes,
  loopIds,
  majorityMonth,
  recurringMeetingIds,
  runCount,
  stitchCollapsed,
  taskLinkIn,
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

function run(
  id: string,
  at: string,
  count?: number,
  automation = true,
): WorkspaceCalendarEntry {
  return {
    id,
    kind: "RUN",
    automation,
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
  it("is what Core flags as automation, however often it fires", () => {
    const entries = [
      run("a", "2026-12-01T07:00:00.000Z"),
      run("b", "2026-12-01T12:00:00.000Z", undefined, false),
      run("d", "2026-12-03T07:00:00.000Z", 4),
    ];
    const loops = loopIds(entries);
    expect([...loops].sort()).toEqual(["a", "d"]);
    expect(foldCounts(entries, loops, ["tasks"], "2026-12-01", "UTC")).toEqual([
      { type: "tasks", count: 1 },
    ]);
    expect(foldCounts(entries, loops, ["tasks"], "2026-12-03", "UTC")).toEqual([
      { type: "tasks", count: 4 },
    ]);
    expect(foldCounts(entries, loops, [], "2026-12-01", "UTC")).toEqual([]);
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

describe("majorityMonth", () => {
  it("is the month most of the days fall in, the later on a tie", () => {
    expect(majorityMonth(["2026-11-30", "2026-12-01", "2026-12-02"])).toBe(
      "2026-12",
    );
    expect(majorityMonth(["2026-11-30", "2026-12-01"])).toBe("2026-12");
  });
});

describe("recurringMeetingIds", () => {
  const meeting = (id: string, at: string, title: string) =>
    ({
      id,
      kind: "meeting",
      title,
      allDay: false,
      scheduledAt: new Date(at),
    }) as unknown as WorkspaceCalendarEntry;

  it("finds a title that repeats at one time of day four times or more", () => {
    const daily = ["01", "02", "03", "04"].map((day) =>
      meeting(`d${day}`, `2026-12-${day}T09:00:00.000Z`, "Daily"),
    );
    const other = [
      meeting("a", "2026-12-01T09:00:00.000Z", "Board"),
      meeting("b", "2026-12-02T11:00:00.000Z", "Daily"),
    ];
    expect(
      [...recurringMeetingIds([...daily, ...other], "UTC")].sort(),
    ).toEqual(["d01", "d02", "d03", "d04"]);
  });
});

describe("defaultCalendar", () => {
  const own = { id: "own", provider: "sokosumi" };
  const google = { id: "g", provider: "googlecalendar" };
  const outlook = { id: "o", provider: "outlook" };

  it("is Sokosumi's own when nothing is connected", () => {
    expect(defaultCalendar([own], null)).toBe(own);
  });

  it("is the last one used when it still exists", () => {
    expect(defaultCalendar([own, google, outlook], "o")).toBe(outlook);
    expect(defaultCalendar([own], "gone")).toBe(own);
  });

  it("is a connected calendar before Sokosumi's own when none was used", () => {
    expect(defaultCalendar([own, google], null)).toBe(google);
  });
});

describe("taskLinkIn", () => {
  it("finds the Task link a blocked time keeps in its notes", () => {
    expect(
      taskLinkIn(
        "Agenda first\nhttps://app.sokosumi.com/tasks/SOK-12-plan later",
      ),
    ).toEqual({
      path: "/tasks/SOK-12-plan",
      notes: "Agenda first\nlater",
    });
    expect(
      taskLinkIn(
        "https://sokosumi-app-mainnet-git-x.preview.sokosumi.com/tasks/0193-ab",
      ),
    ).toEqual({ path: "/tasks/0193-ab", notes: "" });
  });

  it("offers no Task for a link elsewhere or to another Sokosumi page", () => {
    expect(taskLinkIn(null)).toBeNull();
    expect(taskLinkIn("https://example.com/tasks/123")).toBeNull();
    expect(taskLinkIn("https://sokosumi.com.evil.io/tasks/1")).toBeNull();
    expect(taskLinkIn("https://app.sokosumi.com/tasks/1/edit")).toBeNull();
    expect(taskLinkIn("https://app.sokosumi.com/tasks/archived")).toBeNull();
    expect(taskLinkIn("/tasks/1 without a host")).toBeNull();
  });
});
