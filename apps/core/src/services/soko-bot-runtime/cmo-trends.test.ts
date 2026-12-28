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
  listProjectTrendSources: vi.fn(),
  addProjectTrendSource: vi.fn(),
  removeProjectTrendSource: vi.fn(),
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
vi.mock("@/services/trend-watchlist.service", () => ({
  listProjectTrendSources: mocks.listProjectTrendSources,
  addProjectTrendSource: mocks.addProjectTrendSource,
  removeProjectTrendSource: mocks.removeProjectTrendSource,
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
const POST_ID = "01960001-0001-7001-8001-000000000001";
const OTHER_POST_ID = "01960001-0001-7001-8001-000000000099";

const SAMPLE_BREAKOUT = {
  id: POST_ID,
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
  capability:
    | "read_trend_breakouts"
    | "read_trend_post"
    | "manage_trend_watchlist",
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
        call("read_trend_post", { postId: POST_ID }),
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
      postId: POST_ID,
      platform: "tiktok",
      primaryMultiple: 6.2,
    });
    expect(result.breakouts[0]).not.toHaveProperty("caption");
    expect(result.breakouts[0]).not.toHaveProperty("transcript");
    expect(mocks.appendRuntimeEvent).not.toHaveBeenCalled();
  });

  it("read_trend_post marks WEB_TAINT_EVENT, strips NUL bytes, and preserves well-formed UTF-16 on slice", async () => {
    const longTranscript = `${"a".repeat(7_999)}🚀${"b".repeat(1_000)}\u0000`;
    mocks.getProjectTrendPostDetail.mockResolvedValueOnce({
      ...SAMPLE_BREAKOUT,
      caption: `Raw\u0000 untrusted caption ${"🔥".repeat(1_100)}`,
      transcript: longTranscript,
      metricsRefreshedAt: NOW,
    });

    const result = (await executeCmoTrendTool(
      call("read_trend_post", { postId: POST_ID, includeTranscript: true }),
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
    expect(String(result.caption)).not.toContain("\u0000");
    expect(String(result.caption).isWellFormed()).toBe(true);
    expect(result.captionTruncated).toBe(true);
    expect(String(result.transcript)).not.toContain("\u0000");
    expect(String(result.transcript).isWellFormed()).toBe(true);
    expect(result.transcriptTruncated).toBe(true);
    expect(String(result.transcript).length).toBeLessThanOrEqual(8_003);
  });

  it("read_trend_post rejects non-UUID postId before querying DB and fails cleanly on missing post", async () => {
    await expect(
      executeCmoTrendTool(
        call("read_trend_post", { postId: "not-a-uuid" }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow();
    expect(mocks.getProjectTrendPostDetail).not.toHaveBeenCalled();
    expect(mocks.appendRuntimeEvent).not.toHaveBeenCalled();

    mocks.getProjectTrendPostDetail.mockResolvedValueOnce(null);

    await expect(
      executeCmoTrendTool(
        call("read_trend_post", { postId: OTHER_POST_ID }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/not found/i);
    expect(mocks.appendRuntimeEvent).not.toHaveBeenCalled();
  });

  it("manage_trend_watchlist refuses on cmo-v30 and supports list, add (addedBy: cuso), and remove by platform+handle on cmo-v31", async () => {
    await expect(
      executeCmoTrendTool(
        call("manage_trend_watchlist", { action: "list" }),
        authorized(),
        NOW,
      ),
    ).rejects.toThrow(/watchlist management is not enabled/i);

    mocks.resolveSokoBotVersion.mockResolvedValue(getSokoBotVersion("cmo-v31"));
    const seeded = {
      id: "src-1",
      projectId: "proj-1",
      trendAccountId: "acc-1",
      trackedCompetitorId: null,
      role: "CATEGORY_CREATOR" as const,
      addedBy: "cuso",
      createdAt: NOW,
      updatedAt: NOW,
      account: {
        id: "acc-1",
        platform: "x" as const,
        canonicalHandle: "linear",
        externalAccountId: null,
        displayName: "Linear",
        profileUrl: "https://x.com/linear",
        followerCount: 120_000,
        status: "ACTIVE" as const,
        baselinePostCount: 12,
        medianPrimary: 5_000,
        medianSecondary: 250,
        baselineUpdatedAt: NOW,
        lastPolledAt: NOW,
        nextPollAt: NOW,
        consecutiveErrors: 0,
        nicheKeys: ["b2b_saas"],
      },
    };
    mocks.listProjectTrendSources.mockResolvedValue([seeded]);
    mocks.addProjectTrendSource.mockResolvedValue(seeded);
    mocks.removeProjectTrendSource.mockResolvedValue({
      id: "src-1",
      trendAccountId: "acc-1",
    });

    const listed = (await executeCmoTrendTool(
      call("manage_trend_watchlist", { action: "list" }),
      authorized("cmo-v31"),
      NOW,
    )) as { count: number; remainingSlots: number; sources: unknown[] };
    expect(listed.count).toBe(1);
    expect(listed.remainingSlots).toBe(14);
    expect(listed.sources).toHaveLength(1);

    const added = (await executeCmoTrendTool(
      call("manage_trend_watchlist", {
        action: "add",
        sources: [{ platform: "x", handle: "@linear", label: "Linear" }],
      }),
      authorized("cmo-v31"),
      NOW,
    )) as { action: string; added: unknown[] };
    expect(added.action).toBe("add");
    expect(mocks.addProjectTrendSource).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: "x",
        handle: "@linear",
        displayName: "Linear",
        addedBy: "cuso",
      }),
      { now: NOW },
    );

    const removed = (await executeCmoTrendTool(
      call("manage_trend_watchlist", {
        action: "remove",
        platform: "x",
        handle: "@Linear",
      }),
      authorized("cmo-v31"),
      NOW,
    )) as { action: string; removedSourceId: string };
    expect(removed).toMatchObject({
      action: "remove",
      removedSourceId: "src-1",
    });
    expect(mocks.removeProjectTrendSource).toHaveBeenCalledWith(
      expect.any(String),
      "src-1",
      { now: NOW },
    );

    // Refuses a multi-source batch atomically before inserting any account when slots would overflow.
    mocks.addProjectTrendSource.mockClear();
    mocks.listProjectTrendSources.mockResolvedValueOnce(
      Array.from({ length: 14 }, (_, i) => ({
        ...seeded,
        id: `src-${i}`,
        account: { ...seeded.account, canonicalHandle: `acct_${i}` },
      })),
    );
    await expect(
      executeCmoTrendTool(
        call("manage_trend_watchlist", {
          action: "add",
          sources: [
            { platform: "x", handle: "@new_one" },
            { platform: "x", handle: "@new_two" },
          ],
        }),
        authorized("cmo-v31"),
        NOW,
      ),
    ).rejects.toThrow(/only 1 of 15 watchlist slots remain/i);
    expect(mocks.addProjectTrendSource).not.toHaveBeenCalled();
  });
});
