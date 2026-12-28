import { describe, expect, it } from "vitest";
import { familiarityTier } from "./soko-bot-guest-familiarity.service";

const now = new Date("2026-12-10T08:00:00Z");
const daysAgo = (days: number) =>
  new Date(now.getTime() - days * 24 * 60 * 60 * 1_000);

describe("familiarityTier", () => {
  it("is new without an earlier meeting", () => {
    expect(familiarityTier(0, null, now)).toBe("new");
  });

  it("is known when met within 90 days or three times this year", () => {
    expect(familiarityTier(1, daysAgo(90), now)).toBe("known");
    expect(familiarityTier(3, daysAgo(300), now)).toBe("known");
  });

  it("is met when seen once or twice, longer ago than 90 days", () => {
    expect(familiarityTier(1, daysAgo(91), now)).toBe("met");
    expect(familiarityTier(2, daysAgo(200), now)).toBe("met");
  });
});
