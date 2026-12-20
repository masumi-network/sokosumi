import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES, SOKO_BOT_GUEST_CAPABILITIES } from "../policy";

describe("what a guest turn on a personal bot may call", () => {
  it("is exactly this reviewed list, so a new tool is denied until it is added here", () => {
    expect([...SOKO_BOT_GUEST_CAPABILITIES].sort()).toEqual([
      "list_calendar_events",
      "read_skill",
      "refresh_context",
      "update_plan",
    ]);
    const registered = new Set<string>(SOKO_BOT_CAPABILITIES);
    for (const name of SOKO_BOT_GUEST_CAPABILITIES)
      expect(registered.has(name)).toBe(true);
  });
});
