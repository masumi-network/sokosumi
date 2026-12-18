import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  strategyFindFirst,
  strategyUpdateMany,
  strategyFileUpdateMany,
  socialPostFindMany,
  socialPostUpdateMany,
  scheduleFindMany,
  writeMarketingStrategyFiles,
  cusoDrive,
  hasLiveCmoMediaJob,
  kickCmoProduction,
  getCmoVideoSettings,
  requireCuso,
} = vi.hoisted(() => ({
  strategyFindFirst: vi.fn(),
  strategyUpdateMany: vi.fn(),
  strategyFileUpdateMany: vi.fn(),
  socialPostFindMany: vi.fn(),
  socialPostUpdateMany: vi.fn(),
  scheduleFindMany: vi.fn(),
  writeMarketingStrategyFiles: vi.fn(),
  cusoDrive: vi.fn(),
  hasLiveCmoMediaJob: vi.fn(),
  kickCmoProduction: vi.fn(),
  getCmoVideoSettings: vi.fn(),
  requireCuso: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => {
  const client = {
    marketingStrategy: {
      findFirst: strategyFindFirst,
      updateMany: strategyUpdateMany,
    },
    marketingStrategyFile: {
      updateMany: strategyFileUpdateMany,
    },
    socialPost: {
      findMany: socialPostFindMany,
      updateMany: socialPostUpdateMany,
    },
    socialPostThreadPart: { findMany: async () => [] },
    project: { findUnique: async () => null },
    sokoBotSchedule: {
      findMany: scheduleFindMany,
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(client),
    ),
  };
  return { default: client };
});
vi.mock("@/services/cmo-cuso.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-cuso.service")>()),
  requireCuso,
}));
vi.mock("@/services/cmo-presenter.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-presenter.service")
  >()),
  getCmoVideoSettings,
}));
vi.mock("@/services/cmo-media-maker.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-media-maker.service")
  >()),
  hasLiveCmoMediaJob,
}));
vi.mock("@/services/cmo-production.service", () => ({
  kickCmoProduction,
}));
vi.mock(
  "@/services/marketing-strategy-files.service",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/services/marketing-strategy-files.service")
    >()),
    writeMarketingStrategyFiles,
  }),
);
vi.mock("@/services/cuso-project-files.service", () => ({
  cusoDrive,
}));

import {
  regenerateCmoCalendarMedia,
  updateCmoPieceText,
} from "./cmo-strategy.service";

const cuso = {
  sokoBotId: "bot-1",
  projectId: "project-1",
  workspaceId: "ws-1",
  userId: "user-1",
  businessName: "Acme",
};

const POST_VID_1 = "11111111-1111-4111-8111-111111111111";
const POST_VID_2 = "22222222-2222-4222-8222-222222222222";
const POST_VID_3_CANCELED = "33333333-3333-4333-8333-333333333333";
const STRATEGY_UPDATED_AT = new Date("2026-11-01T09:00:00Z");

/**
 * Production-faithful plan: stored plan.calendar holds plan entry IDs and
 * NEVER stores socialPostId; materialized social posts live in SocialPost rows
 * with `planning` JSON referencing those plan entry IDs.
 */
const basePlan = {
  month: "2026-11",
  summary: "Test plan",
  goals: ["Grow"],
  pillars: [{ name: "Product", share: 100 }],
  channels: [{ channel: "instagram", cadence: "3 a week" }],
  previews: [],
  calendar: [
    {
      id: "art-1",
      date: "2026-11-10",
      channel: "seo",
      format: "article",
      title: "How rockets work",
      status: "draft" as const,
      draft: "Old article text",
      fileId: "file-art-1",
    },
    {
      id: "ad-1",
      date: "2026-11-11",
      channel: "google_ads",
      format: "search_ad",
      title: "Rocket search ad",
      status: "draft" as const,
      draft: "Search ad copy",
      searchAd: {
        finalUrl: "https://acme.io",
        keywords: ["rockets"],
        headlines: ["Buy Rockets", "Fast Rockets", "Safe Rockets"],
        descriptions: ["Ship payloads fast.", "Launch with Acme."],
      },
    },
    {
      id: "plan-vid-1",
      date: "2026-11-12",
      channel: "tiktok",
      format: "talking_video",
      title: "Launch demo",
      status: "idea" as const,
      script:
        "Hello founders, watch this launch and see how fast we ship payloads to orbit.",
    },
    {
      id: "plan-vid-2",
      date: "2026-11-12",
      channel: "instagram",
      format: "reel",
      title: "Launch demo on IG",
      status: "idea" as const,
      videoOf: "plan-vid-1",
    },
  ],
};

function makeSocialPosts(
  overrides: {
    vid1Status?: string;
    vid2Status?: string;
    vid1Regen?: number;
    includeCanceledSibling?: boolean;
  } = {},
) {
  const rows = [
    {
      id: POST_VID_1,
      projectId: "project-1",
      provider: "tiktok",
      text: "Watch this launch",
      firstComment: null,
      media: [],
      status: overrides.vid1Status ?? "SCHEDULED",
      lastError: null,
      revision: 3,
      scheduledAt: new Date("2026-11-12T10:00:00Z"),
      createdAt: new Date("2026-11-01T10:00:00Z"),
      planning: {
        id: "plan-vid-1",
        title: "Launch demo",
        format: "talking_video",
        script:
          "Hello founders, watch this launch and see how fast we ship payloads to orbit.",
        ...(overrides.vid1Regen !== undefined
          ? { mediaRegenVersion: overrides.vid1Regen }
          : {}),
      },
    },
    {
      id: POST_VID_2,
      projectId: "project-1",
      provider: "instagram",
      text: "Watch this launch on IG",
      firstComment: null,
      media: [],
      status: overrides.vid2Status ?? "SCHEDULED",
      lastError: null,
      revision: 4,
      scheduledAt: new Date("2026-11-12T10:00:00Z"),
      createdAt: new Date("2026-11-01T10:01:00Z"),
      planning: {
        id: "plan-vid-2",
        title: "Launch demo on IG",
        format: "reel",
        videoOf: "plan-vid-1",
      },
    },
  ];
  if (overrides.includeCanceledSibling) {
    rows.push({
      id: POST_VID_3_CANCELED,
      projectId: "project-1",
      provider: "youtube",
      text: "Paused YT copy",
      firstComment: null,
      media: [],
      status: "CANCELED",
      lastError: null,
      revision: 2,
      scheduledAt: new Date("2026-11-12T10:00:00Z"),
      createdAt: new Date("2026-11-01T10:02:00Z"),
      planning: {
        id: "plan-vid-3",
        title: "Paused YT copy",
        format: "short",
        videoOf: "plan-vid-1",
      },
    });
  }
  return rows;
}

beforeEach(() => {
  vi.clearAllMocks();
  requireCuso.mockResolvedValue(cuso);
  scheduleFindMany.mockResolvedValue([]);
  getCmoVideoSettings.mockResolvedValue({
    music: true,
    broll: true,
    defaultPresenter: null,
    defaultVoice: null,
  });
  strategyFindFirst.mockResolvedValue({
    id: "strategy-1",
    projectId: "project-1",
    approvedAt: STRATEGY_UPDATED_AT,
    updatedAt: STRATEGY_UPDATED_AT,
    plan: structuredClone(basePlan),
  });
  strategyUpdateMany.mockResolvedValue({ count: 1 });
  strategyFileUpdateMany.mockResolvedValue({ count: 1 });
  socialPostFindMany.mockImplementation(async () => makeSocialPosts());
  socialPostUpdateMany.mockResolvedValue({ count: 1 });
  writeMarketingStrategyFiles.mockResolvedValue(undefined);
  cusoDrive.mockResolvedValue({ workspaceId: "ws-1" });
  hasLiveCmoMediaJob.mockResolvedValue(false);
});

describe("updateCmoPieceText", () => {
  it("updates both strategy plan draft (with optimistic updatedAt check) and MarketingStrategyFile blob", async () => {
    const saved = await updateCmoPieceText({
      userId: "user-1",
      projectId: "project-1",
      entryId: "art-1",
      text: "# Updated article\n\nNew body.",
    });

    expect(saved).toBe("# Updated article\n\nNew body.");
    expect(strategyUpdateMany).toHaveBeenCalledWith({
      where: { id: "strategy-1", updatedAt: STRATEGY_UPDATED_AT },
      data: {
        plan: expect.objectContaining({
          calendar: expect.arrayContaining([
            expect.objectContaining({
              id: "art-1",
              draft: "# Updated article\n\nNew body.",
            }),
          ]),
        }),
      },
    });
    expect(writeMarketingStrategyFiles).toHaveBeenCalledWith({
      version: { id: "strategy-1" },
      drive: { workspaceId: "ws-1" },
      entries: [
        expect.objectContaining({
          id: "art-1",
          draft: "# Updated article\n\nNew body.",
        }),
      ],
    });
  });

  it("refuses concurrent strategy modifications with a conflict error", async () => {
    strategyUpdateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      updateCmoPieceText({
        userId: "user-1",
        projectId: "project-1",
        entryId: "art-1",
        text: "Updated",
      }),
    ).rejects.toThrow("The strategy just changed. Refresh and try again.");
    expect(writeMarketingStrategyFiles).not.toHaveBeenCalled();
  });

  it("refuses structured Google Ads pieces", async () => {
    await expect(
      updateCmoPieceText({
        userId: "user-1",
        projectId: "project-1",
        entryId: "ad-1",
        text: "Edited ad",
      }),
    ).rejects.toThrow(
      "Search ads are edited through Cuso so their headlines and keywords stay valid",
    );
    expect(strategyUpdateMany).not.toHaveBeenCalled();
  });

  it("refuses social posts", async () => {
    await expect(
      updateCmoPieceText({
        userId: "user-1",
        projectId: "project-1",
        entryId: "plan-vid-1",
        text: "Edited social post",
      }),
    ).rejects.toThrow("Social posts are edited through drafts");
    expect(strategyUpdateMany).not.toHaveBeenCalled();
  });
});

describe("regenerateCmoCalendarMedia", () => {
  it("resolves a SocialPost UUID, bumps mediaRegenVersion on SocialPost.planning across videoOf siblings, skips canceled siblings, and starts scoped production", async () => {
    const posts = makeSocialPosts({ includeCanceledSibling: true });
    socialPostFindMany
      .mockResolvedValueOnce(posts)
      .mockResolvedValueOnce(
        posts.filter((p) => p.id === POST_VID_1 || p.id === POST_VID_2),
      );

    const result = await regenerateCmoCalendarMedia({
      userId: "user-1",
      projectId: "project-1",
      entryId: POST_VID_2,
    });

    expect(result).toEqual({
      affectedEntryIds: [POST_VID_1, POST_VID_2],
      regenVersion: 1,
    });

    // Both active SocialPosts get mediaRegenVersion=1 on their planning JSON
    // and reset ONLY within DRAFT/NEEDS_APPROVAL/SCHEDULED + matching revision.
    expect(socialPostUpdateMany).toHaveBeenCalledTimes(2);
    expect(socialPostUpdateMany).toHaveBeenCalledWith({
      where: {
        id: POST_VID_1,
        projectId: "project-1",
        marketingStrategyId: "strategy-1",
        status: { in: ["DRAFT", "NEEDS_APPROVAL", "SCHEDULED"] },
        revision: 3,
      },
      data: expect.objectContaining({
        planning: expect.objectContaining({
          id: "plan-vid-1",
          mediaRegenVersion: 1,
        }),
        status: "DRAFT",
        media: [],
        scheduledByUserId: null,
        scheduledByCoworkerId: null,
        revision: { increment: 1 },
      }),
    });
    expect(socialPostUpdateMany).toHaveBeenCalledWith({
      where: {
        id: POST_VID_2,
        projectId: "project-1",
        marketingStrategyId: "strategy-1",
        status: { in: ["DRAFT", "NEEDS_APPROVAL", "SCHEDULED"] },
        revision: 4,
      },
      data: expect.objectContaining({
        planning: expect.objectContaining({
          id: "plan-vid-2",
          videoOf: "plan-vid-1",
          mediaRegenVersion: 1,
        }),
        status: "DRAFT",
        media: [],
      }),
    });
    // Canceled sibling is never touched or un-paused.
    expect(
      socialPostUpdateMany.mock.calls.some(
        ([arg]) => arg.where.id === POST_VID_3_CANCELED,
      ),
    ).toBe(false);

    expect(kickCmoProduction).toHaveBeenCalledWith("bot-1", {
      onlyForEntryIds: [POST_VID_1, POST_VID_2],
    });
  });

  it("leaves every post an agent remakes waiting for a person, never DRAFT (which production schedules)", async () => {
    const posts = makeSocialPosts({});
    socialPostFindMany
      .mockResolvedValueOnce(posts)
      .mockResolvedValueOnce(
        posts.filter((p) => p.id === POST_VID_1 || p.id === POST_VID_2),
      );

    await regenerateCmoCalendarMedia({
      userId: "user-1",
      projectId: "project-1",
      entryId: POST_VID_2,
      feedback: "Brighter product framing",
      agent: true,
    });

    expect(socialPostUpdateMany).toHaveBeenCalledTimes(2);
    for (const [call] of socialPostUpdateMany.mock.calls) {
      expect(call.data.status).toBe("NEEDS_APPROVAL");
      expect(call.data.media).toEqual([]);
    }
  });

  it("refuses when any affected post is PUBLISHED or PUBLISHING", async () => {
    const publishedPosts = makeSocialPosts({ vid1Status: "PUBLISHED" });
    socialPostFindMany
      .mockResolvedValueOnce(publishedPosts)
      .mockResolvedValueOnce(publishedPosts);

    await expect(
      regenerateCmoCalendarMedia({
        userId: "user-1",
        projectId: "project-1",
        entryId: POST_VID_2,
      }),
    ).rejects.toThrow("A post that already went out cannot remake its visual");
    expect(socialPostUpdateMany).not.toHaveBeenCalled();

    const publishingPosts = makeSocialPosts({ vid1Status: "PUBLISHING" });
    socialPostFindMany
      .mockResolvedValueOnce(publishingPosts)
      .mockResolvedValueOnce(publishingPosts);

    await expect(
      regenerateCmoCalendarMedia({
        userId: "user-1",
        projectId: "project-1",
        entryId: POST_VID_2,
      }),
    ).rejects.toThrow(
      "A post that is currently being published cannot remake its visual",
    );
    expect(socialPostUpdateMany).not.toHaveBeenCalled();
  });

  it("refuses a stale remake when another reviewer advanced the post", async () => {
    const posts = makeSocialPosts();
    socialPostFindMany.mockResolvedValueOnce(posts).mockResolvedValueOnce(
      posts.map((post) => ({
        ...post,
        revision: post.revision + 1,
        planning: { ...post.planning, mediaRegenVersion: 1 },
      })),
    );
    await expect(
      regenerateCmoCalendarMedia({
        userId: "user-1",
        projectId: "project-1",
        entryId: POST_VID_1,
      }),
    ).rejects.toThrow("This post changed");
    expect(socialPostUpdateMany).not.toHaveBeenCalled();
  });

  it("refuses when a live media job is already running", async () => {
    hasLiveCmoMediaJob.mockResolvedValueOnce(true);

    await expect(
      regenerateCmoCalendarMedia({
        userId: "user-1",
        projectId: "project-1",
        entryId: POST_VID_1,
      }),
    ).rejects.toThrow("A new visual is already being made for this piece");
    expect(socialPostUpdateMany).not.toHaveBeenCalled();
  });

  it("refuses after the 5-regeneration cap is reached", async () => {
    const cappedPosts = makeSocialPosts({ vid1Regen: 5 });
    socialPostFindMany.mockResolvedValueOnce(cappedPosts);

    await expect(
      regenerateCmoCalendarMedia({
        userId: "user-1",
        projectId: "project-1",
        entryId: POST_VID_1,
      }),
    ).rejects.toThrow(
      "This piece already reached the limit of 5 visual remakes",
    );
    expect(socialPostUpdateMany).not.toHaveBeenCalled();
  });

  it("stores optional owner remake feedback on planning JSON and clears it on a plain remake", async () => {
    const posts = makeSocialPosts();
    socialPostFindMany
      .mockResolvedValueOnce(posts)
      .mockResolvedValueOnce(posts);

    await regenerateCmoCalendarMedia({
      userId: "user-1",
      projectId: "project-1",
      entryId: POST_VID_1,
      feedback: "  Darker background, less text  ",
    });

    expect(socialPostUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: POST_VID_1 }),
        data: expect.objectContaining({
          planning: expect.objectContaining({
            mediaRegenVersion: 1,
            mediaRegenNote: "Darker background, less text",
          }),
        }),
      }),
    );

    socialPostUpdateMany.mockClear();
    const postsWithNote = makeSocialPosts({ vid1Regen: 1 }).map((post) => ({
      ...post,
      planning: {
        ...(post.planning as Record<string, unknown>),
        humanReview: {
          status: "approved",
          reviewerName: "Alexa",
          reviewedAt: "2026-11-01",
        },
        mediaRegenNote: "Old note",
      },
    }));
    socialPostFindMany
      .mockResolvedValueOnce(postsWithNote)
      .mockResolvedValueOnce(postsWithNote);

    await regenerateCmoCalendarMedia({
      userId: "user-1",
      projectId: "project-1",
      entryId: POST_VID_1,
    });

    const savedPlanning =
      socialPostUpdateMany.mock.calls[0]?.[0]?.data?.planning;
    expect(savedPlanning).toMatchObject({ mediaRegenVersion: 2 });
    expect(savedPlanning).not.toHaveProperty("mediaRegenNote");
    expect(savedPlanning).not.toHaveProperty("humanReview");
  });
});
