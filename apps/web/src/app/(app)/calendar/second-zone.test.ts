import { describe, expect, it } from "vitest";
import {
  dayShifts,
  instantAt,
  referenceDay,
  shiftAt,
  shiftLabel,
  shiftNote,
} from "./second-zone";

const ZURICH = "Europe/Zurich";
const NEW_YORK = "America/New_York";

describe("shiftAt", () => {
  it("compares both zones at the same instant, across the date line", () => {
    // Noon in Phoenix on 25 Sep 2027 is 08:00 on the 26th in Auckland,
    // after Auckland's clocks went forward: +20h, not noon-vs-noon +19h.
    expect(
      shiftAt(
        instantAt("2027-09-25", 12, "America/Phoenix"),
        "America/Phoenix",
        "Pacific/Auckland",
      ),
    ).toBe(20 * 60);
  });

  it("keeps half-hour zones", () => {
    expect(
      shiftAt(new Date("2027-01-10T12:00:00Z"), "UTC", "Asia/Kolkata"),
    ).toBe(330);
  });
});

describe("dayShifts", () => {
  it("is one shift all day in a quiet week", () => {
    expect(new Set(dayShifts("2027-03-01", ZURICH, NEW_YORK))).toEqual(
      new Set([-360]),
    );
  });

  it("follows the clock change inside the day and leaves the skipped hour empty", () => {
    // Zurich jumps from 02:00 to 03:00 on 28 Mar 2027; New York moved on the 14th.
    const shifts = dayShifts("2027-03-28", ZURICH, NEW_YORK);
    expect(shifts.slice(0, 4)).toEqual([-300, -300, null, -360]);
    expect(shifts[23]).toBe(-360);
  });
});

describe("shiftNote", () => {
  const week = dayShifts("2027-03-22", ZURICH, NEW_YORK);

  it("says nothing when a day matches the reference hour by hour", () => {
    expect(
      shiftNote(dayShifts("2027-03-23", ZURICH, NEW_YORK), week),
    ).toBeNull();
  });

  it("gives the hour the shift changes on a clock-change day", () => {
    expect(shiftNote(dayShifts("2027-03-28", ZURICH, NEW_YORK), week)).toEqual({
      from: 3,
      shift: -360,
    });
  });

  it("gives the whole day's shift when it differs all day", () => {
    expect(shiftNote(dayShifts("2027-03-29", ZURICH, NEW_YORK), week)).toEqual({
      from: null,
      shift: -360,
    });
  });
});

describe("instantAt", () => {
  it("reads a wall-clock hour in the zone", () => {
    expect(instantAt("2027-03-15", 9, ZURICH).toISOString()).toBe(
      "2027-03-15T08:00:00.000Z",
    );
    expect(instantAt("2027-07-15", 9.5, NEW_YORK).toISOString()).toBe(
      "2027-07-15T13:30:00.000Z",
    );
  });
});

describe("shiftLabel", () => {
  it("signs whole and half hours", () => {
    expect(shiftLabel(-360)).toBe("−6h");
    expect(shiftLabel(330)).toBe("+5:30h");
    expect(shiftLabel(0)).toBe("±0h");
  });
});

describe("referenceDay", () => {
  const quiet = () => [-360];

  it("uses today when shown, else the first day", () => {
    expect(
      referenceDay(["2027-03-08", "2027-03-09"], "2027-03-09", quiet),
    ).toBe("2027-03-09");
    expect(
      referenceDay(["2027-03-15", "2027-03-16"], "2027-03-09", quiet),
    ).toBe("2027-03-15");
  });

  it("passes over a day with a skipped hour, so the other days keep every row", () => {
    const shifts = (day: string) => dayShifts(day, ZURICH, NEW_YORK);
    const week = ["2027-03-22", "2027-03-23", "2027-03-28"];
    expect(referenceDay(week, "2027-03-28", shifts)).toBe("2027-03-22");
  });

  it("keeps a lone clock-change day, where the skipped hour really is missing", () => {
    const shifts = (day: string) => dayShifts(day, ZURICH, NEW_YORK);
    expect(referenceDay(["2027-03-28"], "2027-03-28", shifts)).toBe(
      "2027-03-28",
    );
  });
});
