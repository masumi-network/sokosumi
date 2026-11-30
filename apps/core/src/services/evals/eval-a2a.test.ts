import { beforeEach, describe, expect, it, vi } from "vitest";

const loadLabScenarioTurn = vi.hoisted(() => vi.fn());

vi.mock("@/services/soko-bot-lab-scenario.service", () => ({
  loadLabScenarioTurn,
}));

import { loadA2aChain } from "./eval-a2a";

function makeTurn(overrides: {
  clientTurnId?: string | null;
  finalAnswer?: string | null;
  userMessage?: string;
  status?: string;
}) {
  return {
    clientTurnId: null,
    status: "COMPLETED",
    route: "MANAGE_WORK",
    userMessage: "Update the Friday post.",
    finalAnswer: "Updated the Friday post.",
    durationMs: 1_000,
    costUsdMicros: 1_000n,
    costUsd: 0.001,
    errorKind: null,
    errorDetail: null,
    toolCalls: [],
    events: [],
    delegations: [],
    decisions: [],
    contextPacket: null,
    ...overrides,
  };
}

describe("loadA2aChain", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the owner CHAT reply when a trailing CMO production run ends with Nothing to add.", async () => {
    loadLabScenarioTurn
      .mockResolvedValueOnce(
        makeTurn({
          clientTurnId: "chat:owner-1",
          finalAnswer:
            "Updated the strategy and moved Friday's post to Tuesday.",
        }),
      )
      .mockResolvedValueOnce(
        makeTurn({
          clientTurnId: "cmo:production:bot-1:1795249520088:1:0",
          userMessage: "Make the month.",
          finalAnswer: "Nothing to add.",
        }),
      );

    const { merged } = await loadA2aChain(["turn-chat", "turn-prod"]);
    expect(merged.finalAnswer).toBe(
      "Updated the strategy and moved Friday's post to Tuesday.",
    );
  });

  it("keeps the owner CHAT reply when a trailing CMO production run has a non-empty internal report", async () => {
    loadLabScenarioTurn
      .mockResolvedValueOnce(
        makeTurn({
          clientTurnId: "chat:owner-2",
          finalAnswer: "Swapped the headline on next week's post.",
        }),
      )
      .mockResolvedValueOnce(
        makeTurn({
          clientTurnId: "cmo:production:bot-1:1795249520088:1:0",
          userMessage: "Make the month.",
          finalAnswer: "Updated social post (2x).",
        }),
      );

    const { merged } = await loadA2aChain(["turn-chat", "turn-prod"]);
    expect(merged.finalAnswer).toBe(
      "Swapped the headline on next week's post.",
    );
  });

  it("keeps the owner CHAT reply when a trailing non-production background turn is silent", async () => {
    loadLabScenarioTurn
      .mockResolvedValueOnce(
        makeTurn({
          clientTurnId: "chat:owner-3",
          finalAnswer: "Confirmed the schedule update.",
        }),
      )
      .mockResolvedValueOnce(
        makeTurn({
          clientTurnId: "watch:turn-chat",
          userMessage: "Follow-up watch fired.",
          finalAnswer: "Nothing to add.",
        }),
      );

    const { merged } = await loadA2aChain(["turn-chat", "turn-watch"]);
    expect(merged.finalAnswer).toBe("Confirmed the schedule update.");
  });

  it("still uses the latest non-silent A2A wake reply for multi-turn coworker chains", async () => {
    loadLabScenarioTurn
      .mockResolvedValueOnce(
        makeTurn({
          clientTurnId: "chat:owner-4",
          finalAnswer: "Asked Mira and waiting for her reply.",
        }),
      )
      .mockResolvedValueOnce(
        makeTurn({
          clientTurnId: "watch:coworker-reply",
          userMessage: "Mira replied.",
          finalAnswer: "Mira confirmed the launch date is December 15.",
        }),
      );

    const { merged } = await loadA2aChain(["turn-chat", "turn-wake"]);
    expect(merged.finalAnswer).toBe(
      "Mira confirmed the launch date is December 15.",
    );
  });
});
