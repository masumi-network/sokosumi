import { describe, expect, it } from "vitest";

import {
  type CalendarEntry,
  calendarPerson,
  collapseRunsByDay,
} from "./read-shared";

const SOURCE = {
  sourceId: "workspace:11111111-1111-7111-8111-111111111111",
  sourceWorkspaceId: "11111111-1111-7111-8111-111111111111",
  sourceType: "WORKSPACE" as const,
  sourceProjectId: null,
};

/** `count` sits on runs only; the union needs the check. */
function countOf(entry: CalendarEntry): number | undefined {
  return "count" in entry ? entry.count : undefined;
}

function run(id: string, scheduleId: string, at: string): CalendarEntry {
  return {
    id,
    kind: "RUN",
    scheduleId,
    scheduleRevision: 1,
    canChangeRun: true,
    taskId: null,
    taskName: "Feature lab",
    taskStatus: null,
    taskAssigneeId: null,
    taskAssigneeUserId: null,
    taskOwnerId: "user-1",
    scheduledAt: at,
    originalScheduledAt: at,
    state: "PLANNED",
    person: null,
    ...SOURCE,
  };
}

function botRun(
  scheduleId: string,
  at: string,
): Extract<CalendarEntry, { kind: "sokoBotRun" }> {
  return {
    id: `sokobot:${scheduleId}:${at}`,
    kind: "sokoBotRun",
    scheduledAt: at,
    scheduleId,
    name: "Morning brief",
    sokoBotId: "22222222-2222-7222-8222-222222222222",
    botName: "Cuso",
    shared: true,
    projectName: null,
    runState: "upcoming",
    originalAt: at,
    canChange: true,
    person: null,
    ...SOURCE,
  };
}

describe("collapseRunsByDay", () => {
  it("folds a schedule's runs on one day into its first run with a count", () => {
    const schedule = "33333333-3333-7333-8333-333333333333";
    const out = collapseRunsByDay(
      [
        run("a", schedule, "2026-12-01T01:00:00.000Z"),
        run("b", schedule, "2026-12-01T04:00:00.000Z"),
        run("c", schedule, "2026-12-01T22:00:00.000Z"),
        run("d", schedule, "2026-12-02T01:00:00.000Z"),
      ],
      "UTC",
    );
    expect(out.map((entry) => [entry.id, countOf(entry)])).toEqual([
      ["a", 3],
      ["d", 1],
    ]);
  });

  it("counts the day in the caller's zone", () => {
    const schedule = "33333333-3333-7333-8333-333333333333";
    // 23:30 UTC on Dec 1 is already Dec 2 in Berlin.
    const out = collapseRunsByDay(
      [
        run("a", schedule, "2026-12-01T23:30:00.000Z"),
        run("b", schedule, "2026-12-02T01:00:00.000Z"),
      ],
      "Europe/Berlin",
    );
    expect(out.map((entry) => [entry.id, countOf(entry)])).toEqual([["a", 2]]);
    expect(
      collapseRunsByDay(
        [
          run("a", schedule, "2026-12-01T23:30:00.000Z"),
          run("b", schedule, "2026-12-02T01:00:00.000Z"),
        ],
        "UTC",
      ),
    ).toHaveLength(2);
  });

  it("sums history and upcoming counts on a daylight-saving day", () => {
    const schedule = "44444444-4444-7444-8444-444444444444";
    const first = botRun(schedule, "2026-03-28T23:00:00.000Z");
    const next = botRun(schedule, "2026-03-29T08:00:00.000Z");
    expect(
      collapseRunsByDay(
        [
          { ...first, count: 540 },
          { ...next, count: 840 },
        ],
        "Europe/Berlin",
      ),
    ).toEqual([{ ...first, count: 1_380 }]);
  });

  it("keeps schedules apart and leaves plans alone", () => {
    const out = collapseRunsByDay(
      [
        botRun(
          "44444444-4444-7444-8444-444444444444",
          "2026-12-01T08:00:00.000Z",
        ),
        botRun(
          "44444444-4444-7444-8444-444444444444",
          "2026-12-01T12:00:00.000Z",
        ),
        botRun(
          "55555555-5555-7555-8555-555555555555",
          "2026-12-01T08:00:00.000Z",
        ),
        {
          kind: "companyLeave",
          id: "leave:1:2026-12-01",
          scheduledAt: "2026-12-01T00:00:00.000Z",
          leaveId: "66666666-6666-7666-8666-666666666666",
          personId: "77777777-7777-7777-8777-777777777777",
          personName: "Albina",
          userId: null,
          leaveKind: "HOLIDAY",
          date: "2026-12-01",
          from: "2026-12-01",
          to: "2026-12-03",
          allDay: true,
          person: null,
          ...SOURCE,
        },
      ],
      "UTC",
    );
    expect(out).toHaveLength(3);
    expect(countOf(out[0]!)).toBe(2);
    expect(countOf(out[1]!)).toBe(1);
    expect("count" in (out[2] ?? {})).toBe(false);
  });
});

describe("calendarPerson", () => {
  it("is null for nobody and drops a missing image to null", () => {
    expect(calendarPerson(null)).toBeNull();
    expect(calendarPerson({ id: "u", name: "Pat" })).toEqual({
      id: "u",
      name: "Pat",
      image: null,
    });
  });
});
