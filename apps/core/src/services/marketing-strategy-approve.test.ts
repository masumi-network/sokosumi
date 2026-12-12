import { marketingStrategyPlanSchema } from "@sokosumi/soko-bot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const txMock = vi.hoisted(() => ({
  $executeRaw: vi.fn(),
  cmoChangeRun: { findFirst: vi.fn() },
  marketingStrategy: {
    findFirst: vi.fn(),
    updateMany: vi.fn(),
    update: vi.fn(),
  },
  marketingStrategyFile: {
    findMany: vi.fn(),
    createMany: vi.fn(),
  },
  socialPost: {
    findMany: vi.fn(),
    updateMany: vi.fn(),
    createMany: vi.fn(),
  },
  projectSocialConnection: { findMany: vi.fn() },
  projectResource: { findMany: vi.fn(), updateMany: vi.fn() },
  sokoBot: { findFirst: vi.fn() },
  sokoBotSchedule: { findMany: vi.fn() },
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    project: {
      findFirst: async () => ({
        workspace: { id: "ws-1", userId: "user-1", organizationId: null },
      }),
    },
    sokoBotTurn: {
      findFirst: async () => null,
    },
    $transaction: async <T>(
      fn: (tx: typeof txMock) => Promise<T>,
    ): Promise<T> => fn(txMock),
  },
}));

import {
  approveMarketingStrategy,
  sameTitle,
} from "@/services/marketing-strategy.service";

function makePlan(calendar: Record<string, unknown>[]) {
  return marketingStrategyPlanSchema.parse({
    month: "2026-12",
    summary: "Summary",
    goals: ["Grow"],
    pillars: [{ name: "Core", share: 100 }],
    mix: [{ approach: "educational", share: 100, why: "Teach" }],
    channels: [
      { channel: "linkedin", cadence: "3 a week" },
      { channel: "instagram", cadence: "2 a week" },
      { channel: "tiktok", cadence: "2 a week" },
    ],
    questions: [],
    calendar,
  });
}

it("compares full Unicode titles without collapsing unrelated words or symbols", () => {
  expect(sameTitle("新製品の紹介", "料金の変更")).toBe(false);
  expect(sameTitle("新製品の紹介", "新製品 の 紹介。")).toBe(true);
  expect(sameTitle("Café", "CAFE\u0301!")).toBe(true);
  expect(sameTitle("!", "?")).toBe(false);
});

describe("approveMarketingStrategy timezone and published-post preservation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // 2026-12-09T02:30:00Z is 2026-12-08 18:30 in America/Los_Angeles (evening west of UTC).
    vi.setSystemTime(new Date("2026-12-09T02:30:00Z"));
    vi.clearAllMocks();

    txMock.$executeRaw.mockResolvedValue(1);
    txMock.cmoChangeRun.findFirst.mockResolvedValue(null);
    txMock.marketingStrategy.updateMany.mockResolvedValue({ count: 1 });
    txMock.marketingStrategy.update.mockImplementation(
      async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => ({
        id: where.id,
        projectId: "proj-1",
        ...data,
      }),
    );
    txMock.marketingStrategyFile.findMany.mockResolvedValue([]);
    txMock.marketingStrategyFile.createMany.mockResolvedValue({ count: 0 });
    txMock.socialPost.updateMany.mockResolvedValue({ count: 1 });
    txMock.socialPost.createMany.mockResolvedValue({ count: 0 });
    txMock.projectSocialConnection.findMany.mockResolvedValue([]);
    txMock.projectResource.findMany.mockResolvedValue([]);
    txMock.projectResource.updateMany.mockResolvedValue({ count: 0 });
    txMock.sokoBot.findFirst.mockResolvedValue({ versionId: "cmo-v32" });
    txMock.sokoBotSchedule.findMany.mockResolvedValue([
      { timezone: "America/Los_Angeles", sokoBot: { projectId: "proj-1" } },
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps evening local-day posts west of UTC and skips posts PUBLISHED/PUBLISHING on earlier versions (second approval same day)", async () => {
    const plan = makePlan([
      {
        id: "evening-tonight",
        date: "2026-12-08",
        time: "20:00",
        channel: "linkedin",
        format: "post",
        title: "Evening post tonight",
        status: "scheduled",
      },
      {
        id: "already-published-today",
        date: "2026-12-08",
        time: "09:00",
        channel: "linkedin",
        format: "post",
        title: "Morning post already live",
        status: "scheduled",
      },
      {
        id: "publishing-right-now",
        date: "2026-12-08",
        time: "18:30",
        channel: "linkedin",
        format: "post",
        title: "Publishing in flight",
        status: "scheduled",
      },
      {
        id: "yesterday-post",
        date: "2026-12-07",
        time: "10:00",
        channel: "linkedin",
        format: "post",
        title: "Yesterday post",
        status: "scheduled",
      },
    ]);

    // Approving ver-3 which replaces ver-2, while the PUBLISHED/PUBLISHING posts still live on ver-1.
    txMock.marketingStrategy.findFirst
      .mockResolvedValueOnce(null) // hasOpenCmoApply
      .mockResolvedValueOnce({
        id: "ver-3",
        projectId: "proj-1",
        plan,
        approvedAt: null,
        authorSokoBotId: null,
      })
      .mockResolvedValueOnce({
        id: "ver-2",
        plan,
      })
      .mockResolvedValue({ id: "ver-3" });

    txMock.socialPost.findMany.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => {
        const statuses = (where.status as { in?: string[] } | undefined)?.in;
        if (statuses?.includes("PUBLISHED")) {
          // Queried project-wide so ver-1's published posts are still seen when approving ver-3 over ver-2.
          expect(where.projectId).toBe("proj-1");
          expect(where.marketingStrategyId).toBeUndefined();
          return [
            {
              id: "post-pub-v1-1",
              provider: "linkedin",
              scheduledAt: new Date("2026-12-08T17:00:00Z"),
              planning: {
                id: "already-published-today",
                title: "Morning post already live",
                format: "post",
              },
            },
            {
              id: "post-pub-v1-2",
              provider: "linkedin",
              scheduledAt: new Date("2026-12-09T02:30:00Z"),
              planning: {
                id: "publishing-right-now",
                title: "Publishing in flight",
                format: "post",
              },
            },
          ];
        }
        if (where.marketingStrategyId === "ver-2") {
          return [
            {
              id: "post-evening-1",
              provider: "linkedin",
              socialConnectionId: null,
              revision: 1,
              scheduledAt: new Date("2026-12-09T04:00:00Z"),
              planning: {
                id: "evening-tonight",
                title: "Evening post tonight",
                format: "post",
              },
            },
          ];
        }
        return [
          {
            id: "post-evening-1",
            marketingStrategyId: "ver-3",
            status: "SCHEDULED",
            provider: "linkedin",
            text: "Evening copy",
            revision: 2,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: "evening-tonight",
              title: "Evening post tonight",
              format: "post",
            },
          },
        ];
      },
    );

    await approveMarketingStrategy({
      projectId: "proj-1",
      workspaceId: "ws-1",
      strategyId: "ver-3",
      userId: "user-1",
    });

    expect(txMock.socialPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ id: "post-evening-1", revision: 1 }],
        }),
        data: { marketingStrategyId: "ver-3", revision: { increment: 1 } },
      }),
    );
    expect(txMock.socialPost.createMany).not.toHaveBeenCalled();
  });

  it("excludes published primary video per post while carrying over its still-scheduled cross-posted copy", async () => {
    const plan = makePlan([
      {
        id: "vid-1",
        date: "2026-12-08",
        time: "19:00",
        channel: "instagram",
        format: "reel",
        alsoOn: ["tiktok"],
        title: "Founder walkthrough",
        status: "scheduled",
      },
    ]);

    txMock.marketingStrategy.findFirst
      .mockResolvedValueOnce(null) // hasOpenCmoApply
      .mockResolvedValueOnce({
        id: "ver-2",
        projectId: "proj-1",
        plan,
        approvedAt: null,
        authorSokoBotId: null,
      })
      .mockResolvedValueOnce({ id: "ver-1", plan })
      .mockResolvedValue({ id: "ver-2" });

    txMock.socialPost.findMany.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => {
        const statuses = (where.status as { in?: string[] } | undefined)?.in;
        if (statuses?.includes("PUBLISHED")) {
          // Primary Instagram reel is already PUBLISHED; TikTok copy is still SCHEDULED.
          return [
            {
              id: "post-ig-primary",
              provider: "instagram",
              scheduledAt: new Date("2026-12-09T03:00:00Z"),
              planning: {
                id: "vid-1",
                title: "Founder walkthrough",
                format: "reel",
              },
            },
          ];
        }
        if (where.marketingStrategyId === "ver-1") {
          return [
            {
              id: "post-tt-copy",
              provider: "tiktok",
              socialConnectionId: null,
              revision: 1,
              scheduledAt: new Date("2026-12-09T03:00:00Z"),
              planning: {
                id: "vid-1@tiktok",
                videoOf: "vid-1",
                title: "Founder walkthrough",
                format: "video",
              },
            },
          ];
        }
        return [
          {
            id: "post-tt-copy",
            marketingStrategyId: "ver-2",
            status: "SCHEDULED",
            provider: "tiktok",
            text: "TikTok copy",
            revision: 1,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: "vid-1@tiktok",
              videoOf: "vid-1",
              title: "Founder walkthrough",
              format: "video",
            },
          },
        ];
      },
    );

    await approveMarketingStrategy({
      projectId: "proj-1",
      workspaceId: "ws-1",
      strategyId: "ver-2",
      userId: "user-1",
    });

    // Still-scheduled TikTok copy was carried over to ver-2 instead of canceled!
    expect(txMock.socialPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ id: "post-tt-copy", revision: 1 }],
        }),
        data: { marketingStrategyId: "ver-2", revision: { increment: 1 } },
      }),
    );
    // Primary Instagram reel was NOT re-drafted on ver-2.
    expect(txMock.socialPost.createMany).not.toHaveBeenCalled();
  });

  it("excludes published cross-posted video copy per post while carrying over its still-scheduled primary", async () => {
    const plan = makePlan([
      {
        id: "vid-2",
        date: "2026-12-08",
        time: "19:00",
        channel: "instagram",
        format: "reel",
        alsoOn: ["tiktok"],
        title: "Customer story",
        status: "scheduled",
      },
    ]);

    txMock.marketingStrategy.findFirst
      .mockResolvedValueOnce(null) // hasOpenCmoApply
      .mockResolvedValueOnce({
        id: "ver-2",
        projectId: "proj-1",
        plan,
        approvedAt: null,
        authorSokoBotId: null,
      })
      .mockResolvedValueOnce({ id: "ver-1", plan })
      .mockResolvedValue({ id: "ver-2" });

    txMock.socialPost.findMany.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => {
        const statuses = (where.status as { in?: string[] } | undefined)?.in;
        if (statuses?.includes("PUBLISHED")) {
          // TikTok copy is already PUBLISHED; primary Instagram reel is still SCHEDULED.
          return [
            {
              id: "post-tt-copy",
              provider: "tiktok",
              scheduledAt: new Date("2026-12-09T03:00:00Z"),
              planning: {
                id: "vid-2@tiktok",
                videoOf: "vid-2",
                title: "Customer story",
                format: "video",
              },
            },
          ];
        }
        if (where.marketingStrategyId === "ver-1") {
          return [
            {
              id: "post-ig-primary",
              provider: "instagram",
              socialConnectionId: null,
              revision: 1,
              scheduledAt: new Date("2026-12-09T03:00:00Z"),
              planning: {
                id: "vid-2",
                title: "Customer story",
                format: "reel",
                alsoOn: ["tiktok"],
              },
            },
          ];
        }
        return [
          {
            id: "post-ig-primary",
            marketingStrategyId: "ver-2",
            status: "SCHEDULED",
            provider: "instagram",
            text: "Instagram caption",
            revision: 1,
            socialConnectionId: null,
            socialConnection: null,
            media: [],
            planning: {
              id: "vid-2",
              title: "Customer story",
              format: "reel",
              alsoOn: ["tiktok"],
            },
          },
        ];
      },
    );

    await approveMarketingStrategy({
      projectId: "proj-1",
      workspaceId: "ws-1",
      strategyId: "ver-2",
      userId: "user-1",
    });

    // Still-scheduled primary Instagram reel was carried over to ver-2.
    expect(txMock.socialPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ id: "post-ig-primary", revision: 1 }],
        }),
        data: { marketingStrategyId: "ver-2", revision: { increment: 1 } },
      }),
    );
    // Already-published TikTok copy was NOT re-drafted on ver-2.
    expect(txMock.socialPost.createMany).not.toHaveBeenCalled();
  });
});
