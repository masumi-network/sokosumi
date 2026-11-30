import { describe, expect, it } from "vitest";
import { parseWholeNumber, personNameOf, tabsFor } from "./company-view";

describe("tabsFor", () => {
  it("gives a member only their own two tabs", () => {
    expect(
      tabsFor({ role: "member", manage: false, compensation: false }),
    ).toEqual(["team", "holidays"]);
    expect(
      tabsFor({ role: "admin", manage: true, compensation: false }),
    ).toEqual(["profile", "team", "holidays", "fundraising"]);
  });
});

describe("parseWholeNumber", () => {
  it("reads money as typed", () => {
    expect(parseWholeNumber("$2,000,000")).toBe(2_000_000);
    expect(parseWholeNumber("")).toBeNull();
    expect(parseWholeNumber("2.5m")).toBeUndefined();
  });
});

describe("personNameOf", () => {
  it("names a known id and nobody otherwise", () => {
    const people = [{ id: "a", name: "Ada" }];
    expect(personNameOf(people, "a")).toBe("Ada");
    expect(personNameOf(people, "b")).toBeNull();
    expect(personNameOf(people, null)).toBeNull();
  });
});
