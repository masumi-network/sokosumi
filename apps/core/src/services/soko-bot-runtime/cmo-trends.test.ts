import { getSokoBotVersion } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WEB_TAINT_EVENT } from "@/lib/soko-bot/turn-loop";
import type { ExecuteSokoBotToolInput } from "../soko-bot-runtime.service";

const mocks = vi.hoisted(() => ({
  resolveSokoBotVersion: vi.fn(),
  turnSeesThePlan: vi.fn(),
  findCusoForBot: vi.fn(),
  listProjectBreakouts: vi.fn(),
  listProjectRisingFormats: vi.fn(),
  getProjectTrendPostDetail: vi.fn(),
  appendRuntimeEvent: vi.fn(),
}));

vi.mock("@/services/soko-bot-version.service", () => ({
  resolveSokoBotVersion: mocks.resolveSokoBotVersion,
}));
vi.mock("./cmo-reads", () => ({
  turnSeesThePlan: mocks.turnSeesThePlan,
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  findCusoForBot: mocks.findCusoForBot,
}));
vi.mock("@/services/trend-query.service", () => ({
  listProjectBreakouts: mocks.listProjectBreakouts,
  listProjectRisingFormats: mocks.listProjectRisingFormats,
  getProjectTrendPostDetail: mocks.getProjectTrendPostDetail,
}));
vi.mock("@/lib/soko-bot/turn-loop", async (original) => {
  const actual = await original<typeof import("@/lib/soko-bot/turn-loop")>();
  return {
    ...actual,
    RuntimeEventLog: class {
      append(event: unknown) {
        return mocks.appendRuntimeEvent(event);
      }
    },
  };
});

import { executeCmoTrendTool } from "./cmo-trends";

const NOW = new Date("2026-11-30T10:00:00.000Z");

const SAMPLE_BREAKOUT = {
  id: "post-1",
  trendAccountId: "acc-1",
  platform: "tiktok" as const,
  externalPostId: "ext-1",
  postUrl: "https://www.tiktok.com/@acme/video/1",
  publishedAt: NOW,
  format: "short_video",
  caption: "Raw untrusted caption from public post",
  thumbnailUrl: null,
  durationSec: 24,
  views: 180_000,
  likes: 8_000,
  comments: 210,
  shares: 450,
  saves: 1_100,
  adActiveDays: null,
  adEuReach: null,
  primaryMetric: 180_000,
  secondaryMetric: 0.05,
  primaryMultiple: 6.2,
  breakoutScore: 8.4,
  isBreakout: true,
  sourceScope: "watchlist" as const,
  account: {
    id: "acc-1",
    platform: "tiktok" as const,
    canonicalHandle: "acme",
    displayName: "Acme",
    profileUrl: "https://www.tiktok.com/@acme",
    followerCount: 100_000,
    medianPrimary: 28_000,
  },
  pattern: {
    id: "pat-1",
    patternTitle: "Problem agitate demo",
    hookType: "problem_agitate" as const,
    formatArchetype: "screen_demo" as const,
    hookTemplate: "Why [workflow] wastes 3 hours a week",
    structureSteps: ["Show wasted steps", "Demo automated fix", "CTA"],
    visualMechanics: "Direct cursor zoom",
    ctaMechanism: "Invite comment for template",
    whyItWorked: "Immediate relatable friction.",
    nicheTags: ["b2b_saas"],
    isNonRepeatableNoise: false,
    extractionModel: "openai/gpt-4.1-mini",
    createdAt: NOW,
  },
};

function authorized(versionId = "cmo-v30-trend-radar") {
  return {
    turn: {
      id: "turn-1",
      sokoBotId: "bot-1",
      versionId,
    },
  };
}

function call(
  capability: "read_trend_breakouts" | "read_trend_post",
  input: unknown,
): ExecuteSokoBotToolInput {
  return {
    capability,
    input,
    toolCallId: "call-1",
    turnId: "turn-1",
    sessionId: "sess-1",
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  const cmoV29 = getSokoBotVersion("cmo-v29");
  mocks.resolveSokoBotVersion.mockResolvedValue({
    ...cmoV29,
    id: "cmo-v30-trend-radar",
    trendRadar: true,
  });
  mocks.turnSeesThePlan.mockResolvedValue(true);
  mocks.findCusoForBot.mockResolvedValue({
    sokoBotId: "bot-1",
    projectId: "proj-1",
  });
  mocks.listProjectBreakouts.mockResolvedValue([SAMPLE_BREAKOUT]);
  mocks.listProjectRisingFormats.mockResolvedValue([]);
  mocks.getProjectTrendPostDetail.mockResolvedValue({
    ...SAMPLE_BREAKOUT,
    transcript: "Spoken transcript from video",
    metricsRefreshedAt: NOW,
  });
  mocks.appendRuntimeEvent.mockResolvedValue(undefined);
});

describe("executeCmoTrendTool", () => {
  it("refuses versions without trendRadar: true (cmo-v29 and v40)", async () => {
    mocks.resolveSokoBotVersion.mockResolvedValueOnce(
      getSokoBotVersion("cmo-v29"),
    );
    await expect(
      executeCmoTrendTool(
        call("read_trend_breakouts", {}),
        authorized("cmo-v29"),
        NOW,
      ),
    ).rejects.toThrow(/not enabled/i);

    mocks.resolveSokoBotVersion.mockResolvedValueOnce(getSokoBotVersion("v40"));
    await expect(
      executeCmoTrendTool(
        call("read_trend_post", { postId: "post-1" }),
        authorized("v40"),
        NOW,
      ),
    ).rejects.toThrow(/not enabled/i);
  });

  it("refuses teammate turns that do not carry the marketing plan", async () => {
    mocks.turnSeesThePlan.mockResolvedValueOnce(false);
    await expect(
      executeCmoTrendTool(call("read_trend_breakouts", {}), authorized(), NOW),
    ).rejects.toThrow(/teammate/i);
  });

  it("read_trend_breakouts returns structured patterns without raw captions and does NOT taint the turn", async () => {
    const result = (await executeCmoTrendTool(
      call("read_trend_breakouts", { platform: "tiktok", windowDays: 14 }),
      authorized(),
      NOW,
    )) as {
      breakouts: Array<Record<string, unknown>>;
      risingFormats: unknown[];
    };

    expect(result.breakouts).toHaveLength(1);
    expect(result.breakouts[0]).toMatchObject({
      postId: "post-1",
      platform: "tiktok",
      primaryMultiple: 6.2,
    });
    expect(result.breakouts[0]).not.toHaveProperty("caption");
    expect(result.breakouts[0]).not.toHaveProperty("transcript");
    expect(mocks.appendRuntimeEvent).not.toHaveBeenCalled();
  });

  it("read_trend_post marks WEB_TAINT_EVENT and returns clipped caption and transcript", async () => {
    const longTranscript = "a".repeat(9_000);
    mocks.getProjectTrendPostDetail.mockResolvedValueOnce({
      ...SAMPLE_BREAKOUT,
      transcript: longTranscript,
      metricsRefreshedAt: NOW,
    });

    const result = (await executeCmoTrendTool(
      call("read_trend_post", { postId: "post-1", includeTranscript: true }),
      authorized(),
      NOW,
    )) as Record<string, unknown>;

    expect(mocks.appendRuntimeEvent).toHaveBeenCalledTimes(1);
    expect(mocks.appendRuntimeEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: WEB_TAINT_EVENT,
        data: { source: "read_trend_post" },
      }),
    );
    expect(result.caption).toBe("Raw untrusted caption from public post");
    expect(result.transcriptTruncated).toBe(true);
    expect(String(result.transcript).length).toBeLessThanOrEqual(8_003);
  });

  it("read_trend_post fails cleanly without tainting when post is missing or cross-project", async () => {
    mocks.getProjectTrendPostDetail.mockResolvedValueOnce(null);

    await expect(
      executeCmoTrendTool(
        call("read_trend_post", { postId: "post-other-project" }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/not found/i);
    expect(mocks.appendRuntimeEvent).not.toHaveBeenCalled();
  });
});
