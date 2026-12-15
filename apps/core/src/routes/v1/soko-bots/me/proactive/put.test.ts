import { describe, expect, it } from "vitest";

import { updateSokoBotProactiveRequestSchema } from "@/schemas/soko-bot.schema";
import { mapBot } from "../../helpers";

describe("PUT /proactive meeting prep settings", () => {
  it("accepts the three settings, with only 20, 50 or 100 credits", () => {
    for (const credits of [20, 50, 100]) {
      expect(
        updateSokoBotProactiveRequestSchema.safeParse({
          meetingPrepInBrief: false,
          meetingGuestResearch: true,
          meetingResearchCredits: credits,
        }).success,
      ).toBe(true);
    }
    for (const credits of [0, 30, 101, 50.5, "50"]) {
      expect(
        updateSokoBotProactiveRequestSchema.safeParse({
          meetingResearchCredits: credits,
        }).success,
      ).toBe(false);
    }
    expect(
      updateSokoBotProactiveRequestSchema.safeParse({
        meetingGuestResearch: "yes",
      }).success,
    ).toBe(false);
  });
});

describe("mapBot", () => {
  it("exposes meetingPrep and hides the retired meeting-prep rhythm", () => {
    const bot = {
      leftTeamStandupAt: null,
      memoryRevisions: [],
      meetingPrepInBrief: true,
      meetingGuestResearch: false,
      meetingResearchCredits: 20,
      schedules: [
        { id: "a", systemKey: "standup" },
        { id: "b", systemKey: "meeting-prep" },
        { id: "c", systemKey: null },
      ],
    } as unknown as Parameters<typeof mapBot>[0];
    const mapped = mapBot(bot);
    expect(mapped?.meetingPrep).toEqual({
      inBrief: true,
      guestResearch: false,
      researchCredits: 20,
    });
    expect(mapped?.schedules.map((schedule) => schedule.id)).toEqual([
      "a",
      "c",
    ]);
    expect(mapped).not.toHaveProperty("meetingResearchCredits");
  });
});

describe("PUT /proactive dailyCreditCap", () => {
  it("accepts 10..100000 and null, rejects the rest, null survives parsing", () => {
    for (const value of [10, 5000, 100000, null]) {
      const parsed = updateSokoBotProactiveRequestSchema.safeParse({
        dailyCreditCap: value,
      });
      expect(parsed.success).toBe(true);
      expect(parsed.data?.dailyCreditCap).toBe(value);
    }
    for (const value of [0, 9, 100001, 10.5, "50"]) {
      expect(
        updateSokoBotProactiveRequestSchema.safeParse({
          dailyCreditCap: value,
        }).success,
      ).toBe(false);
    }
    expect(
      updateSokoBotProactiveRequestSchema.safeParse({}).data,
    ).not.toHaveProperty("dailyCreditCap");
  });
});
