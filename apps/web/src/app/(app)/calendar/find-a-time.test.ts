import { describe, expect, it } from "vitest";

import {
  leaveEntry as leave,
  meetingEntry as meeting,
} from "@/test/calendar-entries";
import {
  eventMinutes,
  findFreeSlots,
  freeRanges,
  unseenPeople,
} from "./find-a-time";

// 2026-12-07 is a Monday.
const base = {
  range: { fromDay: "2026-12-05", toDay: "2026-12-09" },
  today: "2026-12-01",
  nowHour: 0,
  minutes: 60,
  timeZone: "UTC",
};

describe("findFreeSlots", () => {
  it("starts at 08:00 on the first weekday when nobody is busy", () => {
    expect(
      findFreeSlots({ ...base, entries: [], personIds: ["me", "ana"] }),
    ).toEqual([
      { date: "2026-12-07", start: "08:00", end: "09:00" },
      { date: "2026-12-07", start: "08:30", end: "09:30" },
      { date: "2026-12-07", start: "09:00", end: "10:00" },
    ]);
  });

  it("skips anyone's meetings and ignores people not invited", () => {
    const entries = [
      meeting("me", "2026-12-07T08:00:00.000Z", "2026-12-07T09:00:00.000Z"),
      meeting("ana", "2026-12-07T09:30:00.000Z", "2026-12-07T11:00:00.000Z"),
      meeting("ben", "2026-12-07T11:00:00.000Z", "2026-12-07T18:00:00.000Z"),
    ];
    expect(
      findFreeSlots({ ...base, entries, personIds: ["me", "ana"] }),
    ).toEqual([
      { date: "2026-12-07", start: "11:00", end: "12:00" },
      { date: "2026-12-07", start: "11:30", end: "12:30" },
      { date: "2026-12-07", start: "12:00", end: "13:00" },
    ]);
  });

  it("skips a day someone is away", () => {
    expect(
      findFreeSlots({
        ...base,
        entries: [leave("ana", "2026-12-07")],
        personIds: ["me", "ana"],
        count: 1,
      }),
    ).toEqual([{ date: "2026-12-08", start: "08:00", end: "09:00" }]);
  });

  it("skips past days and the hours already gone today", () => {
    expect(
      findFreeSlots({
        ...base,
        entries: [],
        personIds: ["me"],
        today: "2026-12-08",
        nowHour: 16.2,
        count: 5,
      }),
    ).toEqual([
      { date: "2026-12-08", start: "16:30", end: "17:30" },
      { date: "2026-12-08", start: "17:00", end: "18:00" },
    ]);
  });

  it("reads a meeting that runs over midnight and the calendar's zone", () => {
    const entries = [
      // 23:00 Sunday to 10:00 Monday in Berlin.
      meeting("ana", "2026-12-06T22:00:00.000Z", "2026-12-07T09:00:00.000Z"),
    ];
    expect(
      findFreeSlots({
        ...base,
        entries,
        personIds: ["ana"],
        timeZone: "Europe/Berlin",
        count: 1,
      }),
    ).toEqual([{ date: "2026-12-07", start: "10:00", end: "11:00" }]);
  });

  it("does not count markers, out of office as a meeting, or all-day events", () => {
    const entries = [
      meeting("ana", "2026-12-07T08:00:00.000Z", "2026-12-07T18:00:00.000Z", {
        eventType: "workingLocation",
      }),
      meeting("ana", "2026-12-07T00:00:00.000Z", "2026-12-08T00:00:00.000Z", {
        allDay: true,
      }),
    ];
    expect(
      findFreeSlots({ ...base, entries, personIds: ["ana"], count: 1 }),
    ).toEqual([{ date: "2026-12-07", start: "08:00", end: "09:00" }]);
  });

  it("finds nothing for a meeting longer than the working day", () => {
    expect(
      findFreeSlots({ ...base, entries: [], personIds: [], minutes: 660 }),
    ).toEqual([]);
  });
});

describe("unseenPeople", () => {
  it("names the people with no meeting in what was read", () => {
    const entries = [
      meeting("ana", "2026-12-07T08:00:00.000Z", "2026-12-07T09:00:00.000Z"),
      leave("ben", "2026-12-07"),
    ];
    expect(unseenPeople(entries, ["ana", "ben"])).toEqual(["ben"]);
  });
});

describe("eventMinutes", () => {
  it("reads the form's times and counts a capped 23:59 end as a full hour", () => {
    expect(eventMinutes("10:00", "10:45")).toBe(45);
    expect(eventMinutes("23:00", "23:59")).toBe(60);
    expect(eventMinutes("12:00", "11:00")).toBe(60);
    expect(eventMinutes("22:00", "23:59", true)).toBe(119);
  });
});

describe("freeRanges", () => {
  it("joins the free slots of a day into whole working hours", () => {
    expect(freeRanges({ ...base, entries: [], personIds: ["me"] })).toEqual([
      { date: "2026-12-07", start: "08:00", end: "18:00" },
      { date: "2026-12-08", start: "08:00", end: "18:00" },
    ]);
  });

  it("splits around meetings and drops gaps shorter than the length", () => {
    const entries = [
      meeting("me", "2026-12-07T10:00:00.000Z", "2026-12-07T11:00:00.000Z"),
      meeting("me", "2026-12-07T13:00:00.000Z", "2026-12-07T17:30:00.000Z"),
      meeting("ana", "2026-12-07T08:00:00.000Z", "2026-12-07T18:00:00.000Z"),
    ];
    expect(freeRanges({ ...base, entries, personIds: ["me"] }, 1)).toEqual([
      { date: "2026-12-07", start: "08:00", end: "10:00" },
      { date: "2026-12-07", start: "11:00", end: "13:00" },
    ]);
  });

  it("keeps only the first days that have free time", () => {
    const entries = [
      meeting("me", "2026-12-07T08:00:00.000Z", "2026-12-07T18:00:00.000Z"),
    ];
    expect(freeRanges({ ...base, entries, personIds: ["me"] }, 1)).toEqual([
      { date: "2026-12-08", start: "08:00", end: "18:00" },
    ]);
  });
});
