import { getSokoBotVersion } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findTurn: vi.fn(),
  resolveVersion: vi.fn(),
  recordDecisionOutcome: vi.fn(),
  logSet: vi.fn(),
  logEmit: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotTurn: {
      findUnique: mocks.findTurn,
    },
  },
}));

vi.mock("@/lib/evlog", () => ({
  createCoreLogger: vi.fn(() => ({
    set: mocks.logSet,
    emit: mocks.logEmit,
  })),
}));

vi.mock("@/services/soko-bot-version.service", () => ({
  resolveSokoBotVersion: mocks.resolveVersion,
}));

vi.mock("./decision-receipts", () => ({
  recordDecisionOutcome: mocks.recordDecisionOutcome,
}));

import { logSokoBotRouteOutcome } from "./route-outcome";

describe("logSokoBotRouteOutcome", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveVersion.mockResolvedValue({
      ...getSokoBotVersion("cmo-v29"),
      decisionReceipts: true,
    });
  });

  it("treats read_skill, read_writing_skill, and CMO read capabilities as reads rather than writes", async () => {
    mocks.findTurn.mockResolvedValue({
      sokoBotId: "bot-1",
      versionId: "cmo-v29",
      eveSessionId: "sess-1",
      source: "CHAT",
      status: "COMPLETED",
      route: "DIRECT_RESPONSE",
      chainDepth: 0,
      classification: { confidence: 0.91, signals: { aboutTasks: 0.01 } },
      usage: { inputTokens: 12_000, outputTokens: 600, costUsd: 0.01 },
      durationMs: 4_500,
      toolCalls: [
        { capability: "read_skill", status: "COMPLETED", errorKind: null },
        {
          capability: "read_writing_skill",
          status: "COMPLETED",
          errorKind: null,
        },
        {
          capability: "read_brand_brain",
          status: "COMPLETED",
          errorKind: null,
        },
        { capability: "read_calendar", status: "COMPLETED", errorKind: null },
        { capability: "read_strategy", status: "COMPLETED", errorKind: null },
        { capability: "read_report", status: "COMPLETED", errorKind: null },
        {
          capability: "read_competitor_moves",
          status: "COMPLETED",
          errorKind: null,
        },
        {
          capability: "read_trend_breakouts",
          status: "COMPLETED",
          errorKind: null,
        },
        {
          capability: "read_trend_post",
          status: "COMPLETED",
          errorKind: null,
        },
        {
          capability: "read_social_profile",
          status: "COMPLETED",
          errorKind: null,
        },
        {
          capability: "find_style_references",
          status: "COMPLETED",
          errorKind: null,
        },
        {
          capability: "list_social_comments",
          status: "COMPLETED",
          errorKind: null,
        },
        { capability: "search_exa", status: "COMPLETED", errorKind: null },
        { capability: "read_seo", status: "COMPLETED", errorKind: null },
        { capability: "find_coworkers", status: "COMPLETED", errorKind: null },
        {
          capability: "get_agent_input_schema",
          status: "COMPLETED",
          errorKind: null,
        },
        { capability: "list_files", status: "COMPLETED", errorKind: null },
      ],
    });

    await logSokoBotRouteOutcome("turn-readonly");

    expect(mocks.recordDecisionOutcome).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        writes: [],
        routeDisagreed: false,
      }),
    );
    expect(mocks.logSet).toHaveBeenCalledWith(
      expect.objectContaining({
        routeOutcome: expect.objectContaining({
          route: "DIRECT_RESPONSE",
          writes: [],
          disagreed: false,
        }),
      }),
    );
    expect(mocks.logEmit).toHaveBeenCalledTimes(1);
  });

  it("still records genuine write capabilities and billed check_competitors as writes on DIRECT_RESPONSE", async () => {
    mocks.findTurn.mockResolvedValue({
      sokoBotId: "bot-1",
      versionId: "cmo-v29",
      eveSessionId: "sess-1",
      source: "CHAT",
      status: "COMPLETED",
      route: "DIRECT_RESPONSE",
      chainDepth: 0,
      classification: { confidence: 0.88, signals: {} },
      usage: { inputTokens: 10_000, outputTokens: 500, costUsd: 0.01 },
      durationMs: 3_000,
      toolCalls: [
        { capability: "read_skill", status: "COMPLETED", errorKind: null },
        {
          capability: "save_brand_brain",
          status: "COMPLETED",
          errorKind: null,
        },
        {
          capability: "check_competitors",
          status: "COMPLETED",
          errorKind: null,
        },
      ],
    });

    await logSokoBotRouteOutcome("turn-write");

    expect(mocks.recordDecisionOutcome).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        writes: ["save_brand_brain", "check_competitors"],
        routeDisagreed: true,
      }),
    );
    expect(mocks.logSet).toHaveBeenCalledWith(
      expect.objectContaining({
        routeOutcome: expect.objectContaining({
          route: "DIRECT_RESPONSE",
          writes: ["save_brand_brain", "check_competitors"],
          disagreed: true,
        }),
      }),
    );
    expect(mocks.logEmit).toHaveBeenCalledTimes(1);
  });

  it("marks MANAGE_WORK as disagreed when only read-only tools ran", async () => {
    mocks.findTurn.mockResolvedValue({
      sokoBotId: "bot-1",
      versionId: "cmo-v29",
      eveSessionId: "sess-1",
      source: "CHAT",
      status: "COMPLETED",
      route: "MANAGE_WORK",
      chainDepth: 0,
      classification: { confidence: 0.84, signals: { aboutTasks: 0.9 } },
      usage: { inputTokens: 9_000, outputTokens: 400, costUsd: 0.01 },
      durationMs: 2_500,
      toolCalls: [
        { capability: "read_seo", status: "COMPLETED", errorKind: null },
        { capability: "find_coworkers", status: "COMPLETED", errorKind: null },
        { capability: "read_strategy", status: "COMPLETED", errorKind: null },
      ],
    });

    await logSokoBotRouteOutcome("turn-manage-readonly");

    expect(mocks.recordDecisionOutcome).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        writes: [],
        routeDisagreed: true,
      }),
    );
    expect(mocks.logSet).toHaveBeenCalledWith(
      expect.objectContaining({
        routeOutcome: expect.objectContaining({
          route: "MANAGE_WORK",
          writes: [],
          disagreed: true,
        }),
      }),
    );
    expect(mocks.logEmit).toHaveBeenCalledTimes(1);
  });
});
