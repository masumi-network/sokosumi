import { describe, expect, it } from "vitest";
import { parseCalendarPrefs } from "./calendar-prefs";

const cookie = (value: object) => encodeURIComponent(JSON.stringify(value));

describe("parseCalendarPrefs secondZone", () => {
  it("keeps a real zone", () => {
    expect(
      parseCalendarPrefs(cookie({ secondZone: "America/New_York" })).secondZone,
    ).toBe("America/New_York");
  });

  it("drops an unknown zone and a missing one", () => {
    expect(
      parseCalendarPrefs(cookie({ secondZone: "Mars/Olympus" })).secondZone,
    ).toBeNull();
    expect(parseCalendarPrefs(cookie({})).secondZone).toBeNull();
  });
});
