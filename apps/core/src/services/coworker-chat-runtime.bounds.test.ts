import { describe, expect, it } from "vitest";

import { ROOM_COWORKER_TOTAL_MS } from "./chat-room-mention-state";
import { CHAT_RUNTIME_BOUNDS } from "./coworker-chat-runtime.bounds";

describe("CHAT_RUNTIME_BOUNDS", () => {
  it("pins the production values the PostgreSQL test shortens", () => {
    expect(CHAT_RUNTIME_BOUNDS).toEqual({
      onlineWindowMs: 20_000,
      queueMs: 60_000,
      leaseMs: 30_000,
      turnMs: ROOM_COWORKER_TOTAL_MS,
      watchIntervalMs: 5_000,
      seenWriteIntervalMs: 5_000,
    });
  });

  it("keeps a runtime that polls every 2 s online, and its lease above the CLI's 5 s margin", () => {
    expect(CHAT_RUNTIME_BOUNDS.onlineWindowMs).toBeGreaterThan(
      CHAT_RUNTIME_BOUNDS.seenWriteIntervalMs + 2_000,
    );
    expect(CHAT_RUNTIME_BOUNDS.leaseMs).toBeGreaterThan(3 * 5_000);
    expect(CHAT_RUNTIME_BOUNDS.queueMs).toBeGreaterThan(
      CHAT_RUNTIME_BOUNDS.leaseMs,
    );
  });
});
