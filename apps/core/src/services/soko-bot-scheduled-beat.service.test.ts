import {
  SOKO_BOT_GOAL_OWNERS,
  SOKO_BOT_GOAL_OWNERS_SHARED,
  SOKO_BOT_SYSTEM_SCHEDULES,
} from "@sokosumi/soko-bot";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/database-now", () => ({ databaseNow: vi.fn() }));
vi.mock("@/services/soko-bot-proactive.service", () => ({
  buildSystemBeatMessage: vi.fn(),
  isIdleSokoBot: vi.fn(),
}));

import { checkedDreamPrompt } from "./soko-bot-scheduled-beat.service";

const bot = (versionId: string, userId: string | null = "user-1") => ({
  versionId,
  userId,
});

describe("checkedDreamPrompt", () => {
  it("leaves the registry's dream to versions that do not check rules", () => {
    expect(checkedDreamPrompt(bot("v45"))).toBeNull();
    expect(checkedDreamPrompt(bot("cmo-v40", null))).toBeNull();
  });

  it("speaks of the owner to a personal bot and of the team to a shared one", () => {
    expect(checkedDreamPrompt(bot("v46"))).toContain("the owner said");
    expect(checkedDreamPrompt(bot("v46", null))).toContain("the team said");
  });

  it("names whose each goal is, like every rhythm that writes goals", () => {
    expect(checkedDreamPrompt(bot("v46"))).toContain(SOKO_BOT_GOAL_OWNERS);
    expect(checkedDreamPrompt(bot("v46", null))).toContain(
      SOKO_BOT_GOAL_OWNERS_SHARED,
    );
  });

  it("keeps Cuso's dream free of the assistant's stand-up", () => {
    const registry = SOKO_BOT_SYSTEM_SCHEDULES.find(
      (schedule) => schedule.key === "dreaming",
    );
    const prompt = checkedDreamPrompt(bot("cmo-v41", null)) ?? "";
    expect(prompt).toContain("daily run");
    expect(prompt).not.toContain("stand-up");
    expect(prompt).not.toBe(registry?.prompt);
  });
});
