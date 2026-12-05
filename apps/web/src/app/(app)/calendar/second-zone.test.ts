import { describe, expect, it } from "vitest";
import { instantAt, referenceDay, shiftLabel, zoneShift } from "./second-zone";

const ZURICH = "Europe/Zurich";
const NEW_YORK = "America/New_York";

describe("zoneShift", () => {
  it("is six hours behind Zurich in winter", () => {
    expect(zoneShift("2027-03-01", ZURICH, NEW_YORK)).toBe(-360);
  });

  it("follows each zone's own clock change, not one offset for the week", () => {
    // The US moves on 14 March 2027, Europe on 28 March.
    expect(zoneShift("2027-03-13", ZURICH, NEW_YORK)).toBe(-360);
    expect(zoneShift("2027-03-14", ZURICH, NEW_YORK)).toBe(-300);
    expect(zoneShift("2027-03-27", ZURICH, NEW_YORK)).toBe(-300);
    expect(zoneShift("2027-03-28", ZURICH, NEW_YORK)).toBe(-360);
  });

  it("keeps half-hour zones", () => {
    expect(zoneShift("2027-01-10", "UTC", "Asia/Kolkata")).toBe(330);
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
  it("uses today when shown, else the first day", () => {
    expect(referenceDay(["2027-03-08", "2027-03-09"], "2027-03-09")).toBe(
      "2027-03-09",
    );
    expect(referenceDay(["2027-03-15", "2027-03-16"], "2027-03-09")).toBe(
      "2027-03-15",
    );
  });
});
