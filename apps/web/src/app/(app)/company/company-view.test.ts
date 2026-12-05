import { describe, expect, it } from "vitest";
import {
  awayOn,
  isFreshCompany,
  parseWholeNumber,
  personKey,
  personNameOf,
  profileCompleteness,
  roundMath,
  upcomingLeave,
} from "./company-view";

const people = [
  { id: "a", name: "Ada", userId: "ua" },
  { id: "b", name: "Bob", userId: null },
  { id: null, name: "Cy", userId: "uc" },
] as never;
const leave = [
  { id: "1", personId: "a", from: "2026-12-07", to: "2026-12-11" },
  { id: "2", personId: "b", from: "2026-11-30", to: "2026-11-30" },
] as never;

describe("parseWholeNumber", () => {
  it("reads money as typed", () => {
    expect(parseWholeNumber("$2,000,000")).toBe(2_000_000);
    expect(parseWholeNumber("")).toBeNull();
    expect(parseWholeNumber("2.5m")).toBeUndefined();
  });
});

describe("roundMath", () => {
  it("prices the round at its full target", () => {
    expect(roundMath(1_000_000, 5_000_000)).toEqual({
      postMoneyUsd: 6_000_000,
      sold: 1 / 6,
    });
  });

  it("needs both a target and a pre-money above zero", () => {
    expect(roundMath(null, 5_000_000)).toBeNull();
    expect(roundMath(1_000_000, null)).toBeNull();
    expect(roundMath(0, 5_000_000)).toBeNull();
    expect(roundMath(1_000_000, 0)).toBeNull();
  });
});

describe("personNameOf", () => {
  it("names a known id and nobody otherwise", () => {
    expect(personNameOf(people, "a")).toBe("Ada");
    expect(personNameOf(people, "z")).toBeNull();
    expect(personNameOf(people, null)).toBeNull();
  });
});

describe("personKey", () => {
  it("is the account when there is one, else the row", () => {
    expect(personKey({ id: "a", userId: "ua" })).toBe("ua");
    expect(personKey({ id: "b", userId: null })).toBe("b");
    expect(personKey({ id: null, userId: "uc" })).toBe("uc");
  });
});

describe("awayOn", () => {
  it("lists who is away on a day, inclusive of both ends", () => {
    expect(awayOn({ people, leave }, "2026-12-11").map((p) => p.name)).toEqual([
      "Ada",
    ]);
    expect(awayOn({ people, leave }, "2026-11-30").map((p) => p.name)).toEqual([
      "Bob",
    ]);
    expect(awayOn({ people, leave }, "2026-12-12")).toEqual([]);
  });
});

describe("upcomingLeave", () => {
  it("keeps stretches that have not ended, soonest first", () => {
    expect(upcomingLeave(leave, "2026-12-01").map((r) => r.id)).toEqual(["1"]);
    expect(upcomingLeave(leave, "2026-11-30").map((r) => r.id)).toEqual([
      "2",
      "1",
    ]);
  });
});

describe("profileCompleteness", () => {
  it("names the facts a room still needs", () => {
    expect(profileCompleteness(null).filled).toBe(0);
    const result = profileCompleteness({
      legal: { legalName: "utxo AG", vatId: " ", contactEmail: "l@x.io" },
      tradingName: "utxo",
      headcount: null,
      description: null,
    });
    expect(result).toEqual({
      filled: 2,
      total: 8,
      missing: [
        "legalForm",
        "jurisdiction",
        "registrationNumber",
        "incorporated",
        "registeredOffice",
        "vatId",
      ],
    });
  });
});

describe("isFreshCompany", () => {
  it("is fresh until something is recorded or the profile is saved", () => {
    const fresh = (overrides: Record<string, unknown>) =>
      isFreshCompany({
        profile: { profile: null, source: "room" },
        people: [],
        rooms: [],
        rounds: [],
        ...overrides,
      } as never);
    expect(fresh({})).toBe(true);
    expect(fresh({ profile: { profile: null, source: "profile" } })).toBe(
      false,
    );
    // Members are the team: they do not make the company less fresh.
    expect(fresh({ people: [{}] })).toBe(true);
    expect(fresh({ rounds: [{}] })).toBe(false);
  });
});
