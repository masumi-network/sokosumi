import type { Prisma } from "@sokosumi/database";
import {
  SOCIAL_POST_MIN_SCHEDULE_LEAD_MS,
  SOCIAL_POST_TEXT_LIMITS,
} from "@sokosumi/utils";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as socialProviders from "@/config/social-providers";
import prisma from "@/lib/db/prisma";
import { expectCoreLogWhys } from "@/test/core-log";

const {
  projectFindFirstMock,
  projectReviewMock,
  memberFindFirstMock,
  workspaceFindUniqueOrThrowMock,
  socialConnectionFindFirstMock,
  socialAccountPostFindFirstMock,
  socialPostCreateMock,
  socialPostFindFirstMock,
  socialPostFindUniqueMock,
  prepareSocialPostMediaMock,
  socialPostFindManyMock,
  socialPostCountMock,
  socialPostUpdateManyMock,
  queueSlotFindManyMock,
  socialPostUpdateMock,
  transactionMock,
  queryRawMock,
  resolveXSubscriptionTypeMock,
  recordAdEventsMock,
} = vi.hoisted(() => ({
  projectFindFirstMock: vi.fn(),
  projectReviewMock: vi.fn(),
  memberFindFirstMock: vi.fn(),
  workspaceFindUniqueOrThrowMock: vi.fn(),
  socialConnectionFindFirstMock: vi.fn(),
  socialAccountPostFindFirstMock: vi.fn(),
  socialPostCreateMock: vi.fn(),
  socialPostFindFirstMock: vi.fn(),
  socialPostFindUniqueMock: vi.fn(),
  prepareSocialPostMediaMock: vi.fn(async (_scope, _provider, media) => media),
  socialPostFindManyMock: vi.fn(),
  socialPostCountMock: vi.fn(),
  socialPostUpdateManyMock: vi.fn(),
  queueSlotFindManyMock: vi.fn(),
  socialPostUpdateMock: vi.fn(),
  transactionMock: vi.fn(),
  queryRawMock: vi.fn(),
  resolveXSubscriptionTypeMock: vi.fn(),
  recordAdEventsMock: vi.fn(),
}));

vi.mock("@/services/social-studio-events.service", () => ({
  recordSocialStudioAdEvents: recordAdEventsMock,
}));

vi.mock("@/services/x-subscription-tier.service", () => ({
  resolveXSubscriptionType: resolveXSubscriptionTypeMock,
}));

vi.mock("@/services/social-post-media-preparation.service", () => ({
  prepareSocialPostMedia: prepareSocialPostMediaMock,
  requirePreparedSocialPostProvider: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: transactionMock,
    member: { findFirst: memberFindFirstMock },
    projectSocialQueueSlot: { findMany: queueSlotFindManyMock },
    workspace: {
      findUniqueOrThrow: workspaceFindUniqueOrThrowMock,
    },
    $queryRaw: queryRawMock,
    project: {
      findFirst: projectFindFirstMock,
      findUniqueOrThrow: projectReviewMock,
      findUnique: vi.fn(async () => ({ websiteUrl: "https://example.org" })),
    },
    projectSocialConnection: { findFirst: socialConnectionFindFirstMock },
    socialAccountPost: { findFirst: socialAccountPostFindFirstMock },
    socialPost: {
      findUnique: socialPostFindUniqueMock,
      create: socialPostCreateMock,
      findFirst: socialPostFindFirstMock,
      findMany: socialPostFindManyMock,
      count: socialPostCountMock,
      updateMany: socialPostUpdateManyMock,
      update: socialPostUpdateMock,
    },
  },
}));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const SOCIAL_CONNECTION_ID = "33333333-3333-4333-8333-333333333333";
const POST_ID = "44444444-4444-4444-8444-444444444444";
const USER_ID = "user_123";
const NOW = new Date("2026-09-15T10:00:00.000Z");
const FUTURE = new Date("2026-09-16T10:00:00.000Z");

const project = { workspace: { organization: null } };

const activeConnection = {
  project,
  id: SOCIAL_CONNECTION_ID,
  projectId: PROJECT_ID,
  provider: "x",
  externalAccountId: "1384455565187891201",
  externalHandle: "sokosumi",
  subscriptionType: null,
  status: "active",
};

const ORG_ID = "org_123";
const IMAGE_REF = {
  pathname: `drive/users/${USER_ID}/launch.png`,
  fileUrl: `https://store.public.blob.vercel-storage.com/drive/users/${USER_ID}/launch.png`,
  name: "launch.png",
  size: 240_000,
  mimeType: "image/png",
  kind: "image" as const,
};
const ORG_IMAGE_REF = {
  ...IMAGE_REF,
  pathname: `drive/organizations/${ORG_ID}/team photo.jpg`,
  fileUrl: `https://store.public.blob.vercel-storage.com/drive/organizations/${ORG_ID}/team%20photo.jpg`,
  name: "team photo.jpg",
  mimeType: "image/jpeg",
};
const GIF_REF = {
  ...IMAGE_REF,
  pathname: `drive/users/${USER_ID}/loop.gif`,
  fileUrl: `https://store.public.blob.vercel-storage.com/drive/users/${USER_ID}/loop.gif`,
  name: "loop.gif",
  mimeType: "image/gif",
  kind: "gif" as const,
};
const JPEG_REF = {
  ...IMAGE_REF,
  pathname: `drive/users/${USER_ID}/launch.jpg`,
  fileUrl: `https://store.public.blob.vercel-storage.com/drive/users/${USER_ID}/launch.jpg`,
  name: "launch.jpg",
  mimeType: "image/jpeg",
};
const VIDEO_REF = {
  ...IMAGE_REF,
  pathname: `drive/users/${USER_ID}/clip.mp4`,
  fileUrl: `https://store.public.blob.vercel-storage.com/drive/users/${USER_ID}/clip.mp4`,
  name: "clip.mp4",
  mimeType: "video/mp4",
  kind: "video" as const,
};

const draftPost = {
  project,
  id: POST_ID,
  createdAt: NOW,
  updatedAt: NOW,
  projectId: PROJECT_ID,
  workspaceId: WORKSPACE_ID,
  socialConnectionId: null,
  provider: "x",
  text: "Hello world",
  firstComment: null,
  media: [],
  threadParts: [],
  quotedPostId: null,
  quotedPost: null,
  needsAttentionReason: null,
  publishingThreadPartPosition: null,
  status: "DRAFT",
  scheduledAt: null,
  timezone: null,
  creatorUserId: USER_ID,
  creatorCoworkerId: null,
  creatorSokoBotId: null,
  scheduledByUserId: null,
  canceledAt: null,
  publishedAt: null,
  publishedExternalId: null,
  publishedUrl: null,
  lastError: null,
  attemptCount: 0,
  nextAttemptAt: null,
  leaseToken: null,
  leaseExpiresAt: null,
  lastAttemptAt: null,
  revision: 0,
  socialConnection: null,
  creatorUser: { id: USER_ID, name: "Ada Lovelace" },
  creatorCoworker: null,
  creatorSokoBot: null,
  attempts: [],
};

const scheduledPost = {
  ...draftPost,
  socialConnectionId: SOCIAL_CONNECTION_ID,
  status: "SCHEDULED",
  scheduledAt: FUTURE,
  timezone: "Europe/Zurich",
  scheduledByUserId: USER_ID,
  revision: 1,
  socialConnection: {
    id: SOCIAL_CONNECTION_ID,
    provider: "x",
    externalAccountId: "1384455565187891201",
    externalHandle: "sokosumi",
    status: "active",
  },
};

async function loadService() {
  return import("./social-posts.service");
}

describe("social posts service", () => {
  beforeAll(async () => {
    await loadService();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    resolveXSubscriptionTypeMock.mockImplementation(
      async (connection) => connection.subscriptionType ?? null,
    );
    transactionMock.mockImplementation(async (callback) =>
      callback({ ...prisma }),
    );
    queryRawMock.mockResolvedValue([{ id: PROJECT_ID }]);
    projectFindFirstMock.mockResolvedValue({ id: PROJECT_ID });
    projectReviewMock.mockResolvedValue({ cmoChannelReviews: null });
    workspaceFindUniqueOrThrowMock.mockResolvedValue({ organizationId: null });
    socialConnectionFindFirstMock.mockResolvedValue(activeConnection);
    socialPostFindManyMock.mockImplementation(async ({ where }) =>
      where.quotedPostId ? [] : [draftPost],
    );
    socialPostCountMock.mockResolvedValue(1);
    socialPostFindFirstMock.mockResolvedValue(draftPost);
    socialPostFindUniqueMock.mockResolvedValue(draftPost);
    socialPostCreateMock.mockResolvedValue(draftPost);
    socialPostUpdateManyMock.mockResolvedValue({ count: 1 });
  });

  it("records attached studio media after a successful draft save", async () => {
    const { createSocialPost } = await loadService();
    socialPostCreateMock.mockResolvedValue({
      ...draftPost,
      media: [IMAGE_REF],
    });
    await createSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      organizationId: null,
      text: "Launch",
      media: [IMAGE_REF],
    });
    expect(recordAdEventsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: POST_ID,
        type: "attached_to_post",
        media: [IMAGE_REF],
        threadParts: [],
      }),
    );
    expect(recordAdEventsMock.mock.invocationCallOrder[0]).toBeGreaterThan(
      socialPostCreateMock.mock.invocationCallOrder[0],
    );
  });

  it("does not record scheduling when the transaction rolls back", async () => {
    const { createSocialPost } = await loadService();
    transactionMock.mockRejectedValueOnce(new Error("transaction rolled back"));
    await expect(
      createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        organizationId: null,
        text: "Launch",
        media: [IMAGE_REF],
        scheduledAt: FUTURE,
        socialConnectionId: SOCIAL_CONNECTION_ID,
      }),
    ).rejects.toThrow("transaction rolled back");
    expect(recordAdEventsMock).not.toHaveBeenCalled();
  });

  it("writes the caption, planning and video under the same post revision", async () => {
    const { updateSocialPost } = await loadService();
    const planning = {
      id: "entry",
      title: "Shipping",
      format: "video",
      script: "Track a package with the number on your receipt.",
      hookLine: "Where is your order?",
      textAuthored: true,
    };
    const coAuthoredPlanning = vi.fn(() => planning);
    await updateSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      organizationId: null,
      postId: POST_ID,
      revision: 0,
      text: "Track your order.",
      coAuthoredPlanning,
      media: [VIDEO_REF],
    });
    expect(coAuthoredPlanning).toHaveBeenCalledWith("Track your order.");
    expect(socialPostUpdateManyMock).toHaveBeenCalledExactlyOnceWith({
      where: { id: POST_ID, revision: 0 },
      data: expect.objectContaining({
        text: "Track your order.",
        planning,
        media: expect.arrayContaining([
          expect.objectContaining({ pathname: VIDEO_REF.pathname }),
        ]),
        revision: { increment: 1 },
      }),
    });
  });

  it("records a schedule only after its transaction commits", async () => {
    const { createSocialPost } = await loadService();
    transactionMock.mockResolvedValueOnce({
      ...scheduledPost,
      media: [IMAGE_REF],
    });
    await createSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      organizationId: null,
      text: "Launch",
      media: [IMAGE_REF],
      scheduledAt: FUTURE,
      socialConnectionId: SOCIAL_CONNECTION_ID,
    });
    expect(recordAdEventsMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: "scheduled", media: [IMAGE_REF] }),
    );
    expect(recordAdEventsMock.mock.invocationCallOrder[0]).toBeGreaterThan(
      transactionMock.mock.invocationCallOrder[0],
    );
  });

  it("keeps an edit successful when its optional event comparison read fails", async () => {
    const { updateSocialPost } = await loadService();
    socialPostFindFirstMock.mockRejectedValueOnce(
      new Error("comparison unavailable"),
    );
    transactionMock.mockResolvedValueOnce({ ...draftPost, media: [IMAGE_REF] });
    await expect(
      updateSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        organizationId: null,
        postId: POST_ID,
        media: [IMAGE_REF],
        revision: 0,
      }),
    ).resolves.toMatchObject({ id: POST_ID });
    expect(recordAdEventsMock).not.toHaveBeenCalled();
  });

  it.each([
    [null, "strategy", "SCHEDULED"],
    [{ x: "always" }, "strategy", "NEEDS_APPROVAL"],
    [
      { x: new Date(FUTURE.getTime() + 1).toISOString() },
      "strategy",
      "NEEDS_APPROVAL",
    ],
    [{ x: FUTURE.toISOString() }, "strategy", "SCHEDULED"],
    [{ linkedin: "always" }, "strategy", "SCHEDULED"],
    [{ x: "always" }, null, "SCHEDULED"],
  ] as const)(
    "checks the locked Project's review rule %j for %s",
    async (cmoChannelReviews, marketingStrategyId, status) => {
      const { scheduleSocialPost } = await loadService();
      projectReviewMock.mockResolvedValue({ cmoChannelReviews });
      const post = {
        ...draftPost,
        marketingStrategyId,
        socialConnectionId: SOCIAL_CONNECTION_ID,
      };
      socialPostFindFirstMock.mockResolvedValue(post);
      socialPostFindUniqueMock.mockResolvedValue(post);
      await scheduleSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        postId: POST_ID,
        scheduledAt: FUTURE,
        revision: 0,
        socialConnectionId: SOCIAL_CONNECTION_ID,
      });
      expect(projectReviewMock).toHaveBeenCalledTimes(
        marketingStrategyId ? 1 : 0,
      );
      expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status, scheduledAt: FUTURE }),
        }),
      );
    },
  );

  it("does not count a draft awaiting approval as scheduled", async () => {
    const { scheduleSocialPost } = await loadService();
    transactionMock.mockResolvedValueOnce({
      ...scheduledPost,
      status: "NEEDS_APPROVAL",
    });
    await scheduleSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      scheduledAt: FUTURE,
      timezone: "UTC",
      revision: 0,
    });
    expect(recordAdEventsMock).not.toHaveBeenCalled();
  });

  it.each(["x", "instagram"] as const)(
    "prepares the original image before scheduling onto %s",
    async (provider) => {
      const padded = {
        ...JPEG_REF,
        pathname: JPEG_REF.pathname.replace("launch.jpg", "padded.jpg"),
        fileUrl: JPEG_REF.fileUrl.replace("launch.jpg", "padded.jpg"),
        transformation: {
          provider: "instagram" as const,
          code: "pad_4_5" as const,
          notice: "Instagram will pad this image to 4:5.",
          original: JPEG_REF,
        },
      };
      const storedMedia = provider === "x" ? padded : JPEG_REF;
      const preparedMedia = provider === "x" ? JPEG_REF : padded;
      const stored = {
        ...draftPost,
        provider: provider === "x" ? "instagram" : "x",
        media: [storedMedia],
        revision: 1,
      };
      socialPostFindUniqueMock.mockResolvedValue(stored);
      socialPostFindFirstMock.mockResolvedValue(stored);
      socialConnectionFindFirstMock.mockResolvedValue({
        ...activeConnection,
        provider,
      });
      prepareSocialPostMediaMock.mockResolvedValueOnce([preparedMedia]);
      const { scheduleSocialPost } = await loadService();
      await scheduleSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        postId: POST_ID,
        revision: 1,
        scheduledAt: FUTURE,
        socialConnectionId: SOCIAL_CONNECTION_ID,
      });
      expect(prepareSocialPostMediaMock).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: null }),
        provider,
        [storedMedia],
      );
      expect(
        prepareSocialPostMediaMock.mock.invocationCallOrder[0],
      ).toBeLessThan(transactionMock.mock.invocationCallOrder[0]);
      expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ media: [preparedMedia], provider }),
        }),
      );
    },
  );

  describe("queue uses the scheduling path", () => {
    beforeEach(() => {
      transactionMock.mockImplementation(
        (callback: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
          callback({ ...prisma }),
      );
      queueSlotFindManyMock.mockResolvedValue([
        {
          id: "slot-1",
          name: "Morning",
          weekday: 3,
          minutesFromMidnight: 9 * 60,
          timezone: "Europe/Zurich",
        },
      ]);
      socialPostFindManyMock.mockResolvedValue([]);
    });

    const queueInput = {
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      revision: 0,
      socialConnectionId: SOCIAL_CONNECTION_ID,
    };

    it.each(["closingAt", "closedAt"] as const)(
      "rejects queueing when the Project has %s",
      async (field) => {
        projectFindFirstMock.mockResolvedValue({
          id: PROJECT_ID,
          [field]: NOW,
        });
        const { queueSocialPost } = await import("./social-queue.service");

        await expect(queueSocialPost(queueInput)).rejects.toMatchObject({
          status: 409,
          message: expect.stringContaining("closing or closed Project"),
        });
        expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
      },
    );

    it.each(["DRAFT", "NEEDS_APPROVAL", "SCHEDULED", "FAILED", "MISSED"])(
      "queues %s with scheduling's approval and timezone rules",
      async (status) => {
        socialPostFindFirstMock.mockResolvedValue({ ...draftPost, status });
        const { queueSocialPost } = await import("./social-queue.service");
        await queueSocialPost(queueInput);
        expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
          where: { id: POST_ID, revision: 0 },
          data: expect.objectContaining({
            status:
              status === "NEEDS_APPROVAL" ? "NEEDS_APPROVAL" : "SCHEDULED",
            scheduledAt: new Date("2026-09-16T07:00:00Z"),
            timezone: "Europe/Zurich",
            socialConnectionId: SOCIAL_CONNECTION_ID,
            revision: { increment: 1 },
          }),
        });
      },
    );

    it.each(["DRAFT", "SCHEDULED", "FAILED", "MISSED"])(
      "queues a Coworker's %s post as Needs approval",
      async (status) => {
        socialPostFindFirstMock.mockResolvedValue({ ...draftPost, status });
        const { queueSocialPost } = await import("./social-queue.service");
        await queueSocialPost({ ...queueInput, coworkerId: "cow_123" });
        expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              status: "NEEDS_APPROVAL",
              scheduledByCoworkerId: "cow_123",
            }),
          }),
        );
      },
    );

    it.each(["disconnected", "needs_reconnect"])(
      "rejects an unhealthy %s connection",
      async (status) => {
        socialConnectionFindFirstMock.mockResolvedValue({
          ...activeConnection,
          status,
        });
        const { queueSocialPost } = await import("./social-queue.service");
        await expect(queueSocialPost(queueInput)).rejects.toMatchObject({
          status: 409,
        });
        expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
      },
    );

    it.each([
      { stored: null, refreshed: "Premium", accepted: true },
      { stored: "Premium", refreshed: "None", accepted: false },
    ])(
      "validates queued long X posts after refreshing $stored to $refreshed",
      async ({ stored, refreshed, accepted }) => {
        socialPostFindFirstMock.mockResolvedValue({
          ...draftPost,
          text: "x".repeat(5000),
        });
        socialConnectionFindFirstMock.mockResolvedValue({
          ...activeConnection,
          subscriptionType: stored,
        });
        resolveXSubscriptionTypeMock.mockResolvedValue(refreshed);
        const { queueSocialPost } = await import("./social-queue.service");

        const result = queueSocialPost(queueInput);

        if (accepted) {
          await result;
          expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
            where: { id: POST_ID, revision: 0 },
            data: expect.objectContaining({
              status: "SCHEDULED",
              scheduledAt: new Date("2026-09-16T07:00:00Z"),
              socialConnectionId: SOCIAL_CONNECTION_ID,
            }),
          });
        } else {
          await expect(result).rejects.toMatchObject({
            status: 400,
            message: "Text must be at most 280 characters for X",
          });
          expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
        }
      },
    );

    it("rejects stale revisions", async () => {
      const { queueSocialPost } = await import("./social-queue.service");
      await expect(
        queueSocialPost({ ...queueInput, revision: 42 }),
      ).rejects.toMatchObject({
        status: 409,
        cause: { kind: "social_post_revision_conflict" },
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    });

    it("enforces the destination network's media requirements", async () => {
      socialConnectionFindFirstMock.mockResolvedValue({
        ...activeConnection,
        provider: "instagram",
      });
      const { queueSocialPost } = await import("./social-queue.service");
      await expect(queueSocialPost(queueInput)).rejects.toMatchObject({
        status: 400,
        message: "Instagram requires at least one image or video",
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    });
  });

  describe("X quotes", () => {
    const TARGET_ID = "77777777-7777-4777-8777-777777777777";
    const quoteInput = {
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      organizationId: null,
      text: "Quote",
      socialConnectionId: SOCIAL_CONNECTION_ID,
      quotedPostId: TARGET_ID,
    };
    const target = {
      ...scheduledPost,
      id: TARGET_ID,
      text: "Original",
      media: [IMAGE_REF, JPEG_REF],
    };

    it("stores the quote on create and returns a preview with the first media item", async () => {
      socialPostFindFirstMock.mockResolvedValue(target);
      socialPostCreateMock.mockResolvedValue({
        ...draftPost,
        quotedPostId: TARGET_ID,
        quotedPost: target,
      });
      const { createSocialPost } = await loadService();
      const result = await createSocialPost({
        ...quoteInput,
        scheduledAt: new Date(FUTURE.getTime() + 60_000),
      });
      expect(socialPostCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            quotedPostId: TARGET_ID,
            status: "SCHEDULED",
          }),
        }),
      );
      expect(result).toMatchObject({
        quotedPostId: TARGET_ID,
        quotedPost: {
          id: TARGET_ID,
          text: "Original",
          media: [IMAGE_REF],
          account: {
            id: target.socialConnection.id,
            externalHandle: target.socialConnection.externalHandle,
            status: target.socialConnection.status,
            personalProfile: false,
          },
          scheduledAt: FUTURE,
        },
        canPublishNow: false,
      });
    });

    it("validates a quote's schedule on reschedule and approval", async () => {
      const post = {
        ...scheduledPost,
        status: "NEEDS_APPROVAL",
        quotedPostId: TARGET_ID,
        quotedPost: target,
      };
      socialPostFindFirstMock.mockImplementation(async ({ where }) =>
        where.id === TARGET_ID ? target : post,
      );
      const { scheduleSocialPost, approveSocialPost } = await loadService();
      await expect(
        scheduleSocialPost({
          ...quoteInput,
          postId: POST_ID,
          revision: 1,
          scheduledAt: FUTURE,
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining(FUTURE.toISOString()),
      });
      await expect(
        approveSocialPost({ ...quoteInput, postId: POST_ID, revision: 1 }),
      ).rejects.toMatchObject({ status: 400 });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    });

    it.each(["schedule", "edit"])(
      "moves quotes atomically through %s and preserves approval and timezone",
      async (path) => {
        const oldTime = new Date(FUTURE.getTime() - 120_000);
        const post = { ...scheduledPost, scheduledAt: oldTime };
        const dependent = {
          ...draftPost,
          id: TARGET_ID,
          status: "NEEDS_APPROVAL",
          timezone: "Europe/Berlin",
          scheduledAt: new Date(oldTime.getTime() + 60_000),
        };
        socialPostFindFirstMock.mockResolvedValue(post);
        socialPostFindManyMock.mockImplementation(async ({ where }) =>
          where.quotedPostId === POST_ID ? [dependent] : [],
        );
        const { scheduleSocialPost, updateSocialPost } = await loadService();
        const result = await (path === "schedule"
          ? scheduleSocialPost
          : updateSocialPost)({
          ...quoteInput,
          quotedPostId: undefined,
          postId: POST_ID,
          revision: 1,
          scheduledAt: FUTURE,
        });
        const movedTime = new Date(FUTURE.getTime() + 60_000);
        expect(result.movedQuotes).toEqual([
          { id: TARGET_ID, scheduledAt: movedTime },
        ]);
        const movedWrite = socialPostUpdateManyMock.mock.calls.find(
          ([input]) => input.where.id === TARGET_ID,
        )?.[0];
        expect(movedWrite?.data).toEqual({
          scheduledAt: movedTime,
          nextAttemptAt: null,
          revision: { increment: 1 },
        });
        expect(movedWrite?.data).not.toHaveProperty("status");
        expect(movedWrite?.data).not.toHaveProperty("timezone");
        expect(transactionMock).toHaveBeenCalledTimes(1);
      },
    );

    it("lets a failed quote remove its reference and clear the stored reason", async () => {
      const failed = {
        ...draftPost,
        status: "FAILED",
        quotedPostId: TARGET_ID,
        needsAttentionReason: "The quoted post was cancelled",
      };
      socialPostFindFirstMock
        .mockResolvedValueOnce(failed)
        .mockResolvedValueOnce({
          ...failed,
          quotedPostId: null,
          needsAttentionReason: null,
        });
      const { updateSocialPost } = await loadService();
      const result = await updateSocialPost({
        ...quoteInput,
        postId: POST_ID,
        revision: 0,
        quotedPostId: null,
      });
      expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            quotedPostId: null,
            needsAttentionReason: null,
            lastError: null,
          }),
        }),
      );
      expect(result.needsAttentionReason).toBeNull();
    });

    it("moves scheduledAt and timezone on a DRAFT post with no socialConnectionId without promoting to SCHEDULED", async () => {
      const movedAt = new Date(NOW.getTime() + 4 * 86_400_000);
      const unlinkedDraft = {
        ...draftPost,
        status: "DRAFT",
        quotedPostId: null,
        socialConnectionId: null,
        socialConnection: null,
        scheduledAt: FUTURE,
        timezone: "UTC",
      };
      const movedDraft = {
        ...unlinkedDraft,
        scheduledAt: movedAt,
        timezone: "Europe/Berlin",
        revision: 1,
      };
      socialPostFindFirstMock
        .mockResolvedValueOnce(unlinkedDraft)
        .mockResolvedValueOnce(movedDraft);
      socialPostFindManyMock.mockResolvedValueOnce([]);
      const { updateSocialPost } = await loadService();

      const result = await updateSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        organizationId: null,
        postId: POST_ID,
        revision: 0,
        scheduledAt: movedAt,
        timezone: "Europe/Berlin",
      });

      expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            scheduledAt: movedAt,
            timezone: "Europe/Berlin",
            revision: { increment: 1 },
          }),
        }),
      );
      const updateData = socialPostUpdateManyMock.mock.calls.at(-1)?.[0]
        ?.data as Record<string, unknown>;
      expect(updateData.status).toBeUndefined();
      expect(result.status).toBe("DRAFT");
      expect(result.socialConnection).toBeNull();
      expect(result.scheduledAt).toEqual(movedAt);
      expect(result.timezone).toBe("Europe/Berlin");
      expect(socialConnectionFindFirstMock).not.toHaveBeenCalled();
      expect(recordAdEventsMock).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "scheduled" }),
      );
    });

    it("refuses moving a DRAFT post when allowedQuoteStatuses excludes a dependent SCHEDULED quote", async () => {
      const movedAt = new Date(NOW.getTime() + 4 * 86_400_000);
      const unlinkedDraft = {
        ...draftPost,
        status: "DRAFT",
        quotedPostId: null,
        socialConnectionId: null,
        socialConnection: null,
        scheduledAt: FUTURE,
        timezone: "UTC",
      };
      socialPostFindFirstMock.mockResolvedValueOnce(unlinkedDraft);
      socialPostFindManyMock.mockResolvedValueOnce([
        {
          id: "00000000-0000-4000-8000-000000000099",
          status: "SCHEDULED",
          scheduledAt: new Date(FUTURE.getTime() + 3_600_000),
        },
      ]);
      const { updateSocialPost } = await loadService();

      await expect(
        updateSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          organizationId: null,
          postId: POST_ID,
          revision: 0,
          scheduledAt: movedAt,
          allowedQuoteStatuses: new Set(["DRAFT", "NEEDS_APPROVAL"]),
        }),
      ).rejects.toThrow(/schedule_social_post/);
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    });

    it.each(["cancel", "reject", "draft"])(
      "flags quoting posts when the target is moved to %s",
      async (action) => {
        socialPostFindFirstMock.mockResolvedValue({
          ...scheduledPost,
          status: action === "cancel" ? "SCHEDULED" : "NEEDS_APPROVAL",
          scheduledAt: NOW,
        });
        socialPostFindManyMock.mockResolvedValue([
          { id: TARGET_ID, status: "SCHEDULED" },
        ]);
        const { cancelSocialPost, rejectSocialPost, approveSocialPost } =
          await loadService();
        const perform =
          action === "cancel"
            ? cancelSocialPost
            : action === "reject"
              ? rejectSocialPost
              : approveSocialPost;
        await perform({ ...quoteInput, postId: POST_ID, revision: 1 });
        expect(socialPostUpdateManyMock).toHaveBeenLastCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ quotedPostId: POST_ID }),
            data: expect.objectContaining({
              status: "FAILED",
              needsAttentionReason: "The quoted post was cancelled",
              leaseToken: null,
            }),
          }),
        );
      },
    );

    it("duplicates the reference and preserves coworker approval", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...draftPost,
        status: "PUBLISHED",
        quotedPostId: TARGET_ID,
        quotedPost: target,
      });
      const { duplicateSocialPost } = await loadService();
      await duplicateSocialPost({
        ...quoteInput,
        postId: POST_ID,
        coworkerId: "cow_123",
      });
      expect(socialPostCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            quotedPostId: TARGET_ID,
            status: "NEEDS_APPROVAL",
          }),
        }),
      );
      expect(socialPostCreateMock.mock.calls[0][0].data).not.toHaveProperty(
        "scheduledAt",
      );
    });

    it("allows retry after the quoted post recovers without allowing cancellation to auto-resume", async () => {
      const failedQuote = {
        ...scheduledPost,
        status: "FAILED",
        quotedPostId: TARGET_ID,
        quotedPost: {
          ...target,
          status: "PUBLISHED",
          publishedExternalId: "1906",
        },
        needsAttentionReason: "The post it quotes failed to publish",
      };
      socialPostFindFirstMock.mockResolvedValue(failedQuote);
      const { getSocialPost } = await loadService();
      expect(
        await getSocialPost({ ...quoteInput, postId: POST_ID }),
      ).toMatchObject({ canEdit: true, canPublishNow: true });
      socialPostFindFirstMock.mockResolvedValue({
        ...failedQuote,
        needsAttentionReason: "The quoted post was cancelled",
      });
      expect(
        await getSocialPost({ ...quoteInput, postId: POST_ID }),
      ).toMatchObject({ canPublishNow: false });
    });

    it("lists searchable X quote candidates newest first with cursor pagination", async () => {
      const { listSocialPosts } = await loadService();
      await listSocialPosts({
        ...quoteInput,
        quoteCandidates: true,
        excludePostId: POST_ID,
        search: "Launch",
        cursor: TARGET_ID,
        limit: 5,
      });
      const where = {
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        provider: "x",
        status: { in: ["SCHEDULED", "NEEDS_APPROVAL", "PUBLISHED"] },
        id: { not: POST_ID },
        text: { contains: "Launch", mode: "insensitive" },
      };
      expect(socialPostFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          cursor: { id: TARGET_ID },
          skip: 1,
          take: 6,
        }),
      );
      expect(socialPostCountMock).toHaveBeenCalledWith({ where });
    });
  });

  describe("X thread parts", () => {
    const input = {
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      organizationId: null,
      text: "Main post",
      socialConnectionId: SOCIAL_CONNECTION_ID,
    };
    const parts = [
      {
        id: "55555555-5555-4555-8555-555555555555",
        postId: POST_ID,
        position: 2,
        text: "Second",
        media: [IMAGE_REF],
        externalPostId: null,
        publishedAt: null,
        error: null,
      },
      {
        id: "66666666-6666-4666-8666-666666666666",
        postId: POST_ID,
        position: 3,
        text: "Third",
        media: [],
        externalPostId: null,
        publishedAt: null,
        error: null,
      },
    ];

    it("stores ordered parts with the same attachment shape on an approval draft", async () => {
      const { createSocialPost } = await loadService();
      await createSocialPost({
        ...input,
        coworkerId: "cow_123",
        threadParts: [
          { text: " Second ", media: [IMAGE_REF] },
          { text: "Third" },
        ],
      });
      expect(socialPostCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "NEEDS_APPROVAL",
            threadParts: {
              create: [
                { position: 2, text: "Second", media: [IMAGE_REF] },
                { position: 3, text: "Third", media: [] },
              ],
            },
          }),
        }),
      );
    });

    it.each([
      { text: "   ", media: [] },
      { text: "x".repeat(SOCIAL_POST_TEXT_LIMITS.x + 1) },
    ])("rejects an empty or over-limit part %j", async (part) => {
      const { createSocialPost } = await loadService();
      await expect(
        createSocialPost({ ...input, threadParts: [part] }),
      ).rejects.toMatchObject({ status: 400 });
      expect(socialPostCreateMock).not.toHaveBeenCalled();
    });

    it("accepts media-only parts and the main text limit at its boundary", async () => {
      const { createSocialPost } = await loadService();
      await createSocialPost({
        ...input,
        threadParts: [
          { text: "", media: [IMAGE_REF] },
          { text: "x".repeat(SOCIAL_POST_TEXT_LIMITS.x) },
        ],
      });
      expect(socialPostCreateMock).toHaveBeenCalled();
    });

    it("allows a long part for a Premium account", async () => {
      socialConnectionFindFirstMock.mockResolvedValue({
        ...activeConnection,
        subscriptionType: "Premium",
      });
      const text = "x".repeat(5000);
      const { createSocialPost } = await loadService();
      await createSocialPost({ ...input, threadParts: [{ text }] });
      expect(socialPostCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            threadParts: { create: [{ position: 2, text, media: [] }] },
          }),
        }),
      );
    });

    it("rejects a part over 280 weighted characters without Premium", async () => {
      const { createSocialPost } = await loadService();
      await expect(
        createSocialPost({
          ...input,
          threadParts: [{ text: "界".repeat(141) }],
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: "Text must be at most 280 characters for X",
      });
      expect(socialPostCreateMock).not.toHaveBeenCalled();
    });

    // Coming-soon providers are rejected earlier by the provider gate.
    it.each(["linkedin", "youtube"])(
      "rejects a thread targeting %s with 400",
      async (provider) => {
        socialConnectionFindFirstMock.mockResolvedValue({
          ...activeConnection,
          provider,
        });
        const { createSocialPost } = await loadService();
        await expect(
          createSocialPost({ ...input, threadParts: [{ text: "Second" }] }),
        ).rejects.toMatchObject({
          status: 400,
          message: "Thread parts are only supported for X accounts",
        });
      },
    );

    it("allows at most 25 total parts", async () => {
      const { createSocialPost } = await loadService();
      await createSocialPost({
        ...input,
        threadParts: Array.from({ length: 24 }, () => ({ text: "Part" })),
      });
      await expect(
        createSocialPost({
          ...input,
          threadParts: Array.from({ length: 25 }, () => ({ text: "Part" })),
        }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it("rejects attachments outside the workspace and invalid per-part media combinations", async () => {
      const { createSocialPost } = await loadService();
      await expect(
        createSocialPost({
          ...input,
          threadParts: [{ text: "Second", media: [ORG_IMAGE_REF] }],
        }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        createSocialPost({
          ...input,
          threadParts: [{ text: "Second", media: [IMAGE_REF, VIDEO_REF] }],
        }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it.each(["edit", "schedule"])(
      "updates only untagged stored reply text during %s when parts are omitted",
      async (operation) => {
        const post = {
          ...scheduledPost,
          status: "DRAFT",
          marketingStrategyId: "version-1",
          threadParts: [
            parts[0],
            {
              ...parts[1],
              text: "https://example.org/book?utm_source=linkedin&utm_medium=social&utm_campaign=cmo-2026-11",
            },
          ],
        };
        socialPostFindFirstMock.mockResolvedValue(post);
        socialPostUpdateMock.mockResolvedValue(post);
        const { updateSocialPost, scheduleSocialPost } = await loadService();
        const target = { ...input, postId: POST_ID, revision: 1 };
        if (operation === "edit") await updateSocialPost(target);
        else await scheduleSocialPost({ ...target, scheduledAt: FUTURE });
        expect(socialPostUpdateMock).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ id: POST_ID }),
            data: {
              threadParts: {
                update: [
                  {
                    where: { id: parts[1]!.id },
                    data: {
                      text: `https://example.org/book?utm_source=x&utm_medium=social&utm_campaign=cmo-2026-11&utm_content=post_${POST_ID}_thread2_1`,
                    },
                  },
                ],
              },
            },
          }),
        );
      },
    );

    it("replaces a scheduled thread's parts under the existing revision transaction", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...scheduledPost,
        threadParts: parts,
      });
      socialPostUpdateMock.mockResolvedValue({
        ...scheduledPost,
        threadParts: [],
      });
      const { updateSocialPost } = await loadService();
      const result = await updateSocialPost({
        ...input,
        postId: POST_ID,
        revision: 1,
        threadParts: [],
      });
      expect(socialPostUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { threadParts: { deleteMany: {}, create: [] } },
        }),
      );
      expect(result.threadParts).toEqual([]);
      expect(transactionMock).toHaveBeenCalled();
    });

    it.each(["SCHEDULED", "FAILED", "PUBLISHED"])(
      "blocks edits to a started thread in %s",
      async (status) => {
        socialPostFindFirstMock.mockResolvedValue({
          ...scheduledPost,
          status,
          publishedExternalId: "1907",
          threadParts: parts,
        });
        const { updateSocialPost } = await loadService();
        await expect(
          updateSocialPost({
            ...input,
            postId: POST_ID,
            revision: 1,
            threadParts: [{ text: "Replacement" }],
          }),
        ).rejects.toMatchObject({
          status: 409,
          message: "A thread cannot be edited after publishing has started",
        });
      },
    );

    it("rejects changing a draft's or scheduled thread's provider", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...scheduledPost,
        threadParts: parts,
      });
      socialConnectionFindFirstMock.mockResolvedValue({
        ...activeConnection,
        provider: "linkedin",
      });
      const { updateSocialPost, scheduleSocialPost } = await loadService();
      await expect(
        updateSocialPost({ ...input, postId: POST_ID, revision: 1 }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        scheduleSocialPost({
          ...input,
          postId: POST_ID,
          revision: 1,
          scheduledAt: FUTURE,
        }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it("keeps a partial retry on the original account", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...scheduledPost,
        status: "FAILED",
        publishedExternalId: "1907",
        threadParts: parts,
      });
      const { scheduleSocialPost } = await loadService();
      await expect(
        scheduleSocialPost({
          ...input,
          postId: POST_ID,
          revision: 1,
          socialConnectionId: "another-account",
          scheduledAt: FUTURE,
        }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it("reschedules a partial thread without re-checking parts already on X", async () => {
      const long = "界".repeat(141);
      socialPostFindFirstMock.mockResolvedValue({
        ...scheduledPost,
        text: long,
        status: "FAILED",
        marketingStrategyId: "strategy",
        planning: { format: "image" },
        publishedExternalId: "1907",
        threadParts: [
          { ...parts[0], text: long, externalPostId: "1908" },
          parts[1],
        ],
      });
      const { scheduleSocialPost } = await loadService();
      await expect(
        scheduleSocialPost({
          ...input,
          postId: POST_ID,
          revision: 1,
          scheduledAt: FUTURE,
        }),
      ).resolves.toMatchObject({ partiallyPublished: true });

      socialPostFindFirstMock.mockResolvedValue({
        ...scheduledPost,
        status: "FAILED",
        publishedExternalId: "1907",
        threadParts: [parts[0], { ...parts[1], text: long }],
      });
      await expect(
        scheduleSocialPost({
          ...input,
          postId: POST_ID,
          revision: 1,
          scheduledAt: FUTURE,
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: "Text must be at most 280 characters for X",
      });
    });

    it("returns durable results and progress without allowing edits", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...scheduledPost,
        status: "FAILED",
        marketingStrategyId: "strategy",
        planning: { format: "image" },
        publishedExternalId: "1907",
        threadParts: [{ ...parts[0], error: "Thread part 2 failed" }, parts[1]],
      });
      const { getSocialPost } = await loadService();
      expect(await getSocialPost({ ...input, postId: POST_ID })).toMatchObject({
        threadParts: [
          { position: 2, media: [IMAGE_REF], error: "Thread part 2 failed" },
          { position: 3 },
        ],
        threadPartCount: 3,
        publishedThreadPartCount: 1,
        failedThreadPartPosition: 2,
        partiallyPublished: true,
        canEdit: false,
        canPublishNow: true,
        canSchedule: true,
      });
    });

    it("duplicates parts without any results and requires approval for a coworker", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...scheduledPost,
        status: "FAILED",
        publishedExternalId: "1907",
        threadParts: [
          {
            ...parts[0],
            externalPostId: "1908",
            publishedAt: NOW,
            error: null,
          },
          { ...parts[1], error: "Rejected" },
        ],
      });
      const { duplicateSocialPost } = await loadService();
      await duplicateSocialPost({
        ...input,
        postId: POST_ID,
        coworkerId: "cow_123",
      });
      expect(socialPostCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "NEEDS_APPROVAL",
            threadParts: {
              create: [
                { position: 2, text: "Second", media: [IMAGE_REF] },
                { position: 3, text: "Third", media: [] },
              ],
            },
          }),
        }),
      );
    });

    it("clears only the in-flight marker after confirmation, preserving confirmed ids", async () => {
      const { resumeSocialPostThread } = await loadService();
      const failed = {
        ...scheduledPost,
        status: "FAILED",
        publishedExternalId: "head-id",
        threadParts: parts,
        publishingThreadPartPosition: 2,
      };
      socialPostFindFirstMock.mockResolvedValueOnce(failed).mockResolvedValue({
        ...failed,
        publishingThreadPartPosition: null,
        revision: 2,
      });
      const result = await resumeSocialPostThread({
        ...input,
        postId: POST_ID,
        revision: 1,
        confirmedNotPosted: true,
      });
      expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
        where: { id: POST_ID, revision: 1 },
        data: {
          publishingThreadPartPosition: null,
          revision: { increment: 1 },
        },
      });
      expect(result).toMatchObject({
        publishingThreadPartPosition: null,
        publishedExternalId: "head-id",
        threadPartCount: 3,
        canPublishNow: true,
        revision: 2,
      });
    });

    it.each([
      { status: "PUBLISHING", publishingThreadPartPosition: 2 },
      { status: "FAILED", publishingThreadPartPosition: null },
      {
        status: "FAILED",
        publishingThreadPartPosition: 2,
        leaseExpiresAt: FUTURE,
      },
      { status: "FAILED", publishingThreadPartPosition: 2, revision: 9 },
      {
        status: "FAILED",
        publishingThreadPartPosition: 2,
        provider: "linkedin",
      },
      { status: "FAILED", publishingThreadPartPosition: 2, threadParts: [] },
    ])("refuses unsafe or stale resume: %j", async (overrides) => {
      const { resumeSocialPostThread } = await loadService();
      socialPostFindFirstMock.mockResolvedValue({
        ...scheduledPost,
        threadParts: parts,
        ...overrides,
      });
      await expect(
        resumeSocialPostThread({
          ...input,
          postId: POST_ID,
          revision: 1,
          confirmedNotPosted: true,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    });

    it("exposes an unconfirmed part's error and blocks edits and rescheduling", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...scheduledPost,
        status: "FAILED",
        publishedExternalId: "1907",
        threadParts: parts,
        publishingThreadPartPosition: 2,
        lastError: "Thread part 2 failed: Check X before retrying",
      });
      const { getSocialPost, scheduleSocialPost } = await loadService();
      const result = await getSocialPost({ ...input, postId: POST_ID });
      expect(result).toMatchObject({
        failedThreadPartPosition: 2,
        partiallyPublished: true,
        canEdit: false,
        canSchedule: false,
        canPublishNow: false,
      });
      expect(result.threadParts[0].error).toBe(
        "Thread part 2 failed: Check X before retrying",
      );
      await expect(
        scheduleSocialPost({
          ...input,
          postId: POST_ID,
          revision: 1,
          scheduledAt: FUTURE,
        }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it("preserves parts through scheduling and approval", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...scheduledPost,
        status: "NEEDS_APPROVAL",
        threadParts: parts,
      });
      const { scheduleSocialPost, approveSocialPost } = await loadService();
      const scheduled = await scheduleSocialPost({
        ...input,
        postId: POST_ID,
        revision: 1,
        scheduledAt: FUTURE,
      });
      const approved = await approveSocialPost({
        ...input,
        postId: POST_ID,
        revision: 1,
      });
      expect(scheduled.threadParts).toHaveLength(2);
      expect(approved.threadParts).toHaveLength(2);
      expect(socialPostUpdateManyMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "SCHEDULED" }),
        }),
      );
    });
  });

  it.each([
    ["Basic", true],
    ["Premium", true],
    ["PremiumPlus", true],
    ["None", false],
    [null, false],
  ])(
    "validates long X drafts for tier %s",
    async (subscriptionType, accepted) => {
      socialConnectionFindFirstMock.mockResolvedValue({
        ...activeConnection,
        subscriptionType,
      });
      const { createSocialPost } = await loadService();
      const result = createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        organizationId: null,
        socialConnectionId: SOCIAL_CONNECTION_ID,
        text: "x".repeat(5000),
      });
      if (accepted) {
        await result;
        expect(socialPostCreateMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ text: "x".repeat(5000) }),
          }),
        );
      } else {
        await expect(result).rejects.toMatchObject({
          message: "Text must be at most 280 characters for X",
        });
        expect(socialPostCreateMock).not.toHaveBeenCalled();
      }
    },
  );

  it("rejects X text above the Premium limit with the formatted limit", async () => {
    socialConnectionFindFirstMock.mockResolvedValue({
      ...activeConnection,
      subscriptionType: "Premium",
    });
    const { createSocialPost } = await loadService();
    await expect(
      createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        organizationId: null,
        socialConnectionId: SOCIAL_CONNECTION_ID,
        text: "x".repeat(25_001),
      }),
    ).rejects.toMatchObject({
      message: "Text must be at most 25,000 characters for X",
    });
  });

  it("allows 300 raw characters when a URL puts the weighted length below 280", async () => {
    const text = `${"x".repeat(220)} https://example.com/${"p".repeat(59)}`;
    expect(text.length).toBe(300);
    const { createSocialPost } = await loadService();
    await createSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      organizationId: null,
      socialConnectionId: SOCIAL_CONNECTION_ID,
      text,
      firstComment: text,
    });
    expect(socialPostCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ text, firstComment: text }),
      }),
    );
  });

  it.each([
    ["Premium", null],
    ["None", "Text must be at most 280 characters for X"],
  ])(
    "holds a Soko Bot's 300-character post for approval on a %s X account or names the limit",
    async (subscriptionType, message) => {
      resolveXSubscriptionTypeMock.mockResolvedValue(subscriptionType);
      const { createSocialPost } = await loadService();
      const result = createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        organizationId: null,
        sokoBotId: "55555555-5555-4555-8555-555555555555",
        socialConnectionId: SOCIAL_CONNECTION_ID,
        text: "x".repeat(300),
      });
      if (message) {
        await expect(result).rejects.toMatchObject({ status: 400, message });
        expect(socialPostCreateMock).not.toHaveBeenCalled();
        return;
      }
      await result;
      expect(socialPostCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            text: "x".repeat(300),
            status: "NEEDS_APPROVAL",
          }),
        }),
      );
    },
  );

  it("allows long first comments for a freshly upgraded Basic account", async () => {
    resolveXSubscriptionTypeMock.mockResolvedValue("Basic");
    const { createSocialPost } = await loadService();
    await createSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      organizationId: null,
      socialConnectionId: SOCIAL_CONNECTION_ID,
      text: "Hello",
      firstComment: "x".repeat(5000),
    });
    expect(socialPostCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ firstComment: "x".repeat(5000) }),
      }),
    );
  });

  it.each(["create", "update", "schedule", "duplicate"] as const)(
    "validates %s against a refreshed downgrade",
    async (action) => {
      const connection = { ...activeConnection, subscriptionType: "Premium" };
      const postWithConnection = {
        ...draftPost,
        text: "x".repeat(5000),
        status: action === "duplicate" ? "PUBLISHED" : "DRAFT",
        socialConnectionId: SOCIAL_CONNECTION_ID,
        socialConnection: connection,
      };
      socialConnectionFindFirstMock.mockResolvedValue(connection);
      socialPostFindFirstMock.mockResolvedValue(postWithConnection);
      socialPostFindUniqueMock.mockResolvedValue(postWithConnection);
      resolveXSubscriptionTypeMock.mockResolvedValue("None");
      const service = await loadService();
      const scope = {
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        organizationId: null,
        postId: POST_ID,
        revision: 0,
      };
      const result =
        action === "create"
          ? service.createSocialPost({
              ...scope,
              socialConnectionId: SOCIAL_CONNECTION_ID,
              text: "x".repeat(5000),
            })
          : action === "update"
            ? service.updateSocialPost({
                ...scope,
                firstComment: "Only editing the comment",
              })
            : action === "schedule"
              ? service.scheduleSocialPost({ ...scope, scheduledAt: FUTURE })
              : service.duplicateSocialPost(scope);
      await expect(result).rejects.toMatchObject({
        message: "Text must be at most 280 characters for X",
      });
      expect(resolveXSubscriptionTypeMock).toHaveBeenCalledWith(
        expect.objectContaining({
          id: SOCIAL_CONNECTION_ID,
          subscriptionType: "Premium",
        }),
      );
      expect(socialPostCreateMock).not.toHaveBeenCalled();
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    },
  );

  it.each(["create", "update", "schedule", "queue"] as const)(
    "resolves X subscription tier before opening the Serializable transaction for %s",
    async (action) => {
      const order: string[] = [];
      const connection = { ...activeConnection, subscriptionType: "None" };
      const postWithConnection = {
        ...draftPost,
        socialConnectionId: SOCIAL_CONNECTION_ID,
        socialConnection: connection,
      };
      socialConnectionFindFirstMock.mockResolvedValue(connection);
      socialPostFindFirstMock.mockResolvedValue(postWithConnection);
      socialPostFindUniqueMock.mockResolvedValue(postWithConnection);
      queueSlotFindManyMock.mockResolvedValue([
        {
          id: "slot-1",
          projectId: PROJECT_ID,
          name: "Morning",
          weekday: 3,
          minutesFromMidnight: 540,
          timezone: "UTC",
        },
      ]);
      resolveXSubscriptionTypeMock.mockImplementation(async () => {
        order.push("resolveX");
        expect(transactionMock).not.toHaveBeenCalled();
        return "Premium";
      });
      transactionMock.mockImplementation(async (callback) => {
        order.push("txStart");
        return callback({ ...prisma });
      });

      const service = await loadService();
      const scope = {
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        organizationId: null,
        postId: POST_ID,
        revision: 0,
      };
      if (action === "create") {
        await service.createSocialPost({
          ...scope,
          socialConnectionId: SOCIAL_CONNECTION_ID,
          scheduledAt: FUTURE,
          text: "x".repeat(500),
        });
      } else if (action === "update") {
        await service.updateSocialPost({
          ...scope,
          text: "x".repeat(500),
        });
      } else if (action === "schedule") {
        await service.scheduleSocialPost({
          ...scope,
          scheduledAt: FUTURE,
        });
      } else {
        const { queueSocialPost } = await import("./social-queue.service");
        await queueSocialPost({
          ...scope,
          socialConnectionId: SOCIAL_CONNECTION_ID,
        });
      }

      expect(order).toEqual(["resolveX", "txStart"]);
      expect(resolveXSubscriptionTypeMock).toHaveBeenCalledTimes(1);
    },
  );

  it("does not call resolveXSubscriptionType during approveSocialPost or prepareSocialPostMutationMedia", async () => {
    const connection = { ...activeConnection, subscriptionType: "Premium" };
    const pendingApproval = {
      ...scheduledPost,
      status: "NEEDS_APPROVAL",
      socialConnection: connection,
    };
    socialConnectionFindFirstMock.mockResolvedValue(connection);
    socialPostFindFirstMock.mockResolvedValue(pendingApproval);
    socialPostFindUniqueMock.mockResolvedValue(pendingApproval);
    const service = await loadService();

    await service.prepareSocialPostMutationMedia({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      organizationId: null,
      postId: POST_ID,
      socialConnectionId: SOCIAL_CONNECTION_ID,
      media: [IMAGE_REF],
    });
    await service.approveSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      revision: 1,
    });

    expect(resolveXSubscriptionTypeMock).not.toHaveBeenCalled();
  });

  it("reuses a shared prefetchedXSubscriptions map across batch scheduleSocialPost calls", async () => {
    const connection = { ...activeConnection, subscriptionType: "None" };
    const postWithConnection = {
      ...draftPost,
      socialConnectionId: SOCIAL_CONNECTION_ID,
      socialConnection: connection,
    };
    socialConnectionFindFirstMock.mockResolvedValue(connection);
    socialPostFindFirstMock.mockResolvedValue(postWithConnection);
    socialPostFindUniqueMock.mockResolvedValue(postWithConnection);
    resolveXSubscriptionTypeMock.mockResolvedValue("Premium");
    const service = await loadService();
    const sharedCache = new Map<string, string | null>();

    for (let i = 0; i < 3; i += 1) {
      await service.scheduleSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        postId: POST_ID,
        socialConnectionId: SOCIAL_CONNECTION_ID,
        scheduledAt: FUTURE,
        revision: 0,
        prefetchedXSubscriptions: sharedCache,
      });
    }

    expect(resolveXSubscriptionTypeMock).toHaveBeenCalledTimes(1);
    expect(sharedCache.get(SOCIAL_CONNECTION_ID)).toBe("Premium");
  });

  it("does not prefetch X subscriptions across workspaces when the project is missing or outside workspaceId", async () => {
    projectFindFirstMock.mockResolvedValue(null);
    socialConnectionFindFirstMock.mockResolvedValue({
      ...activeConnection,
      subscriptionType: "None",
    });
    const service = await loadService();

    await expect(
      service.createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: "other-workspace",
        userId: USER_ID,
        organizationId: null,
        socialConnectionId: SOCIAL_CONNECTION_ID,
        text: "Hello world",
      }),
    ).rejects.toThrow();

    expect(resolveXSubscriptionTypeMock).not.toHaveBeenCalled();
    expect(socialConnectionFindFirstMock).not.toHaveBeenCalled();
  });

  it("scopes X subscription prefetch connection lookup by project workspaceId", async () => {
    const connection = { ...activeConnection, subscriptionType: "None" };
    const postWithConnection = {
      ...draftPost,
      socialConnectionId: SOCIAL_CONNECTION_ID,
      socialConnection: connection,
    };
    socialConnectionFindFirstMock.mockResolvedValue(connection);
    socialPostFindFirstMock.mockResolvedValue(postWithConnection);
    socialPostFindUniqueMock.mockResolvedValue(postWithConnection);
    resolveXSubscriptionTypeMock.mockResolvedValue("Premium");
    const service = await loadService();

    await service.scheduleSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      socialConnectionId: SOCIAL_CONNECTION_ID,
      scheduledAt: FUTURE,
      revision: 0,
    });

    expect(socialConnectionFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: SOCIAL_CONNECTION_ID,
          projectId: PROJECT_ID,
          project: { workspaceId: WORKSPACE_ID },
        }),
      }),
    );
  });

  it.each([null, "None"])(
    "revalidates text when switching from Premium to tier %s",
    async (subscriptionType) => {
      socialPostFindFirstMock.mockResolvedValue({
        ...draftPost,
        text: "x".repeat(1000),
        socialConnectionId: SOCIAL_CONNECTION_ID,
        socialConnection: { ...activeConnection, subscriptionType: "Premium" },
      });
      socialConnectionFindFirstMock.mockResolvedValue({
        ...activeConnection,
        subscriptionType,
      });
      const { updateSocialPost } = await loadService();
      await expect(
        updateSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          organizationId: null,
          postId: POST_ID,
          revision: 0,
          socialConnectionId: "other-connection",
        }),
      ).rejects.toMatchObject({
        message: "Text must be at most 280 characters for X",
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    },
  );

  it.each(["update", "schedule", "duplicate"] as const)(
    "allows long Premium X text through %s",
    async (action) => {
      const connection = { ...activeConnection, subscriptionType: "Premium" };
      socialConnectionFindFirstMock.mockResolvedValue(connection);
      socialPostFindFirstMock.mockResolvedValue({
        ...draftPost,
        text: "x".repeat(1000),
        status: action === "duplicate" ? "PUBLISHED" : "DRAFT",
        socialConnectionId: SOCIAL_CONNECTION_ID,
        socialConnection: connection,
      });
      const service = await loadService();
      const input = {
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        organizationId: null,
        postId: POST_ID,
        revision: 0,
      };
      if (action === "update")
        await service.updateSocialPost({ ...input, text: "x".repeat(1000) });
      if (action === "schedule")
        await service.scheduleSocialPost({ ...input, scheduledAt: FUTURE });
      if (action === "duplicate") await service.duplicateSocialPost(input);
      expect(
        action === "duplicate"
          ? socialPostCreateMock
          : socialPostUpdateManyMock,
      ).toHaveBeenCalled();
    },
  );

  describe.each(["closingAt", "closedAt"] as const)(
    "a Project with %s",
    (field) => {
      beforeEach(() => {
        projectFindFirstMock.mockResolvedValue({
          id: PROJECT_ID,
          [field]: NOW,
        });
      });

      it.each(["DRAFT", "NEEDS_APPROVAL", "SCHEDULED", "FAILED", "MISSED"])(
        "rejects scheduling or rescheduling a %s post",
        async (status) => {
          socialPostFindFirstMock.mockResolvedValue({
            ...scheduledPost,
            status,
          });
          const { scheduleSocialPost } = await loadService();

          await expect(
            scheduleSocialPost({
              projectId: PROJECT_ID,
              workspaceId: WORKSPACE_ID,
              userId: USER_ID,
              postId: POST_ID,
              revision: 1,
              scheduledAt: FUTURE,
            }),
          ).rejects.toMatchObject({
            status: 409,
            message: expect.stringContaining("closing or closed Project"),
          });
          expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
          expect(socialConnectionFindFirstMock).not.toHaveBeenCalled();
        },
      );

      it.each([null, FUTURE])(
        "rejects approval with scheduledAt %s",
        async (scheduledAt) => {
          socialPostFindFirstMock.mockResolvedValue({
            ...scheduledPost,
            status: "NEEDS_APPROVAL",
            scheduledAt,
          });
          const { approveSocialPost } = await loadService();

          await expect(
            approveSocialPost({
              projectId: PROJECT_ID,
              workspaceId: WORKSPACE_ID,
              userId: USER_ID,
              postId: POST_ID,
              revision: 1,
            }),
          ).rejects.toMatchObject({
            status: 409,
            message: expect.stringContaining("closing or closed Project"),
          });
          expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
        },
      );

      it.each([{}, { coworkerId: "cow_123" }, { sokoBotId: "bot_123" }])(
        "rejects direct scheduled creation by %j",
        async (actor) => {
          const { createSocialPost } = await loadService();
          await expect(
            createSocialPost({
              projectId: PROJECT_ID,
              workspaceId: WORKSPACE_ID,
              organizationId: null,
              userId: USER_ID,
              text: "Hello",
              scheduledAt: FUTURE,
              socialConnectionId: SOCIAL_CONNECTION_ID,
              ...actor,
            }),
          ).rejects.toMatchObject({
            status: 409,
            message: expect.stringContaining("closing or closed Project"),
          });
          expect(socialPostCreateMock).not.toHaveBeenCalled();
        },
      );

      it("rejects edits to a scheduled post before changing its retry or scheduling state", async () => {
        socialPostFindFirstMock.mockResolvedValue(scheduledPost);
        const { updateSocialPost } = await loadService();
        await expect(
          updateSocialPost({
            projectId: PROJECT_ID,
            workspaceId: WORKSPACE_ID,
            organizationId: null,
            userId: USER_ID,
            postId: POST_ID,
            revision: 1,
            text: "Edited",
          }),
        ).rejects.toMatchObject({ status: 409 });
        expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
      });

      it("rejects scheduled recycling before creating a duplicate draft", async () => {
        const { recycleSocialAccountPost } = await loadService();
        await expect(
          recycleSocialAccountPost({
            projectId: PROJECT_ID,
            workspaceId: WORKSPACE_ID,
            organizationId: null,
            userId: USER_ID,
            accountPostId: "account-post-1",
            delayDays: 7,
            timezone: "UTC",
          }),
        ).rejects.toMatchObject({ status: 409 });
        expect(socialPostCreateMock).not.toHaveBeenCalled();
        expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
      });

      it("still allows saving a draft", async () => {
        const { createSocialPost } = await loadService();
        const post = await createSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          text: "Hello",
        });
        expect(post.status).toBe("DRAFT");
      });
    },
  );

  it("rejects a Project outside the current workspace", async () => {
    projectFindFirstMock.mockResolvedValue(null);
    const { listSocialPosts } = await loadService();

    await expect(
      listSocialPosts({ projectId: PROJECT_ID, workspaceId: WORKSPACE_ID }),
    ).rejects.toMatchObject({ status: 404, message: "Project not found" });

    expect(projectFindFirstMock).toHaveBeenCalledWith({
      where: { id: PROJECT_ID, workspaceId: WORKSPACE_ID },
      select: {
        id: true,
        closingAt: true,
        closedAt: true,
        testCopyOfProjectId: true,
        workspace: {
          select: {
            organization: { select: { slug: true } },
            id: true,
          },
        },
      },
    });
    expect(socialPostFindManyMock).not.toHaveBeenCalled();
  });

  it("lists every Project's posts in the workspace, and only that workspace", async () => {
    const { listWorkspaceSocialPosts } = await loadService();

    await listWorkspaceSocialPosts({
      workspaceId: WORKSPACE_ID,
      statuses: ["FAILED", "MISSED", "NEEDS_APPROVAL"],
    });

    const where = {
      workspaceId: WORKSPACE_ID,
      status: { in: ["FAILED", "MISSED", "NEEDS_APPROVAL"] },
    };
    expect(socialPostFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ where }),
    );
    expect(socialPostFindManyMock.mock.lastCall?.[0]?.where).toStrictEqual(
      where,
    );
    expect(socialPostFindManyMock.mock.lastCall?.[0]).not.toHaveProperty(
      "cursor",
    );
    expect(socialPostFindManyMock.mock.lastCall?.[0]).not.toHaveProperty(
      "skip",
    );
    expect(socialPostCountMock).toHaveBeenCalledWith({ where });
    expect(projectFindFirstMock).not.toHaveBeenCalled();
  });

  it("lists a bounded page with derived capability flags", async () => {
    const { listSocialPosts } = await loadService();

    const { posts } = await listSocialPosts({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      statuses: ["DRAFT", "SCHEDULED"],
    });

    expect(socialPostFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          status: { in: ["DRAFT", "SCHEDULED"] },
        },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: 21,
      }),
    );
    expect(posts).toEqual([
      expect.objectContaining({
        id: POST_ID,
        provider: "x",
        status: "DRAFT",
        creator: { kind: "user", id: USER_ID, name: "Ada Lovelace" },
        socialConnection: null,
        canEdit: true,
        canSchedule: true,
        canCancel: true,
        canPublishNow: false,
        canApprove: false,
        canReject: false,
        canDuplicate: false,
      }),
    ]);
  });

  it.each([["FAILED"], ["MISSED"], ["FAILED", "MISSED"]] as const)(
    "orders %s by last attempt, then scheduled time",
    async (...statuses) => {
      const { listSocialPosts } = await loadService();

      await listSocialPosts({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        statuses: [...statuses],
      });

      expect(socialPostFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            projectId: PROJECT_ID,
            workspaceId: WORKSPACE_ID,
            status: { in: [...statuses] },
          },
          orderBy: [
            { lastAttemptAt: { sort: "desc", nulls: "last" } },
            { scheduledAt: { sort: "desc", nulls: "last" } },
            { id: "desc" },
          ],
        }),
      );
    },
  );

  it("paginates a filtered section independently of its history", async () => {
    const rows = Array.from({ length: 21 }, (_, index) => ({
      ...draftPost,
      id: `post-${index}`,
    }));
    socialPostFindManyMock.mockResolvedValue(rows);
    socialPostCountMock.mockResolvedValue(25);
    const { listSocialPosts } = await loadService();
    const result = await listSocialPosts({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      statuses: ["DRAFT"],
      cursor: "previous",
      limit: 20,
    });
    expect(result.posts).toHaveLength(20);
    expect(result.pagination).toEqual({
      cursor: "previous",
      limit: 20,
      total: 25,
      nextCursor: "post-19",
    });
    expect(socialPostFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          status: { in: ["DRAFT"] },
        },
        cursor: { id: "previous" },
        skip: 1,
        take: 21,
      }),
    );
    socialPostFindManyMock.mockResolvedValue(rows.slice(0, 5));
    const last = await listSocialPosts({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      statuses: ["DRAFT"],
      cursor: "post-19",
      limit: 20,
    });
    expect(last.pagination.nextCursor).toBeNull();
  });

  it("loads the latest attempt with the post", async () => {
    const { getSocialPost } = await loadService();

    await getSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      postId: POST_ID,
    });

    expect(socialPostFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          attempts: expect.objectContaining({
            orderBy: { attempt: "desc" },
            take: 1,
          }),
        }),
      }),
    );
  });

  it("derives publish-now, reconnect, and last-attempt fields", async () => {
    const lastAttempt = {
      attempt: 2,
      trigger: "scheduler",
      outcome: "failed_transient",
      errorKind: "rate_limited",
      providerOutcome: "publish X post failed (429)",
      finishedAt: NOW,
    };
    socialPostFindManyMock.mockResolvedValue([
      {
        ...scheduledPost,
        attemptCount: 2,
        nextAttemptAt: FUTURE,
        lastAttemptAt: NOW,
        attempts: [lastAttempt],
        socialConnection: {
          ...scheduledPost.socialConnection,
          status: "reauthorization_required",
        },
      },
      { ...draftPost, status: "PUBLISHING" },
      { ...scheduledPost, status: "FAILED" },
      {
        ...scheduledPost,
        status: "PUBLISHED",
        socialConnection: {
          ...scheduledPost.socialConnection,
          status: "reauthorization_required",
        },
      },
    ]);
    const { listSocialPosts } = await loadService();

    const { posts } = await listSocialPosts({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
    });

    expect(posts[0]).toMatchObject({
      attemptCount: 2,
      nextAttemptAt: FUTURE,
      lastAttemptAt: NOW,
      lastAttempt,
      canPublishNow: true,
      canDuplicate: false,
      connectionNeedsReconnect: true,
    });
    expect(posts[1]).toMatchObject({
      lastAttempt: null,
      canEdit: false,
      canCancel: false,
      canSchedule: false,
      canPublishNow: false,
      canDuplicate: false,
      connectionNeedsReconnect: false,
    });
    expect(posts[2]).toMatchObject({
      canEdit: true,
      canPublishNow: true,
      canDuplicate: true,
      connectionNeedsReconnect: false,
    });
    expect(posts[3]).toMatchObject({
      canPublishNow: false,
      canDuplicate: true,
      connectionNeedsReconnect: false,
    });
  });

  it("marks a needs-approval post as approvable, not publishable", async () => {
    socialPostFindManyMock.mockResolvedValue([
      { ...draftPost, status: "NEEDS_APPROVAL" },
    ]);
    const { listSocialPosts } = await loadService();

    const { posts } = await listSocialPosts({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
    });

    expect(posts[0]).toMatchObject({
      status: "NEEDS_APPROVAL",
      canEdit: true,
      canSchedule: true,
      canCancel: true,
      canPublishNow: false,
      canApprove: true,
      canReject: true,
    });
  });

  it.each([
    { provider: "instagram", media: [], canPublishNow: false },
    { provider: "tiktok", media: [], canPublishNow: false },
    { provider: "youtube", media: [], canPublishNow: false },
    { provider: "tiktok", media: [VIDEO_REF], canPublishNow: false },
    { provider: "instagram", media: [JPEG_REF], canPublishNow: true },
    { provider: "x", media: [], canPublishNow: true },
  ] as const)(
    "sets canPublishNow $canPublishNow on a $provider draft",
    async ({ provider, media, canPublishNow }) => {
      socialPostFindManyMock.mockResolvedValue([
        {
          ...draftPost,
          provider,
          media,
          socialConnectionId: SOCIAL_CONNECTION_ID,
          socialConnection: { ...scheduledPost.socialConnection, provider },
        },
      ]);
      const { listSocialPosts } = await loadService();

      const { posts } = await listSocialPosts({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
      });

      expect(posts[0]).toMatchObject({ canPublishNow });
    },
  );

  it("does not offer Post now on a draft with no account", async () => {
    socialPostFindManyMock.mockResolvedValue([draftPost]);
    const { listSocialPosts } = await loadService();

    const { posts } = await listSocialPosts({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
    });

    expect(posts[0]).toMatchObject({ canEdit: true, canPublishNow: false });
  });

  it("returns not found for a post in another Project", async () => {
    socialPostFindFirstMock.mockResolvedValue(null);
    queryRawMock.mockResolvedValue([]);
    const { getSocialPost } = await loadService();

    await expect(
      getSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        postId: POST_ID,
      }),
    ).rejects.toMatchObject({ status: 404, message: "Social post not found" });
  });

  describe("planned media", () => {
    const scope = {
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      revision: 1,
    };
    const planned = {
      ...scheduledPost,
      status: "DRAFT",
      marketingStrategyId: "strategy",
    };
    const carousel = {
      format: "carousel",
      slides: ["Cover", "One", "Two", "Three"],
    };
    const voiceover = {
      videoOf: "original",
      shortFormat: "voiceover",
      script: "Check the order before you confirm.",
    };

    const picture = { visual: "Our studio" };
    const partial = [IMAGE_REF, JPEG_REF];
    const complete = carousel.slides.map((name) => ({
      ...IMAGE_REF,
      name: `${name}.png`,
      pathname: IMAGE_REF.pathname.replace("launch", name),
      fileUrl: IMAGE_REF.fileUrl.replace("launch", name),
    }));

    it("keeps commercial origin through review and refuses a caption-only edit on X", async () => {
      const {
        createSocialPost,
        updateSocialPost,
        scheduleSocialPost,
        approveSocialPost,
      } = await loadService();
      projectReviewMock.mockResolvedValue({
        cmoChannelReviews: { x: "always" },
      });
      socialPostCreateMock.mockImplementationOnce(async ({ data }) => ({
        ...scheduledPost,
        ...data,
      }));
      const created = await createSocialPost({
        ...scope,
        commercialJobId: POST_ID,
        organizationId: null,
        socialConnectionId: SOCIAL_CONNECTION_ID,
        text: "Watch the launch",
        media: [VIDEO_REF],
        scheduledAt: FUTURE,
      });
      expect(created).toMatchObject({
        status: "NEEDS_APPROVAL",
        marketingStrategyId: null,
        planning: { commercialJobId: POST_ID, format: "commercial" },
      });
      expect(queryRawMock.mock.invocationCallOrder[0]).toBeLessThan(
        projectReviewMock.mock.invocationCallOrder[0],
      );
      const post = {
        ...scheduledPost,
        planning: created.planning,
        media: [VIDEO_REF],
      };
      socialPostFindFirstMock.mockResolvedValue(post);
      socialPostFindUniqueMock.mockResolvedValue(post);
      await expect(
        updateSocialPost({
          ...scope,
          media: [],
          organizationId: null,
          sokoBotId: "cuso",
        }),
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining("video"),
      });
      await scheduleSocialPost({ ...scope, scheduledAt: FUTURE });
      expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "NEEDS_APPROVAL" }),
        }),
      );
      socialPostFindFirstMock.mockResolvedValue({
        ...post,
        media: [],
        status: "NEEDS_APPROVAL",
      });
      await expect(approveSocialPost(scope)).rejects.toMatchObject({
        status: 409,
      });
      expect(socialPostUpdateManyMock).toHaveBeenCalledOnce();
    });

    it("refuses to schedule or approve a video held for Alexa, by any caller", async () => {
      const { scheduleSocialPost, approveSocialPost } = await loadService();
      const humanReview = {
        status: "flagged",
        reviewerName: "Studio review",
        reviewedAt: FUTURE.toISOString(),
        findings: ["Frozen presenter"],
      };
      const held = {
        ...scheduledPost,
        status: "DRAFT",
        media: [VIDEO_REF],
        planning: { humanReview },
      };
      socialPostFindFirstMock.mockResolvedValueOnce(held);
      await expect(
        scheduleSocialPost({ ...scope, scheduledAt: FUTURE }),
      ).rejects.toMatchObject({
        status: 409,
        message: "Alexa is checking this post before it goes out.",
      });
      socialPostFindFirstMock.mockResolvedValueOnce({
        ...held,
        status: "NEEDS_APPROVAL",
      });
      await expect(approveSocialPost(scope)).rejects.toMatchObject({
        status: 409,
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    });

    it("also enforces commercial approval permissions through the generic Social route", async () => {
      const { approveSocialPost } = await loadService();
      const post = {
        ...scheduledPost,
        project: { workspace: { organization: { slug: "team" } } },
        status: "NEEDS_APPROVAL",
        media: [VIDEO_REF],
        planning: { commercialJobId: POST_ID },
      };
      socialPostFindFirstMock.mockResolvedValueOnce(post);
      memberFindFirstMock.mockResolvedValueOnce({ role: "member" });
      await expect(approveSocialPost(scope)).rejects.toMatchObject({
        status: 403,
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
      memberFindFirstMock.mockResolvedValueOnce({ role: "admin" });
      socialPostFindFirstMock
        .mockResolvedValueOnce(post)
        .mockResolvedValueOnce({
          ...post,
          status: "SCHEDULED",
          revision: 2,
        });
      await expect(approveSocialPost(scope)).resolves.toMatchObject({
        status: "SCHEDULED",
      });
    });

    it.each([{ media: [] }, { media: [VIDEO_REF, JPEG_REF] }])(
      "checks provider media before approving even a timed non-strategy Instagram post (%j)",
      async ({ media }) => {
        const { approveSocialPost, getSocialPost } = await loadService();
        socialPostFindFirstMock.mockResolvedValue({
          ...scheduledPost,
          status: "NEEDS_APPROVAL",
          provider: "instagram",
          socialConnection: { ...activeConnection, provider: "instagram" },
          media,
        });
        await expect(getSocialPost(scope)).resolves.toMatchObject({
          canSchedule: false,
          canApprove: false,
          canPublishNow: false,
        });
        await expect(approveSocialPost(scope)).rejects.toMatchObject({
          status: 400,
        });
        expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
      },
    );

    it("rejects moving LinkedIn images to X on both edit and schedule", async () => {
      const { updateSocialPost, scheduleSocialPost } = await loadService();
      const post = {
        ...planned,
        provider: "linkedin",
        planning: { format: "images" },
        media: [IMAGE_REF],
        socialConnection: { ...activeConnection, provider: "linkedin" },
      };
      socialPostFindFirstMock.mockResolvedValue(post);
      socialPostFindUniqueMock.mockResolvedValue(post);
      const move = {
        ...scope,
        socialConnectionId: "x-account",
        organizationId: null,
      };
      await expect(updateSocialPost(move)).rejects.toMatchObject({
        status: 409,
      });
      await expect(
        scheduleSocialPost({ ...move, scheduledAt: FUTURE }),
      ).rejects.toMatchObject({ status: 409 });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    });

    it("checks Instagram's three-slide minimum when moving a legacy carousel", async () => {
      const { scheduleSocialPost, updateSocialPost } = await loadService();
      const post = {
        ...scheduledPost,
        marketingStrategyId: "strategy",
        provider: "facebook",
        socialConnection: { ...activeConnection, provider: "facebook" },
        planning: { id: "slides", format: "carousel", title: "Launch" },
        media: [
          JPEG_REF,
          {
            ...JPEG_REF,
            pathname: JPEG_REF.pathname.replace("launch", "closing"),
            fileUrl: JPEG_REF.fileUrl.replace("launch", "closing"),
          },
        ],
      };
      socialPostFindFirstMock.mockResolvedValue(post);
      socialPostFindUniqueMock.mockResolvedValue(post);
      socialConnectionFindFirstMock.mockResolvedValue({
        ...activeConnection,
        id: "instagram-account",
        provider: "instagram",
      });
      const move = {
        ...scope,
        socialConnectionId: "instagram-account",
        organizationId: null,
      };
      const refusal = {
        status: 409,
        message: expect.stringContaining("3 slides"),
      };
      await expect(
        updateSocialPost({ ...move, text: "The launch" }),
      ).rejects.toMatchObject(refusal);
      await expect(
        scheduleSocialPost({ ...move, scheduledAt: FUTURE }),
      ).rejects.toMatchObject(refusal);
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    });

    it("clears visual approval when the image changes alongside a text edit", async () => {
      const { updateSocialPost } = await loadService();
      const post = {
        ...planned,
        media: [IMAGE_REF],
        planning: {
          id: "cover",
          title: "Cover",
          format: "image",
          humanReview: {
            status: "approved",
            reviewerName: "Reviewer",
            reviewedAt: NOW.toISOString(),
          },
        },
      };
      socialPostFindFirstMock.mockResolvedValue(post);
      socialPostFindUniqueMock.mockResolvedValue(post);
      await updateSocialPost({
        ...scope,
        organizationId: null,
        text: "New caption",
        media: [JPEG_REF],
      });
      expect(
        socialPostUpdateManyMock.mock.calls[0][0].data.planning,
      ).toMatchObject({
        id: "cover",
        textAuthored: true,
        humanReview: null,
      });
    });

    it("returns a scheduled carousel to draft when the new plan requires video", async () => {
      const { planSocialPost } = await loadService();
      const planning = {
        id: "entry",
        title: "Four steps",
        format: "images",
        slides: carousel.slides,
      };
      socialPostFindFirstMock.mockResolvedValue({
        ...scheduledPost,
        marketingStrategyId: "strategy",
        provider: "linkedin",
        planning,
        media: complete,
      });
      await planSocialPost({
        ...scope,
        planning: { ...planning, format: "video" },
        applyOpId: "change",
      });
      const data = socialPostUpdateManyMock.mock.calls[0][0].data;
      expect(data).toMatchObject({
        status: "DRAFT",
        media: [],
        planning: { format: "video" },
      });
      expect(data.planning).not.toHaveProperty("slides");
    });

    it("keeps Alexa's hold when a remake without its picture yet is replanned", async () => {
      const { planSocialPost } = await loadService();
      const humanReview = {
        status: "regenerating",
        reviewerName: "Alexa",
        reviewedAt: NOW.toISOString(),
        requestedTarget: "visual",
      };
      const planning = { id: "entry", title: "Cover", format: "image" };
      socialPostFindFirstMock.mockResolvedValue({
        ...planned,
        marketingStrategyId: "strategy",
        planning: { ...planning, humanReview },
        media: [],
      });
      await planSocialPost({
        ...scope,
        planning: { ...planning, title: "New cover" },
        applyOpId: "change",
      });
      expect(
        socialPostUpdateManyMock.mock.calls[0][0].data.planning,
      ).toMatchObject({ title: "New cover", humanReview });
    });

    it.each([
      ["x", picture, [], "image"],
      ["linkedin", picture, [], "image"],
      ["facebook", picture, [], "image"],
      ["x", { format: "image" }, [], "image"],
      ["x", { format: "image" }, [VIDEO_REF], "image"],
      ["x", { videoOf: "source", format: "feed_video" }, [IMAGE_REF], "video"],
      [
        "linkedin",
        { format: "video", slides: carousel.slides },
        partial,
        "video",
      ],
      [
        "linkedin",
        { format: "images", slides: carousel.slides },
        [...partial, ...partial],
        "4 slides",
      ],
      ["x", { script: voiceover.script }, [], "video"],
      ["x", voiceover, [IMAGE_REF], "video"],
      ["linkedin", carousel, partial, "4 slides"],
      ["x", { slides: carousel.slides }, partial, "4 slides"],
      ["facebook", { format: "carousel" }, [IMAGE_REF], "2 slides"],
    ] as const)(
      "cannot schedule or approve an incomplete %s post (%j)",
      async (provider, planning, media, missing) => {
        const { scheduleSocialPost, approveSocialPost, getSocialPost } =
          await loadService();
        const post = {
          ...planned,
          provider,
          planning,
          media,
          socialConnection: { ...scheduledPost.socialConnection, provider },
        };
        socialConnectionFindFirstMock.mockResolvedValue({
          ...activeConnection,
          provider,
        });
        socialPostFindFirstMock.mockResolvedValue(post);
        const refusal = {
          status: 409,
          message: expect.stringContaining(missing),
        };
        await expect(getSocialPost(scope)).resolves.toMatchObject({
          canSchedule: false,
          canPublishNow: false,
        });
        await expect(
          scheduleSocialPost({ ...scope, scheduledAt: FUTURE }),
        ).rejects.toMatchObject(refusal);
        socialPostFindFirstMock.mockResolvedValue({
          ...post,
          status: "NEEDS_APPROVAL",
        });
        await expect(getSocialPost(scope)).resolves.toMatchObject({
          canApprove: false,
        });
        await expect(approveSocialPost(scope)).rejects.toMatchObject(refusal);
        expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
      },
    );

    it.each([
      { shortFormat: "voiceover" },
      { shortFormat: "talking" },
      { format: "video" },
      { format: "reel" },
      { format: "short" },
      { format: "commercial" },
    ])(
      "requires the video even before a script is written (%j)",
      async (planning) => {
        const { scheduleSocialPost } = await loadService();
        socialPostFindFirstMock.mockResolvedValue({ ...planned, planning });
        await expect(
          scheduleSocialPost({ ...scope, scheduledAt: FUTURE }),
        ).rejects.toMatchObject({
          status: 409,
          message: expect.stringContaining("video"),
        });
      },
    );

    it.each([
      { planning: { format: "post" }, media: [] },
      { planning: voiceover, media: [VIDEO_REF] },
      { planning: carousel, media: complete },
    ])(
      "schedules and approves complete planned posts on X ($planning)",
      async ({ planning, media }) => {
        const { scheduleSocialPost, approveSocialPost } = await loadService();
        const post = { ...planned, planning, media };
        socialPostFindFirstMock.mockResolvedValue(post);
        await scheduleSocialPost({ ...scope, scheduledAt: FUTURE });
        socialPostFindFirstMock.mockResolvedValue({
          ...post,
          status: "NEEDS_APPROVAL",
        });
        await approveSocialPost(scope);
        expect(socialPostUpdateManyMock).toHaveBeenCalledTimes(2);
        for (const [call] of socialPostUpdateManyMock.mock.calls)
          expect(call.data.status).toBe("SCHEDULED");
      },
    );

    it("refuses to strip a scheduled video by editing or rescheduling", async () => {
      const { scheduleSocialPost, updateSocialPost } = await loadService();
      const post = {
        ...planned,
        status: "SCHEDULED",
        planning: voiceover,
        media: [VIDEO_REF],
      };
      socialPostFindFirstMock.mockResolvedValue(post);
      socialPostFindUniqueMock.mockResolvedValue(post);
      const change = { ...scope, media: [], organizationId: null };
      const refusal = {
        status: 409,
        message: expect.stringContaining("video"),
      };
      await expect(
        scheduleSocialPost({ ...change, scheduledAt: FUTURE }),
      ).rejects.toMatchObject(refusal);
      await expect(updateSocialPost(change)).rejects.toMatchObject(refusal);
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    });

    it.each([
      { scheduledAt: new Date(FUTURE.getTime() + 60_000) },
      { media: [IMAGE_REF] },
      { media: [IMAGE_REF, JPEG_REF, IMAGE_REF] },
      { media: complete.slice(0, 3), scheduledAt: FUTURE },
    ])(
      "rejects incomplete reschedules or non-progressing edits (%j)",
      async (change) => {
        const { updateSocialPost } = await loadService();
        const post = {
          ...planned,
          status: "SCHEDULED",
          planning: carousel,
          media: partial,
        };
        socialPostFindFirstMock.mockResolvedValue(post);
        socialPostFindUniqueMock.mockResolvedValue(post);
        await expect(
          updateSocialPost({ ...scope, ...change, organizationId: null }),
        ).rejects.toMatchObject({
          status: 409,
          message: expect.stringContaining("4 slides"),
        });
        expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
      },
    );

    it("lets production add slides to a legacy scheduled post one at a time", async () => {
      const { updateSocialPost } = await loadService();
      const post = {
        ...planned,
        status: "SCHEDULED",
        planning: carousel,
        media: [IMAGE_REF],
      };
      socialPostFindFirstMock.mockResolvedValue(post);
      socialPostFindUniqueMock.mockResolvedValue(post);
      await updateSocialPost({
        ...scope,
        media: partial,
        organizationId: null,
      });
      expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ media: partial }),
        }),
      );
    });
  });

  it("names the one post whose id ends the same when an id is miscopied", async () => {
    socialPostFindFirstMock.mockResolvedValue(null);
    queryRawMock.mockResolvedValue([
      { id: "01a1b939-a4fb-778f-b3d9-5a9e5424f7b0" },
    ]);
    const { getSocialPost } = await loadService();

    await expect(
      getSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        postId: "01a1b939-a4fb-778f-b3d8-5a9e5424f7b0",
      }),
    ).rejects.toMatchObject({
      status: 404,
      message:
        "Social post not found. Did you mean 01a1b939-a4fb-778f-b3d9-5a9e5424f7b0?",
    });
  });

  describe.each([null, "other", "utxo"])(
    "enabled providers in Project workspace %s",
    (organizationSlug) => {
      it.each(["x", "youtube", "linkedin", "instagram", "facebook"])(
        "allows all post mutations for %s",
        async (provider) => {
          const owningProject = {
            workspace: {
              organization: organizationSlug
                ? { slug: organizationSlug }
                : null,
            },
          };
          const connection = {
            ...activeConnection,
            provider,
            project: owningProject,
          };
          const post = {
            ...scheduledPost,
            project: owningProject,
            provider,
            media: [VIDEO_REF],
            socialConnection: connection,
          };
          const scope = {
            projectId: PROJECT_ID,
            workspaceId: WORKSPACE_ID,
            userId: USER_ID,
            organizationId: null,
          };
          const postInput = { ...scope, postId: POST_ID, revision: 1 };
          projectFindFirstMock.mockResolvedValue({
            id: PROJECT_ID,
            ...owningProject,
          });
          socialConnectionFindFirstMock.mockResolvedValue(connection);
          socialPostCreateMock.mockResolvedValue(post);
          const service = await loadService();

          await expect(
            service.createSocialPost({
              ...scope,
              socialConnectionId: SOCIAL_CONNECTION_ID,
              text: post.text,
              media: [VIDEO_REF],
              scheduledAt: FUTURE,
            }),
          ).resolves.toMatchObject({ provider });
          socialPostFindFirstMock.mockResolvedValue({
            ...post,
            status: "DRAFT",
          });
          await expect(
            service.updateSocialPost({ ...postInput, text: "Edited post" }),
          ).resolves.toMatchObject({ provider });
          await expect(
            service.scheduleSocialPost({ ...postInput, scheduledAt: FUTURE }),
          ).resolves.toMatchObject({ provider });
          socialPostFindFirstMock.mockResolvedValue({
            ...post,
            status: "NEEDS_APPROVAL",
          });
          await expect(
            service.approveSocialPost(postInput),
          ).resolves.toMatchObject({ provider });
          socialPostFindFirstMock.mockResolvedValue({
            ...post,
            status: "PUBLISHED",
          });
          await expect(
            service.duplicateSocialPost(postInput),
          ).resolves.toMatchObject({ provider });
          socialAccountPostFindFirstMock.mockResolvedValue({
            id: "account-post",
            externalId: "remote-post",
            text: post.text,
            connection,
          });
          socialPostFindFirstMock
            .mockReset()
            .mockResolvedValueOnce({ id: POST_ID })
            .mockResolvedValue({ ...post, status: "PUBLISHED" });
          await expect(
            service.recycleSocialAccountPost({
              ...scope,
              accountPostId: "account-post",
            }),
          ).resolves.toMatchObject({ provider });

          expect(socialPostCreateMock).toHaveBeenCalledWith(
            expect.objectContaining({
              data: expect.objectContaining({ provider }),
            }),
          );
          expect(socialPostUpdateManyMock).toHaveBeenCalled();
        },
      );
    },
  );

  describe.each([null, "other", "utxo"])(
    "Project workspace %s",
    (organizationSlug) => {
      const disabled = [["tiktok", "TikTok"]] as const;
      describe.each(disabled)("unavailable provider %s", (provider, label) => {
        const scope = {
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
        };
        const postInput = { ...scope, postId: POST_ID, revision: 1 };
        const disabledPost = {
          ...scheduledPost,
          project: {
            workspace: {
              organization: organizationSlug
                ? { slug: organizationSlug }
                : null,
            },
          },
          provider,
          socialConnection: { ...scheduledPost.socialConnection, provider },
        };
        const error = {
          status: 400,
          message: `${label} is coming soon. Available now: X, YouTube, LinkedIn, Instagram, and Facebook.`,
        };

        beforeEach(() => {
          socialConnectionFindFirstMock.mockResolvedValue({
            ...activeConnection,
            project: disabledPost.project,
            provider,
          });
          socialPostFindFirstMock.mockResolvedValue(disabledPost);
        });

        it.each([undefined, FUTURE])(
          "rejects creation with scheduledAt %s before writing",
          async (scheduledAt) => {
            const { createSocialPost } = await loadService();

            await expect(
              createSocialPost({
                ...scope,
                socialConnectionId: SOCIAL_CONNECTION_ID,
                text: "Hello",
                media: [VIDEO_REF],
                scheduledAt,
              }),
            ).rejects.toMatchObject(error);
            expect(socialPostCreateMock).not.toHaveBeenCalled();
          },
        );

        it.each(["DRAFT", "NEEDS_APPROVAL", "SCHEDULED", "FAILED", "MISSED"])(
          "rejects editing an existing %s post that retains the disabled provider",
          async (status) => {
            socialPostFindFirstMock.mockResolvedValue({
              ...disabledPost,
              status,
            });
            const { updateSocialPost } = await loadService();

            await expect(
              updateSocialPost({ ...postInput, text: "Updated" }),
            ).rejects.toMatchObject(error);
            expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
          },
        );

        it("rejects selecting a disabled provider while editing an X draft", async () => {
          socialPostFindFirstMock.mockResolvedValue({
            ...draftPost,
            revision: 1,
          });
          const { updateSocialPost } = await loadService();

          await expect(
            updateSocialPost({
              ...postInput,
              socialConnectionId: SOCIAL_CONNECTION_ID,
            }),
          ).rejects.toMatchObject(error);
          expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
        });

        it("rejects a disabled target account even when the draft's stored provider is X", async () => {
          socialPostFindFirstMock.mockResolvedValue({
            ...disabledPost,
            status: "DRAFT",
            provider: "x",
          });
          const { updateSocialPost } = await loadService();

          await expect(
            updateSocialPost({ ...postInput, text: "Updated" }),
          ).rejects.toMatchObject(error);
          expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
        });

        it("rejects scheduling onto a disabled account", async () => {
          const { scheduleSocialPost } = await loadService();

          await expect(
            scheduleSocialPost({ ...postInput, scheduledAt: FUTURE }),
          ).rejects.toMatchObject(error);
          expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
        });

        it.each([null, FUTURE])(
          "rejects approval with scheduledAt %s",
          async (scheduledAt) => {
            socialPostFindFirstMock.mockResolvedValue({
              ...disabledPost,
              status: "NEEDS_APPROVAL",
              scheduledAt,
            });
            const { approveSocialPost } = await loadService();

            await expect(approveSocialPost(postInput)).rejects.toMatchObject(
              error,
            );
            expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
          },
        );

        it("rejects approving an X post whose target account is disabled", async () => {
          socialPostFindFirstMock.mockResolvedValue({
            ...disabledPost,
            status: "NEEDS_APPROVAL",
            provider: "x",
            scheduledAt: null,
          });
          const { approveSocialPost } = await loadService();

          await expect(approveSocialPost(postInput)).rejects.toMatchObject(
            error,
          );
          expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
        });

        it.each(["PUBLISHED", "FAILED", "MISSED"])(
          "rejects duplicating a %s post",
          async (status) => {
            socialPostFindFirstMock.mockResolvedValue({
              ...disabledPost,
              status,
            });
            const { duplicateSocialPost } = await loadService();

            await expect(duplicateSocialPost(postInput)).rejects.toMatchObject(
              error,
            );
            expect(socialPostCreateMock).not.toHaveBeenCalled();
          },
        );

        it("rejects duplicating an X post whose target account is disabled", async () => {
          socialPostFindFirstMock.mockResolvedValue({
            ...disabledPost,
            provider: "x",
            status: "PUBLISHED",
          });
          const { duplicateSocialPost } = await loadService();

          await expect(duplicateSocialPost(postInput)).rejects.toMatchObject(
            error,
          );
          expect(socialPostCreateMock).not.toHaveBeenCalled();
        });

        it.each([undefined, 7] as const)(
          "rejects recycling with delayDays %s before matching or writing a post",
          async (delayDays) => {
            socialAccountPostFindFirstMock.mockResolvedValue({
              id: "account-post-1",
              externalId: "1907",
              text: "Historical post",
              connection: { ...activeConnection, provider },
            });
            const { recycleSocialAccountPost } = await loadService();

            await expect(
              recycleSocialAccountPost({
                ...scope,
                accountPostId: "account-post-1",
                delayDays,
                timezone: "UTC",
              }),
            ).rejects.toMatchObject(error);
            expect(socialPostFindFirstMock).not.toHaveBeenCalled();
            expect(socialPostCreateMock).not.toHaveBeenCalled();
            expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
          },
        );

        it("keeps history readable while disabling scheduling, approval, publishing and duplication", async () => {
          socialPostFindManyMock.mockResolvedValue([
            { ...disabledPost, status: "DRAFT" },
            { ...disabledPost, status: "NEEDS_APPROVAL" },
            { ...disabledPost, status: "PUBLISHED" },
            { ...disabledPost, provider: "x", status: "FAILED" },
            { ...disabledPost, status: "FAILED" },
            { ...disabledPost, status: "MISSED" },
          ]);
          const { listSocialPosts } = await loadService();

          const { posts } = await listSocialPosts(scope);

          expect(posts).toHaveLength(6);
          for (const post of posts) {
            expect(post).toMatchObject({
              text: disabledPost.text,
              canSchedule: false,
              canPublishNow: false,
              canDuplicate: false,
              canApprove: false,
            });
          }
          expect(posts[0]).toMatchObject({ canEdit: true, canCancel: true });
          expect(posts[1]).toMatchObject({ canEdit: true, canReject: true });
          expect(posts[2]).toMatchObject({ canEdit: false });
          for (const post of posts.slice(3)) {
            expect(post).toMatchObject({ canEdit: true, canCancel: true });
          }
          expect(socialPostCreateMock).not.toHaveBeenCalled();
          expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
        });

        it.each(["DRAFT", "NEEDS_APPROVAL", "SCHEDULED"])(
          "repairs a %s post by changing its account to X",
          async (status) => {
            const xConnection = { ...activeConnection, id: "x-connection" };
            const repaired = {
              ...disabledPost,
              provider: "x",
              status,
              socialConnectionId: xConnection.id,
              socialConnection: {
                ...scheduledPost.socialConnection,
                ...xConnection,
              },
              revision: 2,
            };
            socialPostFindFirstMock
              .mockResolvedValueOnce({ ...disabledPost, status })
              .mockResolvedValueOnce(repaired);
            socialConnectionFindFirstMock.mockResolvedValue(xConnection);
            const { updateSocialPost } = await loadService();

            const post = await updateSocialPost({
              ...postInput,
              socialConnectionId: xConnection.id,
            });

            expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
              expect.objectContaining({
                data: expect.objectContaining({
                  provider: "x",
                  socialConnectionId: xConnection.id,
                }),
              }),
            );
            expect(post).toMatchObject({
              provider: "x",
              status,
              canSchedule: true,
            });
          },
        );

        it.each(["FAILED", "MISSED"])(
          "repairs a %s post as an X draft and clears retry state while retaining history",
          async (status) => {
            const xConnection = { ...activeConnection, id: "x-connection" };
            const attempt = {
              attempt: 2,
              trigger: "scheduler",
              outcome: "failed_permanent",
              errorKind: null,
              providerOutcome: error.message,
              finishedAt: NOW,
            };
            const failed = {
              ...disabledPost,
              status,
              scheduledByUserId: USER_ID,
              scheduledByCoworkerId: "cow_123",
              nextAttemptAt: FUTURE,
              lastError: error.message,
              attemptCount: 2,
              lastAttemptAt: NOW,
              attempts: [attempt],
            };
            const repaired = {
              ...failed,
              provider: "x",
              status: "DRAFT",
              scheduledAt: null,
              scheduledByUserId: null,
              scheduledByCoworkerId: null,
              nextAttemptAt: null,
              lastError: null,
              attemptCount: 0,
              socialConnectionId: xConnection.id,
              socialConnection: {
                ...scheduledPost.socialConnection,
                ...xConnection,
              },
              revision: 2,
            };
            socialPostFindFirstMock
              .mockResolvedValueOnce(failed)
              .mockResolvedValueOnce(repaired);
            socialConnectionFindFirstMock.mockResolvedValue(xConnection);
            const { updateSocialPost } = await loadService();

            const post = await updateSocialPost({
              ...postInput,
              socialConnectionId: xConnection.id,
            });

            expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
              where: { id: POST_ID, revision: 1 },
              data: {
                status: "DRAFT",
                provider: "x",
                socialConnectionId: xConnection.id,
                text: failed.text,
                firstComment: null,
                scheduledAt: null,
                scheduledByUserId: null,
                scheduledByCoworkerId: null,
                nextAttemptAt: null,
                lastError: null,
                attemptCount: 0,
                revision: { increment: 1 },
              },
            });
            expect(post).toMatchObject({
              provider: "x",
              status: "DRAFT",
              scheduledAt: null,
              canEdit: true,
              canSchedule: true,
              lastAttemptAt: NOW,
              lastAttempt: attempt,
            });
            expect(socialPostCreateMock).not.toHaveBeenCalled();
          },
        );

        it("allows detaching the unavailable account from an existing draft", async () => {
          socialPostFindFirstMock
            .mockResolvedValueOnce({ ...disabledPost, status: "DRAFT" })
            .mockResolvedValueOnce({ ...draftPost, revision: 2 });
          const { updateSocialPost } = await loadService();

          await updateSocialPost({ ...postInput, socialConnectionId: null });

          expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
            expect.objectContaining({
              data: expect.objectContaining({
                provider: "x",
                socialConnectionId: null,
              }),
            }),
          );
        });

        it.each(["SCHEDULED", "FAILED", "MISSED"])(
          "allows canceling an existing %s post without deleting its content",
          async (status) => {
            socialPostFindFirstMock
              .mockResolvedValueOnce({ ...disabledPost, status })
              .mockResolvedValueOnce({
                ...disabledPost,
                status: "CANCELED",
                revision: 2,
              });
            const { cancelSocialPost } = await loadService();

            const post = await cancelSocialPost(postInput);

            expect(post).toMatchObject({
              status: "CANCELED",
              text: disabledPost.text,
              provider,
            });
            expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
              where: { id: POST_ID, revision: 1 },
              data: {
                status: "CANCELED",
                canceledAt: NOW,
                revision: { increment: 1 },
              },
            });
          },
        );

        it("allows rejecting an existing awaiting-approval post", async () => {
          socialPostFindFirstMock
            .mockResolvedValueOnce({
              ...disabledPost,
              status: "NEEDS_APPROVAL",
            })
            .mockResolvedValueOnce({
              ...disabledPost,
              status: "CANCELED",
              revision: 2,
            });
          const { rejectSocialPost } = await loadService();

          const post = await rejectSocialPost(postInput);

          expect(post).toMatchObject({
            status: "CANCELED",
            text: disabledPost.text,
            provider,
          });
          expect(socialPostUpdateManyMock).toHaveBeenCalled();
        });
      });
    },
  );

  it("requires text for a linkedin post", async () => {
    socialConnectionFindFirstMock.mockResolvedValue({
      ...activeConnection,
      provider: "linkedin",
    });
    const { createSocialPost } = await loadService();

    await expect(
      createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        socialConnectionId: SOCIAL_CONNECTION_ID,
        text: "   ",
        media: [JPEG_REF],
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: "LinkedIn requires text",
    });
    expect(socialPostCreateMock).not.toHaveBeenCalled();
  });

  describe("Instagram media requirements", () => {
    const input = {
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      socialConnectionId: SOCIAL_CONNECTION_ID,
      text: "Draft caption",
      media: [],
    };

    beforeEach(() => {
      const connection = { ...activeConnection, provider: "instagram" };
      const post = {
        ...draftPost,
        provider: "instagram",
        socialConnectionId: SOCIAL_CONNECTION_ID,
        socialConnection: connection,
      };
      socialConnectionFindFirstMock.mockResolvedValue(connection);
      socialPostCreateMock.mockResolvedValue(post);
      socialPostFindFirstMock.mockResolvedValue(post);
    });

    it("allows a draft without media", async () => {
      const { createSocialPost } = await loadService();

      await expect(createSocialPost(input)).resolves.toMatchObject({
        provider: "instagram",
        status: "DRAFT",
        media: [],
        canPublishNow: false,
      });
      expect(socialPostCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            provider: "instagram",
            status: "DRAFT",
            media: [],
          }),
        }),
      );
    });

    it("rejects creating a scheduled post without media", async () => {
      const { createSocialPost } = await loadService();

      await expect(
        createSocialPost({ ...input, scheduledAt: FUTURE }),
      ).rejects.toMatchObject({
        status: 400,
        message: "Instagram requires at least one image or video",
      });
      expect(socialPostCreateMock).not.toHaveBeenCalled();
    });

    it("rejects scheduling a draft without media", async () => {
      const { scheduleSocialPost } = await loadService();

      await expect(
        scheduleSocialPost({
          ...input,
          postId: POST_ID,
          revision: 0,
          scheduledAt: FUTURE,
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: "Instagram requires at least one image or video",
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    });
  });

  it.each(["DRAFT", "NEEDS_APPROVAL"] as const)(
    "moves a %s post onto Instagram without media",
    async (status) => {
      // Exercise media validation independently of the coming-soon gate.
      vi.spyOn(socialProviders, "requireSocialProviderEnabled").mockReturnValue(
        undefined,
      );
      socialPostFindFirstMock.mockResolvedValue({ ...draftPost, status });
      const instagramConnection = {
        ...activeConnection,
        provider: "instagram",
      };
      socialConnectionFindFirstMock.mockResolvedValue(instagramConnection);
      const { updateSocialPost } = await loadService();

      await updateSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        postId: POST_ID,
        socialConnectionId: SOCIAL_CONNECTION_ID,
        revision: 0,
      });

      expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            provider: "instagram",
            socialConnectionId: SOCIAL_CONNECTION_ID,
          }),
        }),
      );
    },
  );

  it.each(["SCHEDULED", "FAILED", "MISSED"] as const)(
    "refuses to strip media from a %s Instagram post",
    async (status) => {
      vi.spyOn(socialProviders, "requireSocialProviderEnabled").mockReturnValue(
        undefined,
      );
      socialPostFindFirstMock.mockResolvedValue({
        ...scheduledPost,
        status,
        provider: "instagram",
        media: [JPEG_REF],
      });
      const { updateSocialPost } = await loadService();

      await expect(
        updateSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          postId: POST_ID,
          media: [],
          revision: 1,
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: "Instagram requires at least one image or video",
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    },
  );

  it("re-derives the provider when the connection moves to another platform", async () => {
    const linkedinConnection = { ...activeConnection, provider: "linkedin" };
    socialConnectionFindFirstMock.mockResolvedValue(linkedinConnection);
    const { updateSocialPost } = await loadService();

    await updateSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      postId: POST_ID,
      socialConnectionId: SOCIAL_CONNECTION_ID,
      revision: 0,
    });

    expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          provider: "linkedin",
          socialConnectionId: SOCIAL_CONNECTION_ID,
        }),
      }),
    );
  });

  it("refuses to schedule a post that no longer meets its provider rules", async () => {
    socialConnectionFindFirstMock.mockResolvedValue({
      ...activeConnection,
      provider: "youtube",
    });
    socialPostFindFirstMock.mockResolvedValue({
      ...draftPost,
      provider: "youtube",
    });
    const { scheduleSocialPost } = await loadService();

    await expect(
      scheduleSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        postId: POST_ID,
        revision: 0,
        scheduledAt: FUTURE,
        socialConnectionId: SOCIAL_CONNECTION_ID,
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: "YouTube requires a video",
    });
    expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
  });

  it("creates a draft attributed to the interactive user", async () => {
    const { createSocialPost } = await loadService();

    const post = await createSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      text: "  Hello world  ",
    });

    expect(socialPostCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          socialConnectionId: null,
          provider: "x",
          text: "Hello world",
          firstComment: null,
          media: [],
          quotedPostId: null,
          status: "DRAFT",
          scheduledAt: null,
          timezone: null,
          creatorUserId: USER_ID,
          creatorCoworkerId: null,
          creatorSokoBotId: null,
          scheduledByUserId: null,
          scheduledByCoworkerId: null,
        },
      }),
    );
    expect(socialConnectionFindFirstMock).not.toHaveBeenCalled();
    expect(post).toMatchObject({ status: "DRAFT", canSchedule: true });
  });

  it("rejects text beyond the provider limit", async () => {
    const { createSocialPost } = await loadService();

    await expect(
      createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        text: "x".repeat(281),
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(socialPostCreateMock).not.toHaveBeenCalled();
  });

  it("refuses a Soko Bot's post with Markdown before writing", async () => {
    const { createSocialPost } = await loadService();

    await expect(
      createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        sokoBotId: "55555555-5555-4555-8555-555555555555",
        text: "We are **live** #a #b #c",
      }),
    ).rejects.toMatchObject({
      status: 400,
      message:
        "Rewrite the post: it uses Markdown (**bold**), which x shows as raw symbols; write plain text; it has 3 hashtags; use at most 2 on x.",
    });
    expect(socialPostCreateMock).not.toHaveBeenCalled();
  });

  describe("ownMessageProblem", () => {
    /** Fees and minting share a dimension: they are one message. */
    const embed = async (values: readonly string[]) => ({
      costUsd: 0.000_02,
      embeddings: values.map((value) => [
        /fee|minting|costs/i.test(value) ? 1 : 0,
        /governance|vote/i.test(value) ? 1 : 0,
        0.1,
      ]),
    });

    beforeEach(() => {
      socialPostFindFirstMock.mockResolvedValue({
        marketingStrategyId: "version-1",
      });
      socialPostFindManyMock.mockResolvedValue([
        {
          text: "The Studio account has no monthly fee. Minting costs 3% or at least 2 ADA per token.",
          planning: { title: "Fees" },
        },
        // An idea still showing its plan's title is not a written post.
        {
          text: "No monthly fee on a Studio account",
          planning: { title: "No monthly fee on a Studio account" },
        },
        {
          text: "Holders vote on governance proposals from the wallet.",
          planning: { title: "Governance" },
        },
      ]);
    });

    it("names the month's post a Soko Bot's text says again", async () => {
      const { ownMessageProblem } = await loadService();

      const result = await ownMessageProblem(
        {
          postId: POST_ID,
          workspaceId: WORKSPACE_ID,
          text: "No monthly fee on a Studio account; each token costs 3%.",
        },
        embed,
      );

      expect(result).toEqual({
        problem:
          'Rewrite the post: it says nearly what the post "The Studio account has no monthly fee. Minting costs 3% or at least 2 ADA per..." says. Give it its own message from its pillar: another claim, number, customer or step.',
        costUsd: 0.000_02,
      });
      expect(socialPostFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            marketingStrategyId: "version-1",
            id: { not: POST_ID },
            status: { not: "CANCELED" },
          },
        }),
      );
    });

    // Codex round 4 (#8243): A took B's words while B waited for new text,
    // then B's edit failed and kept them, so the month held them twice.
    it("compares with a batch post's current words and only asks to wait for it", async () => {
      const batchPost = "0190e0c9-0000-7000-8000-00000000b0b0";
      socialPostFindManyMock.mockResolvedValue([
        {
          id: batchPost,
          text: "The Studio account has no monthly fee. Minting costs 3% or at least 2 ADA per token.",
          planning: { title: "Fees" },
        },
      ]);
      const { ownMessageProblem, withSocialPostBatch } = await loadService();
      const post = {
        postId: POST_ID,
        workspaceId: WORKSPACE_ID,
        text: "No monthly fee on a Studio account; each token costs 3%.",
      };

      const waiting = await withSocialPostBatch(new Set([batchPost]), () =>
        ownMessageProblem(post, embed),
      );
      expect(waiting).toMatchObject({
        waitsForBatch: true,
        problem: expect.stringContaining("Wait for another post of this batch"),
      });

      // Once that post is settled (its edit failed), the match is a refusal.
      const settled = await withSocialPostBatch(new Set(), () =>
        ownMessageProblem(post, embed),
      );
      expect(settled.waitsForBatch).toBeUndefined();
      expect(settled.problem).toContain("Rewrite the post: it says nearly");
    });

    it("lets one talking video's posts on several networks say the same", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        marketingStrategyId: "version-1",
        planning: { id: "tv@youtube", videoOf: "tv" },
      });
      socialPostFindManyMock.mockResolvedValue([
        {
          text: "No monthly fee on a Studio account. Each token costs 3%.",
          planning: { id: "tv", title: "Fees" },
        },
        {
          text: "Studio has no monthly fee; minting costs 3% a token.",
          planning: { id: "tv@facebook", videoOf: "tv", title: "Fees" },
        },
      ]);
      const { ownMessageProblem } = await loadService();
      const text = "No monthly fee on a Studio account; each token costs 3%.";

      expect(
        (
          await ownMessageProblem(
            { postId: POST_ID, workspaceId: WORKSPACE_ID, text },
            embed,
          )
        ).problem,
      ).toBeNull();

      // Another entry's post saying it again is still refused.
      socialPostFindFirstMock.mockResolvedValue({
        marketingStrategyId: "version-1",
        planning: { id: "other" },
      });
      expect(
        (
          await ownMessageProblem(
            { postId: POST_ID, workspaceId: WORKSPACE_ID, text },
            embed,
          )
        ).problem,
      ).toContain("Rewrite the post");
    });

    it("lets a post with its own message through", async () => {
      const { ownMessageProblem } = await loadService();

      const result = await ownMessageProblem(
        {
          postId: POST_ID,
          workspaceId: WORKSPACE_ID,
          text: "Stake from the wallet in two taps.",
        },
        embed,
      );

      expect(result.problem).toBeNull();
    });

    // cmo-v8's month review: words that argue another piece's claim rather
    // than its own. On saves it refused 229 posts of NMKR's one-pillar month
    // and the month never finished, so only the review asks it.
    it("names a text that argues another piece's claim clearly more than its own", async () => {
      const { otherClaimArgued } = await loadService();
      const off = await otherClaimArgued(
        "Every holder can vote on the next governance step.",
        "Staking rewards arrive every epoch",
        ["Holders vote on governance proposals"],
        embed,
      );
      expect(off.problem).toContain(
        'it argues another piece\'s claim ("Holders vote on governance proposals")',
      );
      const own = await otherClaimArgued(
        "Rewards land in your wallet every epoch.",
        "Staking rewards arrive every epoch",
        ["Holders vote on governance proposals"],
        embed,
      );
      expect(own.problem).toBeNull();
    });

    it("checks nothing for a post outside a marketing month", async () => {
      socialPostFindFirstMock.mockResolvedValue({ marketingStrategyId: null });
      const { ownMessageProblem } = await loadService();

      const result = await ownMessageProblem(
        { postId: POST_ID, workspaceId: WORKSPACE_ID, text: "Fees again" },
        embed,
      );

      expect(result).toEqual({ problem: null, costUsd: 0 });
      expect(socialPostFindManyMock).not.toHaveBeenCalled();
    });
  });

  // cmo-v8: cal.com's LinkedIn posts (2026-11-20) opened on advice and
  // failed Jev's hook rule on 2 of 2 runs.
  describe("linkedInOpeningProblem", () => {
    beforeEach(() => {
      queryRawMock.mockResolvedValue([{ refused: 0 }]);
      socialPostFindManyMock.mockResolvedValue([]);
    });
    const jev = (probability: number) =>
      vi.fn(async () => ({
        answers: new Map([["hook", { type: "boolean", probability }]]),
        costUsd: 0.000_1,
      }));

    it("refuses a month's LinkedIn post that opens on advice", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        marketingStrategyId: "version-1",
        provider: "linkedin",
      });
      const { linkedInOpeningProblem } = await loadService();
      const evaluate = jev(0.1);
      const result = await linkedInOpeningProblem(
        {
          postId: POST_ID,
          workspaceId: WORKSPACE_ID,
          text: "A booking flow should start with the team.\n\nHere is why.\n\nMore text.",
        },
        evaluate as never,
      );
      expect(result.problem).toContain(
        'Rewrite the post\'s first line: "A booking flow should start with the team." gives no reason to tap "see more".',
      );
      expect(result.costUsd).toBe(0.000_1);
      expect(evaluate).toHaveBeenCalledWith(
        expect.objectContaining({
          state: {
            opening: "A booking flow should start with the team.",
          },
        }),
      );
    });

    it("asks to wait when the opening echoes a batch post that may still change", async () => {
      const batchPost = "0190e0c9-0000-7000-8000-00000000b0b1";
      socialPostFindFirstMock.mockResolvedValue({
        marketingStrategyId: "version-1",
        provider: "linkedin",
      });
      socialPostFindManyMock.mockResolvedValue([
        {
          id: batchPost,
          text: "Deel cut its booking back-and-forth by 70% in a week.\n\nMore.",
          planning: { title: "Deel" },
        },
      ]);
      const { linkedInOpeningProblem, withSocialPostBatch } =
        await loadService();
      const evaluate = jev(0.9);
      const post = {
        postId: POST_ID,
        workspaceId: WORKSPACE_ID,
        text: "Deel cut its booking back-and-forth by 70% in a week.\n\nOther.",
      };
      const embed = async (values: readonly string[]) => ({
        costUsd: 0,
        embeddings: values.map(() => [1, 0, 0]),
      });

      const waiting = await withSocialPostBatch(new Set([batchPost]), () =>
        linkedInOpeningProblem(post, evaluate as never, embed),
      );
      expect(waiting.waitsForBatch).toBe(true);

      const settled = await linkedInOpeningProblem(
        post,
        evaluate as never,
        embed,
      );
      expect(settled.waitsForBatch).toBeUndefined();
      expect(settled.problem).toContain("it opens like another LinkedIn post");
    });

    it("lets a result through, and checks no other network", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        marketingStrategyId: "version-1",
        provider: "linkedin",
      });
      const { linkedInOpeningProblem } = await loadService();
      const text = "Deel cut its booking back-and-forth by 70% in a week.";
      expect(
        (
          await linkedInOpeningProblem(
            { postId: POST_ID, workspaceId: WORKSPACE_ID, text },
            jev(0.9) as never,
          )
        ).problem,
      ).toBeNull();
      socialPostFindFirstMock.mockResolvedValue({
        marketingStrategyId: "version-1",
        provider: "x",
      });
      const evaluate = jev(0.1);
      expect(
        await linkedInOpeningProblem(
          { postId: POST_ID, workspaceId: WORKSPACE_ID, text: "Tips." },
          evaluate as never,
        ),
      ).toEqual({ problem: null, costUsd: 0 });
      expect(evaluate).not.toHaveBeenCalled();
    });

    // NMKR's month opened on Book.io's 130,000 NFTs again and again.
    it("refuses a first line another LinkedIn post of the month already opens with", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        marketingStrategyId: "version-1",
        provider: "linkedin",
      });
      socialPostFindManyMock.mockResolvedValue([
        {
          text: "Book.io sold 130,000 NFTs on NMKR.\n\nMore.",
          planning: { title: "Book.io" },
        },
      ]);
      const embed = async (values: readonly string[]) => ({
        costUsd: 0.000_01,
        embeddings: values.map((value) => [
          /book\.io/i.test(value) ? 1 : 0,
          value.length / 1000,
        ]),
      });
      const { linkedInOpeningProblem } = await loadService();
      const evaluate = jev(0.9);
      const result = await linkedInOpeningProblem(
        {
          postId: POST_ID,
          workspaceId: WORKSPACE_ID,
          text: "Book.io reports 130,000 NFTs sold with NMKR.\n\nWhy it matters.",
        },
        evaluate as never,
        embed,
      );
      expect(result.problem).toContain(
        'it opens like another LinkedIn post of the month ("Book.io sold 130,000 NFTs on NMKR.")',
      );
      expect(evaluate).not.toHaveBeenCalled();
    });

    // NMKR's month stalled on the same posts refused again and again.
    it("lets an opening through after it was refused twice", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        marketingStrategyId: "version-1",
        provider: "linkedin",
      });
      queryRawMock.mockResolvedValue([{ refused: 2 }]);
      const { linkedInOpeningProblem } = await loadService();
      const evaluate = jev(0.1);
      expect(
        await linkedInOpeningProblem(
          { postId: POST_ID, workspaceId: WORKSPACE_ID, text: "Tips." },
          evaluate as never,
        ),
      ).toEqual({ problem: null, costUsd: 0 });
      expect(evaluate).not.toHaveBeenCalled();
    });

    it("never holds a post up when Jev does not answer", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        marketingStrategyId: "version-1",
        provider: "linkedin",
      });
      const { linkedInOpeningProblem } = await loadService();
      const evaluate = vi.fn(async () => {
        throw new Error("timeout");
      });
      expect(
        await linkedInOpeningProblem(
          { postId: POST_ID, workspaceId: WORKSPACE_ID, text: "Tips." },
          evaluate as never,
        ),
      ).toEqual({ problem: null, costUsd: 0 });
    });

    it("skips Jev LINKEDIN_HOOK_RULE when skipHookRule is true while keeping duplicate-opening detection active", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        marketingStrategyId: "version-1",
        provider: "linkedin",
      });
      socialPostFindManyMock.mockResolvedValue([
        {
          id: "0190e0c9-0000-7000-8000-0000000000e1",
          text: "Walkthrough of our new approval queue.\n\nSecond paragraph.",
          planning: { id: "piece-a", title: "Original" },
        },
      ]);
      const { linkedInOpeningProblem } = await loadService();
      const evaluateMock = vi.fn(async () => ({
        answers: new Map([
          ["hook", { type: "boolean" as const, probability: 0.1 }],
        ]),
        costUsd: 0.000_1,
      }));
      const evaluate: NonNullable<
        Parameters<typeof linkedInOpeningProblem>[1]
      > = evaluateMock;
      const embedDuplicate = vi.fn(async (texts: readonly string[]) => ({
        embeddings: texts.map(() => [1, 0, 0]),
        costUsd: 0.000_02,
      }));
      const duplicate = await linkedInOpeningProblem(
        {
          postId: POST_ID,
          workspaceId: WORKSPACE_ID,
          text: "Walkthrough of our new approval queue.\n\nDifferent body.",
          skipHookRule: true,
        },
        evaluate,
        embedDuplicate,
      );
      expect(duplicate.problem).toContain("opens like another LinkedIn post");
      expect(evaluateMock).not.toHaveBeenCalled();

      const embedDistinct = vi.fn(async (texts: readonly string[]) => ({
        embeddings: texts.map(() => [0, 1, 0]),
        costUsd: 0.000_02,
      }));
      const distinct = await linkedInOpeningProblem(
        {
          postId: POST_ID,
          workspaceId: WORKSPACE_ID,
          text: "Three teams moved their morning handoff into shared boards.\n\nStep one.",
          skipHookRule: true,
        },
        evaluate,
        embedDistinct,
      );
      expect(distinct).toEqual({ problem: null, costUsd: 0.000_02 });
      expect(evaluateMock).not.toHaveBeenCalled();
    });
  });

  describe("botSocialPostUpdateProblems and month media uniqueness", () => {
    const OTHER_POST_ID = "99999999-9999-4999-8999-999999999999";

    it("returns formatting, stacked caveats, and reused-picture problems in one pass with holder id and recovery hint", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...draftPost,
        provider: "linkedin",
        marketingStrategyId: "version-1",
        planning: { id: "piece-a" },
        revision: 2,
      });
      socialPostFindManyMock.mockResolvedValue([
        {
          id: OTHER_POST_ID,
          text: "First launch post\nSecond line",
          media: [IMAGE_REF],
          planning: { id: "piece-b" },
        },
      ]);
      const { botSocialPostUpdateProblems } = await loadService();

      const problems = await botSocialPostUpdateProblems({
        projectId: PROJECT_ID,
        postId: POST_ID,
        workspaceId: WORKSPACE_ID,
        revision: 2,
        text: "We launched — fees depend on the tier and may vary by region.",
        media: [IMAGE_REF],
      });

      expect(problems).toHaveLength(3);
      expect(problems[0]).toContain("em dash");
      expect(problems[1]).toContain("stacks caveats");
      expect(problems[2]).toContain("Use another picture:");
      expect(problems[2]).toContain(OTHER_POST_ID);
      expect(problems[2]).toContain("generate_image");
      expect(problems[2]).toContain("list_files");
    });

    it("exempts talking-video siblings sharing the same videoOf group while still refusing null-planning reuse", async () => {
      const { botSocialPostUpdateProblems } = await loadService();
      socialPostFindFirstMock.mockResolvedValueOnce({
        ...draftPost,
        provider: "instagram",
        marketingStrategyId: "version-1",
        planning: { id: "piece-ig", videoOf: "piece-tiktok" },
        revision: 1,
      });
      socialPostFindManyMock.mockResolvedValueOnce([
        {
          id: OTHER_POST_ID,
          text: "Original TikTok video",
          media: [VIDEO_REF],
          planning: { id: "piece-tiktok" },
        },
      ]);

      expect(
        await botSocialPostUpdateProblems({
          projectId: PROJECT_ID,
          postId: POST_ID,
          workspaceId: WORKSPACE_ID,
          revision: 1,
          text: "Clean Instagram caption without caveats.",
          media: [VIDEO_REF],
        }),
      ).toEqual([]);

      // Null planning never matches null planning as a videoOf sibling.
      socialPostFindFirstMock.mockResolvedValueOnce({
        ...draftPost,
        provider: "x",
        marketingStrategyId: "version-1",
        planning: null,
        revision: 1,
      });
      socialPostFindManyMock.mockResolvedValueOnce([
        {
          id: OTHER_POST_ID,
          text: "Earlier post",
          media: [IMAGE_REF],
          planning: null,
        },
      ]);

      const nullPlanningProblems = await botSocialPostUpdateProblems({
        projectId: PROJECT_ID,
        postId: POST_ID,
        workspaceId: WORKSPACE_ID,
        revision: 1,
        text: "Clean post text.",
        media: [IMAGE_REF],
      });
      expect(nullPlanningProblems).toHaveLength(1);
      expect(nullPlanningProblems[0]).toContain("Use another picture:");
      expect(nullPlanningProblems[0]).toContain(OTHER_POST_ID);
    });

    it("enforces videoOf exemption and actionable reuse hint inside updateSocialPost transaction too", async () => {
      const { updateSocialPost } = await loadService();
      const videoPost = {
        ...draftPost,
        provider: "instagram",
        marketingStrategyId: "version-1",
        planning: { id: "piece-ig", videoOf: "piece-tiktok" },
        revision: 1,
      };
      socialPostFindUniqueMock.mockResolvedValue(videoPost);
      socialPostFindFirstMock.mockResolvedValue(videoPost);
      socialPostFindManyMock.mockResolvedValueOnce([
        {
          id: OTHER_POST_ID,
          text: "Original TikTok video",
          media: [VIDEO_REF],
          planning: { id: "piece-tiktok" },
        },
      ]);
      socialPostUpdateManyMock.mockResolvedValueOnce({ count: 1 });

      const updated = await updateSocialPost({
        projectId: PROJECT_ID,
        postId: POST_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        sokoBotId: "55555555-5555-4555-8555-555555555555",
        revision: 1,
        media: [VIDEO_REF],
      });
      expect(updated.id).toBe(POST_ID);

      // The sibling relationship shares the video only; an unrelated still image is still refused.
      socialPostUpdateManyMock.mockResolvedValueOnce({ count: 1 });
      socialPostFindManyMock.mockResolvedValueOnce([
        {
          id: OTHER_POST_ID,
          text: "Original video",
          media: [JPEG_REF],
          planning: { id: "piece-tiktok" },
        },
      ]);
      await expect(
        updateSocialPost({
          projectId: PROJECT_ID,
          postId: POST_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          sokoBotId: "55555555-5555-4555-8555-555555555555",
          revision: 1,
          media: [JPEG_REF],
        }),
      ).rejects.toThrow(/another picture/);

      // Distinct month post still refused inside transaction with holder id + recovery hint.
      const distinctPost = {
        ...draftPost,
        provider: "x",
        marketingStrategyId: "version-1",
        planning: { id: "piece-other" },
        revision: 2,
      };
      socialPostFindUniqueMock.mockResolvedValue(distinctPost);
      socialPostFindFirstMock.mockResolvedValue(distinctPost);
      socialPostFindManyMock.mockResolvedValueOnce([
        {
          id: OTHER_POST_ID,
          text: "First launch post",
          media: [IMAGE_REF],
          planning: { id: "piece-a" },
        },
      ]);
      await expect(
        updateSocialPost({
          projectId: PROJECT_ID,
          postId: POST_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          sokoBotId: "55555555-5555-4555-8555-555555555555",
          revision: 2,
          media: [IMAGE_REF],
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining(OTHER_POST_ID),
      });
    });

    it("returns empty when revision is stale or post is published so authoritative 409 conflicts are never masked", async () => {
      const { botSocialPostUpdateProblems } = await loadService();
      socialPostFindFirstMock.mockResolvedValueOnce({
        ...draftPost,
        marketingStrategyId: "version-1",
        revision: 3,
      });
      expect(
        await botSocialPostUpdateProblems({
          projectId: PROJECT_ID,
          postId: POST_ID,
          workspaceId: WORKSPACE_ID,
          revision: 2,
          text: "Bad **markdown** — em dash",
        }),
      ).toEqual([]);

      socialPostFindFirstMock.mockResolvedValueOnce({
        ...draftPost,
        status: "PUBLISHED",
        marketingStrategyId: "version-1",
        revision: 2,
      });
      expect(
        await botSocialPostUpdateProblems({
          projectId: PROJECT_ID,
          postId: POST_ID,
          workspaceId: WORKSPACE_ID,
          revision: 2,
          text: "Bad **markdown** — em dash",
        }),
      ).toEqual([]);
    });

    it("downgrades month media reuse to a warning when allowMonthMediaReuse is true while keeping formatting errors blocking", async () => {
      const { botSocialPostUpdateProblems, updateSocialPost } =
        await loadService();
      socialPostFindFirstMock.mockResolvedValue({
        ...draftPost,
        provider: "linkedin",
        marketingStrategyId: "version-1",
        planning: { id: "piece-a" },
        revision: 2,
      });
      socialPostFindManyMock.mockResolvedValue([
        {
          id: OTHER_POST_ID,
          text: "First launch post\nSecond line",
          media: [IMAGE_REF],
          planning: { id: "piece-b" },
        },
      ]);

      const warnings: string[] = [];
      const cleanProblems = await botSocialPostUpdateProblems({
        projectId: PROJECT_ID,
        postId: POST_ID,
        workspaceId: WORKSPACE_ID,
        revision: 2,
        text: "Variant B opens on the direct launch walkthrough.",
        media: [IMAGE_REF],
        allowMonthMediaReuse: true,
        onWarning: (warning) => warnings.push(warning),
      });
      expect(cleanProblems).toEqual([]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("Use another picture:");
      expect(warnings[0]).toContain(OTHER_POST_ID);

      // Deterministic formatting violations stay blocking even when media reuse is allowed.
      const formatProblems = await botSocialPostUpdateProblems({
        projectId: PROJECT_ID,
        postId: POST_ID,
        workspaceId: WORKSPACE_ID,
        revision: 2,
        text: "Variant B with **raw markdown**.",
        media: [IMAGE_REF],
        allowMonthMediaReuse: true,
      });
      expect(formatProblems).toHaveLength(1);
      expect(formatProblems[0]).toContain("Markdown");

      // updateSocialPost permits reused month media inside the tx when allowMonthMediaReuse is true.
      const monthLinkedInPost = {
        ...draftPost,
        provider: "linkedin",
        marketingStrategyId: "version-1",
        planning: { id: "piece-a" },
        revision: 2,
      };
      socialPostFindUniqueMock.mockResolvedValue(monthLinkedInPost);
      socialPostFindFirstMock.mockResolvedValue(monthLinkedInPost);
      socialPostUpdateManyMock.mockResolvedValueOnce({ count: 1 });
      const updated = await updateSocialPost({
        projectId: PROJECT_ID,
        postId: POST_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        sokoBotId: "55555555-5555-4555-8555-555555555555",
        revision: 2,
        media: [IMAGE_REF],
        allowMonthMediaReuse: true,
      });
      expect(updated.id).toBe(POST_ID);
    });
  });

  it("leaves a person's own formatting alone", async () => {
    const { createSocialPost } = await loadService();

    await createSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      text: "We are **live** #a #b #c",
    });

    expect(socialPostCreateMock).toHaveBeenCalled();
  });

  it("saves the allocated post ID on each CMO offer placement before publishing", async () => {
    const { createSocialPost } = await loadService();
    await createSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      text: "Visit https://example.org",
      firstComment: "https://example.org/go",
      cmo: true,
    });
    const { id, text, firstComment } =
      socialPostCreateMock.mock.calls[0]![0].data;
    expect(id).toBeTruthy();
    expect(text).toContain(`utm_content=post_${id}_body_1`);
    expect(firstComment).toContain(`utm_content=post_${id}_comment_1`);
  });
  it("stores a first comment on create", async () => {
    socialPostCreateMock.mockResolvedValue({
      ...draftPost,
      firstComment: "#launch",
    });
    const { createSocialPost } = await loadService();

    const post = await createSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      text: "Hello world",
      firstComment: " #launch ",
    });

    expect(socialPostCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ firstComment: "#launch" }),
      }),
    );
    expect(post.firstComment).toBe("#launch");
  });

  it("rejects a first comment beyond the provider limit", async () => {
    const { createSocialPost } = await loadService();

    await expect(
      createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        text: "Hello world",
        firstComment: "x".repeat(281),
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: "First comment must be at most 280 characters for x",
    });
    expect(socialPostCreateMock).not.toHaveBeenCalled();
  });

  it("requires a social connection to create a scheduled post", async () => {
    const { createSocialPost } = await loadService();

    await expect(
      createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        text: "Hello world",
        scheduledAt: FUTURE,
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: "A social connection is required to schedule a post",
    });
    expect(socialPostCreateMock).not.toHaveBeenCalled();
  });

  it("requires a future time to create a scheduled post", async () => {
    const { createSocialPost } = await loadService();

    await expect(
      createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        text: "Hello world",
        socialConnectionId: SOCIAL_CONNECTION_ID,
        scheduledAt: new Date(NOW.getTime() + 30_000),
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: "Scheduled time must be in the future",
    });
    expect(socialPostCreateMock).not.toHaveBeenCalled();
  });

  it("rejects a scheduled time exactly one minute out", async () => {
    const { createSocialPost } = await loadService();

    await expect(
      createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        text: "Hello world",
        socialConnectionId: SOCIAL_CONNECTION_ID,
        scheduledAt: new Date(NOW.getTime() + SOCIAL_POST_MIN_SCHEDULE_LEAD_MS),
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: "Scheduled time must be in the future",
    });
    expect(socialPostCreateMock).not.toHaveBeenCalled();
  });

  it("accepts the first instant after the one-minute lead", async () => {
    const scheduledAt = new Date(
      NOW.getTime() + SOCIAL_POST_MIN_SCHEDULE_LEAD_MS + 1,
    );
    socialPostCreateMock.mockResolvedValue({
      ...scheduledPost,
      scheduledAt,
    });
    const { createSocialPost } = await loadService();

    await createSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      text: "Hello world",
      socialConnectionId: SOCIAL_CONNECTION_ID,
      scheduledAt,
    });

    expect(socialPostCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "SCHEDULED",
          scheduledAt,
        }),
      }),
    );
  });

  it("requires an active connection to create a scheduled post", async () => {
    socialConnectionFindFirstMock.mockResolvedValue({
      ...activeConnection,
      status: "reauthorization_required",
    });
    const { createSocialPost } = await loadService();

    await expect(
      createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        text: "Hello world",
        socialConnectionId: SOCIAL_CONNECTION_ID,
        scheduledAt: FUTURE,
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: "Social connection is not active",
    });
    expect(socialPostCreateMock).not.toHaveBeenCalled();
  });

  it("rejects a reauthorization_required connection on a draft when requireActiveConnection is true", async () => {
    socialConnectionFindFirstMock.mockResolvedValue({
      ...activeConnection,
      status: "reauthorization_required",
    });
    const { createSocialPost } = await loadService();

    await expect(
      createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        sokoBotId: "bot-1",
        text: "Hello world",
        socialConnectionId: SOCIAL_CONNECTION_ID,
        requireActiveConnection: true,
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: "Social connection is not active",
    });
    expect(socialPostCreateMock).not.toHaveBeenCalled();
  });

  it("creates a scheduled post through an active connection", async () => {
    socialPostCreateMock.mockResolvedValue(scheduledPost);
    const { createSocialPost } = await loadService();

    const post = await createSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      text: "Hello world",
      socialConnectionId: SOCIAL_CONNECTION_ID,
      scheduledAt: FUTURE,
      timezone: "Europe/Zurich",
    });

    expect(socialConnectionFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: SOCIAL_CONNECTION_ID, projectId: PROJECT_ID },
      }),
    );
    expect(socialPostCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          socialConnectionId: SOCIAL_CONNECTION_ID,
          status: "SCHEDULED",
          scheduledAt: FUTURE,
          timezone: "Europe/Zurich",
          scheduledByUserId: USER_ID,
        }),
      }),
    );
    expect(post).toMatchObject({
      status: "SCHEDULED",
      socialConnection: { id: SOCIAL_CONNECTION_ID, status: "active" },
    });
  });

  describe("media", () => {
    it("stores normalized Drive refs from the personal workspace", async () => {
      socialPostCreateMock.mockResolvedValue({
        ...draftPost,
        media: [IMAGE_REF],
      });
      const { createSocialPost } = await loadService();

      const post = await createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        text: "",
        media: [{ ...IMAGE_REF, mimeType: " IMAGE/PNG " }],
      });

      expect(socialPostCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ text: "", media: [IMAGE_REF] }),
        }),
      );
      expect(post.media).toEqual([IMAGE_REF]);
    });

    it("accepts organization Drive refs in that organization's workspace", async () => {
      const { createSocialPost } = await loadService();

      await createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: ORG_ID,
        userId: USER_ID,
        text: "Team",
        media: [ORG_IMAGE_REF],
      });

      expect(socialPostCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ media: [ORG_IMAGE_REF] }),
        }),
      );
    });

    it("rejects a personal Drive ref from an organization workspace", async () => {
      const { createSocialPost } = await loadService();

      await expect(
        createSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: ORG_ID,
          userId: USER_ID,
          text: "Hello",
          media: [IMAGE_REF],
        }),
      ).rejects.toMatchObject({ status: 403 });
      expect(socialPostCreateMock).not.toHaveBeenCalled();
    });

    it("rejects another organization's Drive ref", async () => {
      const { createSocialPost } = await loadService();

      await expect(
        createSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: "org_other",
          userId: USER_ID,
          text: "Hello",
          media: [ORG_IMAGE_REF],
        }),
      ).rejects.toMatchObject({ status: 403 });
    });

    it("rejects a pathname outside Drive", async () => {
      const { createSocialPost } = await loadService();

      await expect(
        createSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          text: "Hello",
          media: [
            {
              ...IMAGE_REF,
              pathname: "tasks/tsk_1/launch.png",
              fileUrl:
                "https://store.public.blob.vercel-storage.com/tasks/tsk_1/launch.png",
            },
          ],
        }),
      ).rejects.toMatchObject({ status: 422 });
    });

    it.each([
      [
        "a foreign host",
        "https://evil.example/drive/users/user_123/launch.png",
      ],
      [
        "plain http",
        `http://store.public.blob.vercel-storage.com/drive/users/${USER_ID}/launch.png`,
      ],
      [
        "a URL for a different file",
        `https://store.public.blob.vercel-storage.com/drive/users/${USER_ID}/other.png`,
      ],
    ])("rejects a file URL on %s", async (_name, fileUrl) => {
      const { createSocialPost } = await loadService();

      await expect(
        createSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          text: "Hello",
          media: [{ ...IMAGE_REF, fileUrl }],
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: 'Media file "launch.png" is not a Drive file',
      });
    });

    it("rejects an unsupported or mismatched type", async () => {
      const { createSocialPost } = await loadService();

      await expect(
        createSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          text: "Hello",
          media: [{ ...IMAGE_REF, mimeType: "image/svg+xml" }],
        }),
      ).rejects.toMatchObject({
        status: 400,
        message:
          'Media file "launch.png" is not a file type X accepts. It takes JPEG, PNG or WebP images, GIF animations, MP4 videos',
      });
      await expect(
        createSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          text: "Hello",
          media: [{ ...GIF_REF, kind: "image" }],
        }),
      ).rejects.toMatchObject({
        status: 400,
        message:
          'Media file "loop.gif" is not a file type X accepts. It takes JPEG, PNG or WebP images, GIF animations, MP4 videos',
      });
    });

    it("applies the X media rules", async () => {
      const { createSocialPost } = await loadService();

      await expect(
        createSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          text: "Hello",
          media: [IMAGE_REF, GIF_REF],
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: "X does not allow a post that mixes images, a GIF, or a video",
      });
      await expect(
        createSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          text: "Hello",
          media: [{ ...IMAGE_REF, size: 5_000_001 }],
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: "A file is too large for X",
      });
      expect(socialPostCreateMock).not.toHaveBeenCalled();
    });

    it("still requires text when no media is attached", async () => {
      const { createSocialPost } = await loadService();

      await expect(
        createSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          text: "   ",
          media: [],
        }),
      ).rejects.toMatchObject({ status: 400, message: "Text is required" });
    });

    it("replaces media on update and re-checks the text rule", async () => {
      socialPostFindFirstMock
        .mockResolvedValueOnce({ ...draftPost, text: "", media: [IMAGE_REF] })
        .mockResolvedValueOnce({ ...draftPost, text: "", media: [IMAGE_REF] })
        .mockResolvedValueOnce({ ...draftPost, media: [GIF_REF], revision: 1 });
      const { updateSocialPost } = await loadService();

      await updateSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        postId: POST_ID,
        media: [GIF_REF],
        revision: 0,
      });

      expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
        where: { id: POST_ID, revision: 0 },
        data: { media: [GIF_REF], text: "", revision: { increment: 1 } },
      });
    });

    it("refuses to drop the media of a text-less post", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...draftPost,
        text: "",
        media: [IMAGE_REF],
      });
      const { updateSocialPost } = await loadService();

      await expect(
        updateSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          postId: POST_ID,
          media: [],
          revision: 0,
        }),
      ).rejects.toMatchObject({ status: 400, message: "Text is required" });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    });

    it("treats malformed stored media as none", async () => {
      const warnings = expectCoreLogWhys(
        "warn",
        "A social post's media list was ignored",
        ["The post's media column does not match the media list schema"],
      );
      socialPostFindManyMock.mockResolvedValue([
        { ...draftPost, media: [{ pathname: 1 }] },
      ]);
      const { listSocialPosts } = await loadService();

      const { posts } = await listSocialPosts({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
      });

      expect(posts[0].media).toEqual([]);
      expect(warnings[0]?.event).toMatchObject({ postId: POST_ID });
    });

    it("enforces the media rules when scheduling", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...draftPost,
        socialConnectionId: SOCIAL_CONNECTION_ID,
        media: [IMAGE_REF, GIF_REF],
      });
      const { scheduleSocialPost } = await loadService();

      await expect(
        scheduleSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          postId: POST_ID,
          scheduledAt: FUTURE,
          revision: 0,
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: "X does not allow a post that mixes images, a GIF, or a video",
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    });
  });

  it("maps a stale revision on update to a distinct conflict", async () => {
    socialPostUpdateManyMock.mockResolvedValue({ count: 0 });
    const { updateSocialPost } = await loadService();

    await expect(
      updateSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        postId: POST_ID,
        text: "Edited",
        revision: 0,
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: "Social post was modified, reload and retry",
      cause: { kind: "social_post_revision_conflict" },
    });
  });

  it("rejects an update whose revision differs before writing", async () => {
    const { updateSocialPost } = await loadService();

    await expect(
      updateSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        postId: POST_ID,
        text: "Edited",
        revision: 5,
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: "Social post was modified, reload and retry",
      cause: { kind: "social_post_revision_conflict" },
    });
    expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
  });

  it("updates a draft text and clears its connection with a revision bump", async () => {
    socialPostFindFirstMock
      .mockResolvedValueOnce({
        ...draftPost,
        socialConnectionId: SOCIAL_CONNECTION_ID,
      })
      .mockResolvedValueOnce({ ...draftPost, text: "Edited", revision: 1 });
    const { updateSocialPost } = await loadService();

    const post = await updateSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      organizationId: null,
      postId: POST_ID,
      text: "Edited",
      socialConnectionId: null,
      revision: 0,
    });

    expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
      where: { id: POST_ID, revision: 0 },
      data: {
        text: "Edited",
        socialConnectionId: null,
        revision: { increment: 1 },
      },
    });
    expect(post).toMatchObject({ text: "Edited", revision: 1 });
  });

  it("keeps provider linkedin and avoids 409 when updating an already-accountless LinkedIn draft with socialConnectionId: null and media: []", async () => {
    const han141 = `${"汉".repeat(140)}尾`;
    const accountlessLinkedInDraft = {
      ...draftPost,
      provider: "linkedin",
      socialConnectionId: null,
      socialConnection: null,
      text: han141,
      planning: {
        id: "li-unassigned",
        title: "Unassigned LinkedIn",
        format: "post",
        brief: han141,
      },
    };
    socialPostFindUniqueMock.mockResolvedValueOnce({
      id: POST_ID,
      provider: "linkedin",
      media: [],
      socialConnectionId: null,
    });
    socialPostFindFirstMock
      .mockResolvedValueOnce(accountlessLinkedInDraft)
      .mockResolvedValueOnce(accountlessLinkedInDraft)
      .mockResolvedValueOnce({ ...accountlessLinkedInDraft, revision: 1 });
    const { updateSocialPost } = await loadService();

    const post = await updateSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      organizationId: null,
      postId: POST_ID,
      socialConnectionId: null,
      media: [],
      revision: 0,
    });

    expect(post).toMatchObject({
      provider: "linkedin",
      text: han141,
      revision: 1,
    });
    expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
      where: { id: POST_ID, revision: 0 },
      data: expect.objectContaining({
        socialConnectionId: null,
        text: han141,
        media: [],
        revision: { increment: 1 },
      }),
    });
    expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
      where: { id: POST_ID, revision: 0 },
      data: expect.not.objectContaining({ provider: "x" }),
    });
  });

  it("refuses a Soko Bot's edit that adds Markdown", async () => {
    socialPostFindFirstMock.mockResolvedValueOnce(draftPost);
    const { updateSocialPost } = await loadService();

    await expect(
      updateSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        organizationId: null,
        sokoBotId: "55555555-5555-4555-8555-555555555555",
        postId: POST_ID,
        text: "## Launch day",
        revision: 0,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
  });

  it("updates a draft first comment", async () => {
    socialPostFindFirstMock
      .mockResolvedValueOnce(draftPost)
      .mockResolvedValueOnce({
        ...draftPost,
        firstComment: "#launch",
        revision: 1,
      });
    const { updateSocialPost } = await loadService();

    const post = await updateSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      organizationId: null,
      postId: POST_ID,
      firstComment: " #launch ",
      revision: 0,
    });

    expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
      where: { id: POST_ID, revision: 0 },
      data: {
        firstComment: "#launch",
        revision: { increment: 1 },
      },
    });
    expect(post.firstComment).toBe("#launch");
  });

  it("refuses to clear the connection of a scheduled post", async () => {
    socialPostFindFirstMock.mockResolvedValue(scheduledPost);
    const { updateSocialPost } = await loadService();

    await expect(
      updateSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        postId: POST_ID,
        socialConnectionId: null,
        revision: 1,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
  });

  it.each(["PUBLISHED", "CANCELED", "PUBLISHING"] as const)(
    "refuses to edit a %s post",
    async (status) => {
      socialPostFindFirstMock.mockResolvedValue({
        ...draftPost,
        status,
      });
      const { updateSocialPost } = await loadService();

      await expect(
        updateSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          postId: POST_ID,
          text: "Edited",
          revision: 0,
        }),
      ).rejects.toMatchObject({
        status: 409,
        message:
          "Only a draft, scheduled, or needs-approval post can be edited",
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    },
  );

  it.each(["FAILED", "MISSED"] as const)(
    "edits a %s post, clears its error, and preserves its reconnect request without rescheduling",
    async (status) => {
      const failed = {
        ...scheduledPost,
        status,
        scheduledAt: new Date(NOW.getTime() - 60_000),
        socialConnection: {
          ...scheduledPost.socialConnection,
          status: "reauthorization_required",
        },
        lastError: "Social connection needs reconnecting",
        attemptCount: 2,
        nextAttemptAt: FUTURE,
        revision: 3,
      };
      socialConnectionFindFirstMock.mockResolvedValue({
        ...activeConnection,
        status: "reauthorization_required",
      });
      socialPostFindFirstMock
        .mockResolvedValueOnce(failed)
        .mockResolvedValueOnce(failed)
        .mockResolvedValueOnce({
          ...failed,
          text: "Fixed copy",
          media: [JPEG_REF],
          lastError: null,
          attemptCount: 0,
          nextAttemptAt: null,
          revision: 4,
        });
      const { updateSocialPost } = await loadService();

      const post = await updateSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        postId: POST_ID,
        text: "Fixed copy",
        media: [JPEG_REF],
        socialConnectionId: SOCIAL_CONNECTION_ID,
        revision: 3,
      });

      expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
        where: { id: POST_ID, revision: 3 },
        data: {
          text: "Fixed copy",
          media: [JPEG_REF],
          socialConnectionId: SOCIAL_CONNECTION_ID,
          lastError: null,
          attemptCount: 0,
          nextAttemptAt: null,
          revision: { increment: 1 },
        },
      });
      expect(post).toMatchObject({
        status,
        scheduledAt: failed.scheduledAt,
        lastError: null,
        attemptCount: 0,
        nextAttemptAt: null,
        revision: 4,
        canEdit: true,
        connectionNeedsReconnect: true,
      });
    },
  );

  it.each([
    ["DRAFT", { ...draftPost, socialConnectionId: SOCIAL_CONNECTION_ID }],
    [
      "FAILED",
      {
        ...scheduledPost,
        status: "FAILED",
        lastError: "X rejected the post",
        revision: 3,
      },
    ],
  ])("schedules a %s post and clears its last error", async (_status, post) => {
    socialPostFindFirstMock.mockResolvedValueOnce(post).mockResolvedValueOnce({
      ...scheduledPost,
      revision: post.revision + 1,
    });
    const { scheduleSocialPost } = await loadService();

    const result = await scheduleSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      scheduledAt: FUTURE,
      timezone: "Europe/Zurich",
      revision: post.revision,
    });

    expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
      where: { id: POST_ID, revision: post.revision },
      data: {
        status: "SCHEDULED",
        scheduledAt: FUTURE,
        timezone: "Europe/Zurich",
        socialConnectionId: SOCIAL_CONNECTION_ID,
        scheduledByUserId: USER_ID,
        scheduledByCoworkerId: null,
        lastError: null,
        needsAttentionReason: null,
        attemptCount: 0,
        nextAttemptAt: null,
        revision: { increment: 1 },
      },
    });
    expect(result).toMatchObject({
      status: "SCHEDULED",
      revision: post.revision + 1,
    });
  });

  it("refuses to schedule a draft without any connection", async () => {
    const { scheduleSocialPost } = await loadService();

    await expect(
      scheduleSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        postId: POST_ID,
        scheduledAt: FUTURE,
        revision: 0,
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: "A social connection is required to schedule a post",
    });
    expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
  });

  it("refuses to schedule a canceled post", async () => {
    socialPostFindFirstMock.mockResolvedValue({
      ...draftPost,
      status: "CANCELED",
      canceledAt: NOW,
    });
    const { scheduleSocialPost } = await loadService();

    await expect(
      scheduleSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        postId: POST_ID,
        scheduledAt: FUTURE,
        socialConnectionId: SOCIAL_CONNECTION_ID,
        revision: 0,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
  });

  it("cancels a scheduled post", async () => {
    socialPostFindFirstMock
      .mockResolvedValueOnce(scheduledPost)
      .mockResolvedValueOnce({
        ...scheduledPost,
        status: "CANCELED",
        canceledAt: NOW,
        revision: 2,
      });
    const { cancelSocialPost } = await loadService();

    const post = await cancelSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      revision: 1,
    });

    expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
      where: { id: POST_ID, revision: 1 },
      data: { status: "CANCELED", canceledAt: NOW, revision: { increment: 1 } },
    });
    expect(post).toMatchObject({
      status: "CANCELED",
      canEdit: false,
      canSchedule: false,
      canCancel: false,
    });
  });

  it("treats canceling an already canceled post as a no-op", async () => {
    socialPostFindFirstMock.mockResolvedValue({
      ...draftPost,
      status: "CANCELED",
      canceledAt: NOW,
      revision: 1,
    });
    const { cancelSocialPost } = await loadService();

    const post = await cancelSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      revision: 0,
    });

    expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    expect(post).toMatchObject({ status: "CANCELED", revision: 1 });
  });

  it.each(["FAILED", "MISSED"] as const)(
    "cancels a %s post",
    async (status) => {
      socialPostFindFirstMock
        .mockResolvedValueOnce({
          ...scheduledPost,
          status,
          lastError: "X rejected the post",
        })
        .mockResolvedValueOnce({
          ...scheduledPost,
          status: "CANCELED",
          canceledAt: NOW,
          revision: 2,
        });
      const { cancelSocialPost } = await loadService();

      const post = await cancelSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        postId: POST_ID,
        revision: 1,
      });

      expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
        where: { id: POST_ID, revision: 1 },
        data: {
          status: "CANCELED",
          canceledAt: NOW,
          revision: { increment: 1 },
        },
      });
      expect(post).toMatchObject({
        status: "CANCELED",
        canEdit: false,
        canSchedule: false,
        canCancel: false,
      });
    },
  );

  it("refuses to cancel a published post", async () => {
    socialPostFindFirstMock.mockResolvedValue({
      ...draftPost,
      status: "PUBLISHED",
      publishedAt: NOW,
    });
    const { cancelSocialPost } = await loadService();

    await expect(
      cancelSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        postId: POST_ID,
        revision: 0,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
  });
  it.each([
    ["Coworker", { coworkerId: "cow_123" }],
    ["Soko Bot", { sokoBotId: "55555555-5555-4555-8555-555555555555" }],
    // ADR 0077: a person's API key, OAuth or MCP token.
    ["user-credential agent", { agent: true }],
  ])("holds a %s draft for approval", async (_actor, creator) => {
    const { createSocialPost } = await loadService();
    await createSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      ...creator,
      text: "Hello",
    });
    expect(socialPostCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "NEEDS_APPROVAL" }),
      }),
    );
  });
  it("records a coworker creator and contextual scheduling user separately", async () => {
    const { createSocialPost } = await loadService();
    await createSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      coworkerId: "cow_123",
      text: "Hello",
      socialConnectionId: SOCIAL_CONNECTION_ID,
      scheduledAt: new Date(NOW.getTime() + 120_000),
    });
    expect(socialPostCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "NEEDS_APPROVAL",
          creatorUserId: null,
          creatorCoworkerId: "cow_123",
          scheduledByUserId: USER_ID,
          scheduledByCoworkerId: "cow_123",
        }),
      }),
    );
  });
  it("records a bot creator while retaining its owner's scheduling authority", async () => {
    const sokoBotId = "55555555-5555-4555-8555-555555555555";
    socialPostCreateMock.mockResolvedValue({
      ...scheduledPost,
      creatorUserId: null,
      creatorUser: null,
      creatorSokoBotId: sokoBotId,
      creatorSokoBot: { id: sokoBotId, name: "Soko" },
    });
    const { createSocialPost } = await loadService();

    const post = await createSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      sokoBotId,
      text: "Hello",
      socialConnectionId: SOCIAL_CONNECTION_ID,
      scheduledAt: FUTURE,
    });

    expect(socialPostCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "NEEDS_APPROVAL",
          creatorUserId: null,
          creatorCoworkerId: null,
          creatorSokoBotId: sokoBotId,
          scheduledByUserId: USER_ID,
          scheduledByCoworkerId: null,
        }),
      }),
    );
    expect(post.creator).toEqual({
      kind: "sokoBot",
      id: sokoBotId,
      name: "Soko",
    });
  });

  it("rejects conflicting bot and coworker authorship before writing", async () => {
    const { createSocialPost } = await loadService();

    await expect(
      createSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        coworkerId: "cow_123",
        sokoBotId: "55555555-5555-4555-8555-555555555555",
        text: "Hello",
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(socialPostCreateMock).not.toHaveBeenCalled();
  });

  it.each([
    "createSocialPost",
    "updateSocialPost",
    "scheduleSocialPost",
    "cancelSocialPost",
    "getSocialPost",
  ] as const)(
    "keeps every %s query inside the supplied transaction",
    async (operation) => {
      const savedPost = { ...scheduledPost, revision: 2 };
      const tx = {
        ...prisma,
        project: {
          ...prisma.project,
          findFirst: vi.fn().mockResolvedValue({ id: PROJECT_ID }),
        },
        projectSocialConnection: {
          ...prisma.projectSocialConnection,
          findFirst: vi.fn().mockResolvedValue(activeConnection),
        },
        socialPost: {
          ...prisma.socialPost,
          create: vi.fn().mockResolvedValue(savedPost),
          findFirst: vi.fn().mockResolvedValue(savedPost),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
      };
      if (operation !== "getSocialPost") {
        tx.socialPost.findFirst.mockResolvedValueOnce(draftPost);
      }
      const service = await loadService();

      const post = await service[operation](
        {
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          postId: POST_ID,
          text: "Hello",
          media: [IMAGE_REF],
          socialConnectionId: SOCIAL_CONNECTION_ID,
          scheduledAt: FUTURE,
          revision: 0,
        },
        tx,
      );

      expect(post.revision).toBe(2);
      expect(tx.project.findFirst).toHaveBeenCalledWith({
        where: { id: PROJECT_ID, workspaceId: WORKSPACE_ID },
        select: {
          id: true,
          closingAt: true,
          closedAt: true,
          testCopyOfProjectId: true,
          workspace: {
            select: {
              organization: { select: { slug: true } },
              id: true,
            },
          },
        },
      });
      expect(projectFindFirstMock).not.toHaveBeenCalled();
      expect(socialConnectionFindFirstMock).not.toHaveBeenCalled();
      expect(socialPostFindFirstMock).not.toHaveBeenCalled();
      expect(socialPostCreateMock).not.toHaveBeenCalled();
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    },
  );
  it("clears delegated scheduler attribution when a human reschedules", async () => {
    const { scheduleSocialPost } = await loadService();
    await scheduleSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      revision: draftPost.revision,
      socialConnectionId: SOCIAL_CONNECTION_ID,
      scheduledAt: new Date(NOW.getTime() + 120_000),
    });
    expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scheduledByUserId: USER_ID,
          scheduledByCoworkerId: null,
        }),
      }),
    );
  });
  it("updates delegation when a coworker edits scheduled content", async () => {
    socialPostFindFirstMock.mockResolvedValue({
      ...draftPost,
      status: "SCHEDULED",
      socialConnectionId: SOCIAL_CONNECTION_ID,
    });
    const { updateSocialPost } = await loadService();
    await updateSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      coworkerId: "cow_123",
      postId: POST_ID,
      revision: draftPost.revision,
      text: "Edited",
    });
    expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scheduledByUserId: USER_ID,
          scheduledByCoworkerId: "cow_123",
        }),
      }),
    );
  });

  // ADR 0077: a Coworker's write never publishes on its own.
  describe("a Coworker change waits for a person's approval", () => {
    const scope = {
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      postId: POST_ID,
    };
    const writtenStatus = () =>
      socialPostUpdateManyMock.mock.calls.at(-1)?.[0].data.status;

    it.each(["DRAFT", "NEEDS_APPROVAL", "SCHEDULED", "FAILED", "MISSED"])(
      "schedules a %s post as Needs approval",
      async (status) => {
        socialPostFindFirstMock.mockResolvedValue({ ...draftPost, status });
        const { scheduleSocialPost } = await loadService();
        await scheduleSocialPost({
          ...scope,
          coworkerId: "cow_123",
          revision: draftPost.revision,
          socialConnectionId: SOCIAL_CONNECTION_ID,
          scheduledAt: FUTURE,
        });
        expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              status: "NEEDS_APPROVAL",
              scheduledAt: FUTURE,
              scheduledByUserId: USER_ID,
              scheduledByCoworkerId: "cow_123",
            }),
          }),
        );
      },
    );

    it.each(["DRAFT", "SCHEDULED", "FAILED", "MISSED"])(
      "edits a %s post into Needs approval",
      async (status) => {
        socialPostFindFirstMock.mockResolvedValue({ ...scheduledPost, status });
        const { updateSocialPost } = await loadService();
        await updateSocialPost({
          ...scope,
          coworkerId: "cow_123",
          revision: scheduledPost.revision,
          text: "Edited",
        });
        expect(writtenStatus()).toBe("NEEDS_APPROVAL");
      },
    );

    it("sends a rescheduled post back to Needs approval", async () => {
      socialPostFindFirstMock.mockResolvedValue(scheduledPost);
      const { updateSocialPost } = await loadService();
      const later = new Date(FUTURE.getTime() + 3_600_000);
      await updateSocialPost({
        ...scope,
        coworkerId: "cow_123",
        revision: scheduledPost.revision,
        scheduledAt: later,
      });
      expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "NEEDS_APPROVAL",
            scheduledAt: later,
          }),
        }),
      );
    });

    it("keeps a person's schedule of a draft Scheduled", async () => {
      const { scheduleSocialPost } = await loadService();
      await scheduleSocialPost({
        ...scope,
        revision: draftPost.revision,
        socialConnectionId: SOCIAL_CONNECTION_ID,
        scheduledAt: FUTURE,
      });
      expect(writtenStatus()).toBe("SCHEDULED");
    });

    it("keeps a person's edit of a Scheduled post Scheduled", async () => {
      socialPostFindFirstMock.mockResolvedValue(scheduledPost);
      const { updateSocialPost } = await loadService();
      await updateSocialPost({
        ...scope,
        revision: scheduledPost.revision,
        text: "Edited",
      });
      expect(writtenStatus()).toBeUndefined();
    });

    it("keeps a person's edit of a draft a draft", async () => {
      const { updateSocialPost } = await loadService();
      await updateSocialPost({
        ...scope,
        revision: draftPost.revision,
        text: "Edited",
      });
      expect(writtenStatus()).toBeUndefined();
    });
  });

  // ADR 0077: a person's API key, OAuth or MCP token is an agent.
  describe("an agent on a person's credential", () => {
    const scope = {
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      agent: true,
    };
    const writtenStatus = () =>
      socialPostUpdateManyMock.mock.calls.at(-1)?.[0].data.status;

    it("holds a scheduled post for approval and credits the person", async () => {
      const { createSocialPost } = await loadService();
      await createSocialPost({
        ...scope,
        text: "Hello",
        socialConnectionId: SOCIAL_CONNECTION_ID,
        scheduledAt: FUTURE,
      });
      expect(socialPostCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "NEEDS_APPROVAL",
            creatorUserId: USER_ID,
            creatorCoworkerId: null,
            scheduledByUserId: USER_ID,
            scheduledByCoworkerId: null,
          }),
        }),
      );
    });

    it("holds a copy for approval", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...scheduledPost,
        status: "PUBLISHED",
        publishedAt: NOW,
      });
      const { duplicateSocialPost } = await loadService();
      await duplicateSocialPost({ ...scope, postId: POST_ID });
      expect(socialPostCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "NEEDS_APPROVAL",
            creatorUserId: USER_ID,
          }),
        }),
      );
    });

    it("schedules a person's draft as Needs approval", async () => {
      const { scheduleSocialPost } = await loadService();
      await scheduleSocialPost({
        ...scope,
        postId: POST_ID,
        revision: draftPost.revision,
        socialConnectionId: SOCIAL_CONNECTION_ID,
        scheduledAt: FUTURE,
      });
      expect(writtenStatus()).toBe("NEEDS_APPROVAL");
    });

    it("edits a Scheduled post into Needs approval", async () => {
      socialPostFindFirstMock.mockResolvedValue(scheduledPost);
      const { updateSocialPost } = await loadService();
      await updateSocialPost({
        ...scope,
        postId: POST_ID,
        revision: scheduledPost.revision,
        text: "Edited",
      });
      expect(writtenStatus()).toBe("NEEDS_APPROVAL");
    });
  });

  it("copies a published post into a new draft without the provider id", async () => {
    const published = {
      ...scheduledPost,
      status: "PUBLISHED",
      text: "Winner",
      firstComment: "#winner",
      media: [IMAGE_REF],
      publishedAt: NOW,
      publishedExternalId: "1907",
      publishedUrl: "https://x.com/sokosumi/status/1907",
    };
    socialPostFindFirstMock.mockResolvedValue(published);
    socialPostCreateMock.mockResolvedValue({
      ...draftPost,
      id: "55555555-5555-4555-8555-555555555555",
      text: "Winner",
      firstComment: "#winner",
      media: [IMAGE_REF],
      socialConnectionId: SOCIAL_CONNECTION_ID,
      socialConnection: scheduledPost.socialConnection,
    });
    const { duplicateSocialPost } = await loadService();

    const post = await duplicateSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      postId: POST_ID,
    });

    expect(socialPostCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          socialConnectionId: SOCIAL_CONNECTION_ID,
          provider: "x",
          text: "Winner",
          firstComment: "#winner",
          media: [IMAGE_REF],
          quotedPostId: null,
          needsAttentionReason: null,
          status: "DRAFT",
          creatorUserId: USER_ID,
          creatorCoworkerId: null,
        },
      }),
    );
    expect(post).toMatchObject({
      id: "55555555-5555-4555-8555-555555555555",
      status: "DRAFT",
      text: "Winner",
      firstComment: "#winner",
      canDuplicate: false,
      publishedExternalId: null,
      scheduledAt: null,
    });
  });

  it.each(["FAILED", "MISSED"] as const)(
    "duplicates a %s post",
    async (status) => {
      socialPostFindFirstMock.mockResolvedValue({
        ...scheduledPost,
        status,
        lastError: "gone",
      });
      socialPostCreateMock.mockResolvedValue(draftPost);
      const { duplicateSocialPost } = await loadService();

      await duplicateSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        postId: POST_ID,
      });

      expect(socialPostCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "DRAFT",
            text: scheduledPost.text,
            socialConnectionId: SOCIAL_CONNECTION_ID,
          }),
        }),
      );
    },
  );

  it.each(["DRAFT", "SCHEDULED", "PUBLISHING", "CANCELED"] as const)(
    "rejects duplicating a %s post",
    async (status) => {
      socialPostFindFirstMock.mockResolvedValue({ ...draftPost, status });
      const { duplicateSocialPost } = await loadService();

      await expect(
        duplicateSocialPost({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          organizationId: null,
          userId: USER_ID,
          postId: POST_ID,
        }),
      ).rejects.toMatchObject({
        status: 409,
        message: "Only a published, failed, or missed post can be duplicated",
      });
      expect(socialPostCreateMock).not.toHaveBeenCalled();
    },
  );

  it("keeps the provider when the account is gone or disconnected", async () => {
    socialPostFindFirstMock.mockResolvedValue({
      ...scheduledPost,
      status: "PUBLISHED",
      provider: "x",
      socialConnection: {
        ...scheduledPost.socialConnection,
        status: "disconnected",
      },
    });
    socialPostCreateMock.mockResolvedValue({
      ...draftPost,
      provider: "x",
    });
    const { duplicateSocialPost } = await loadService();

    await duplicateSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      postId: POST_ID,
    });

    expect(socialPostCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          provider: "x",
          socialConnectionId: null,
        }),
      }),
    );
  });

  it("records a coworker as the draft creator", async () => {
    socialPostFindFirstMock.mockResolvedValue({
      ...scheduledPost,
      status: "PUBLISHED",
    });
    socialPostCreateMock.mockResolvedValue({
      ...draftPost,
      creatorUserId: null,
      creatorCoworkerId: "cow_123",
      creatorUser: null,
      creatorCoworker: { id: "cow_123", name: "Scout" },
    });
    const { duplicateSocialPost } = await loadService();

    const post = await duplicateSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      coworkerId: "cow_123",
      postId: POST_ID,
    });

    expect(socialPostCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          creatorUserId: null,
          creatorCoworkerId: "cow_123",
        }),
      }),
    );
    expect(post.creator).toEqual({
      kind: "coworker",
      id: "cow_123",
      name: "Scout",
    });
  });

  const accountPost = {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    connectionId: SOCIAL_CONNECTION_ID,
    externalId: "1907",
    text: "Winner on the feed",
    connection: {
      project,
      id: SOCIAL_CONNECTION_ID,
      status: "active",
      provider: "x",
    },
  };

  it("recycles a matching published post through duplicate", async () => {
    const published = {
      ...scheduledPost,
      status: "PUBLISHED",
      text: "Winner on the feed",
      publishedExternalId: "1907",
    };
    socialAccountPostFindFirstMock.mockResolvedValue(accountPost);
    socialPostFindFirstMock
      .mockResolvedValueOnce({ id: POST_ID })
      .mockResolvedValueOnce(published);
    socialPostCreateMock.mockResolvedValue({
      ...draftPost,
      id: "55555555-5555-4555-8555-555555555555",
      text: "Winner on the feed",
      socialConnectionId: SOCIAL_CONNECTION_ID,
      socialConnection: scheduledPost.socialConnection,
    });
    const { recycleSocialAccountPost } = await loadService();

    const post = await recycleSocialAccountPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      accountPostId: accountPost.id,
    });

    expect(post).toMatchObject({
      status: "DRAFT",
      text: "Winner on the feed",
      publishedExternalId: null,
    });
  });

  it("recycles imported text when no Sokosumi post matches", async () => {
    socialAccountPostFindFirstMock.mockResolvedValue(accountPost);
    socialPostFindFirstMock.mockResolvedValue(null);
    socialPostCreateMock.mockResolvedValue({
      ...draftPost,
      text: "Winner on the feed",
      socialConnectionId: SOCIAL_CONNECTION_ID,
      socialConnection: scheduledPost.socialConnection,
    });
    const { recycleSocialAccountPost } = await loadService();

    await recycleSocialAccountPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      accountPostId: accountPost.id,
    });

    expect(socialPostCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          text: "Winner on the feed",
          socialConnectionId: SOCIAL_CONNECTION_ID,
          status: "DRAFT",
        }),
      }),
    );
  });

  it("schedules the recycled draft when a delay is chosen", async () => {
    socialAccountPostFindFirstMock.mockResolvedValue(accountPost);
    socialPostFindFirstMock.mockResolvedValue({
      ...draftPost,
      text: "Winner on the feed",
      socialConnectionId: SOCIAL_CONNECTION_ID,
      socialConnection: scheduledPost.socialConnection,
    });
    socialPostFindFirstMock.mockResolvedValueOnce(null);
    socialPostCreateMock.mockResolvedValue({
      ...draftPost,
      text: "Winner on the feed",
      socialConnectionId: SOCIAL_CONNECTION_ID,
      socialConnection: scheduledPost.socialConnection,
    });
    socialPostUpdateManyMock.mockResolvedValue({ count: 1 });
    const { recycleSocialAccountPost } = await loadService();

    await recycleSocialAccountPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      accountPostId: accountPost.id,
      delayDays: 7,
      timezone: "Europe/Zurich",
    });

    expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "SCHEDULED",
          timezone: "Europe/Zurich",
        }),
      }),
    );
  });

  it("rejects a missing Performance post", async () => {
    socialAccountPostFindFirstMock.mockResolvedValue(null);
    const { recycleSocialAccountPost } = await loadService();
    await expect(
      recycleSocialAccountPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        accountPostId: accountPost.id,
      }),
    ).rejects.toThrow("Performance post not found");
  });

  it("clears retry state when a scheduled post is edited after a failed attempt", async () => {
    socialPostFindFirstMock.mockResolvedValue({
      ...scheduledPost,
      lastError: "X is unavailable",
      attemptCount: 2,
      nextAttemptAt: FUTURE,
    });
    const { updateSocialPost } = await loadService();

    await updateSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      postId: POST_ID,
      revision: scheduledPost.revision,
      text: "Fixed copy",
    });

    expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          text: "Fixed copy",
          lastError: null,
          attemptCount: 0,
          nextAttemptAt: null,
        }),
      }),
    );
    expect(socialPostUpdateManyMock.mock.calls[0]?.[0].data).not.toHaveProperty(
      "scheduledAt",
    );
  });

  it("moves a past-due scheduled post to now when it is edited", async () => {
    const pastDue = new Date(NOW.getTime() - 70 * 60_000);
    socialPostFindFirstMock.mockResolvedValue({
      ...scheduledPost,
      scheduledAt: pastDue,
      lastError: "X is unavailable",
      attemptCount: 2,
      nextAttemptAt: FUTURE,
    });
    const { updateSocialPost } = await loadService();

    await updateSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      postId: POST_ID,
      revision: scheduledPost.revision,
      text: "Fixed copy",
    });

    expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          text: "Fixed copy",
          lastError: null,
          attemptCount: 0,
          nextAttemptAt: null,
          scheduledAt: NOW,
        }),
      }),
    );
  });

  it("refuses to reset an overdue scheduled slot or move quotes when forbidOverdueScheduledReset is set and the clock crosses the deadline under lock", async () => {
    const slot = new Date(NOW.getTime() + 1_000);
    const quoteSlot = new Date(NOW.getTime() + 2_000);
    const afterDeadline = new Date(NOW.getTime() + 10_000);
    const quoteId = "55555555-5555-4555-8555-555555555555";
    const duePost = {
      ...scheduledPost,
      scheduledAt: slot,
      nextAttemptAt: null,
    };
    socialPostFindFirstMock.mockResolvedValue(duePost);
    socialPostFindManyMock.mockImplementation(async ({ where }) =>
      where.quotedPostId === POST_ID
        ? [{ id: quoteId, scheduledAt: quoteSlot }]
        : [],
    );

    const { OverdueScheduledPostResetError, updateSocialPost } =
      await loadService();

    // Advance the clock across the deadline while acquiring the Project lock.
    queryRawMock.mockImplementationOnce(async () => {
      vi.setSystemTime(afterDeadline);
      return [{ id: PROJECT_ID }];
    });

    await expect(
      updateSocialPost({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: null,
        userId: USER_ID,
        postId: POST_ID,
        revision: scheduledPost.revision,
        text: "Updated copy after web read",
        forbidOverdueScheduledReset: true,
      }),
    ).rejects.toThrow(OverdueScheduledPostResetError);

    // Neither the post nor its dependent quote may be updated or moved.
    expect(socialPostUpdateManyMock).not.toHaveBeenCalled();

    // Control: without forbidOverdueScheduledReset, the same clock crossing
    // resets the post's scheduledAt to now and moves the dependent quote.
    vi.setSystemTime(NOW);
    queryRawMock.mockImplementationOnce(async () => {
      vi.setSystemTime(afterDeadline);
      return [{ id: PROJECT_ID }];
    });
    await updateSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      postId: POST_ID,
      revision: scheduledPost.revision,
      text: "Human edit past deadline",
    });
    expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: quoteId },
        data: expect.objectContaining({
          scheduledAt: new Date(afterDeadline.getTime() + 1_000),
        }),
      }),
    );
    expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scheduledAt: afterDeadline,
        }),
      }),
    );

    // Still-future slot with forbidOverdueScheduledReset succeeds without resetting scheduledAt or moving quotes.
    socialPostUpdateManyMock.mockClear();
    vi.setSystemTime(NOW);
    await updateSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: null,
      userId: USER_ID,
      postId: POST_ID,
      revision: scheduledPost.revision,
      text: "Updated copy well before deadline",
      forbidOverdueScheduledReset: true,
    });
    expect(socialPostUpdateManyMock).toHaveBeenCalledTimes(1);
    expect(socialPostUpdateManyMock.mock.calls[0]?.[0].data).not.toHaveProperty(
      "scheduledAt",
    );
  });

  it("keeps needs-approval when a time is set", async () => {
    const pending = { ...scheduledPost, status: "NEEDS_APPROVAL", revision: 2 };
    socialPostFindFirstMock
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce({ ...pending, revision: 3 });
    const { scheduleSocialPost } = await loadService();

    const post = await scheduleSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      scheduledAt: FUTURE,
      timezone: "Europe/Zurich",
      revision: 2,
    });

    expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "NEEDS_APPROVAL" }),
      }),
    );
    expect(post).toMatchObject({
      status: "NEEDS_APPROVAL",
      canApprove: true,
      canPublishNow: false,
    });
  });

  it("approves a pending post with a future time into scheduled", async () => {
    const pending = { ...scheduledPost, status: "NEEDS_APPROVAL", revision: 2 };
    socialPostFindFirstMock
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce({
        ...pending,
        status: "SCHEDULED",
        scheduledByUserId: USER_ID,
        scheduledByCoworkerId: null,
        revision: 3,
      });
    const { approveSocialPost } = await loadService();

    const post = await approveSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      revision: 2,
    });

    expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
      where: { id: POST_ID, revision: 2 },
      data: {
        status: "SCHEDULED",
        scheduledByUserId: USER_ID,
        scheduledByCoworkerId: null,
        revision: { increment: 1 },
      },
    });
    expect(post).toMatchObject({
      status: "SCHEDULED",
      canApprove: false,
      canPublishNow: true,
    });
  });

  it("approves a pending post without a future time into a draft", async () => {
    const pending = {
      ...draftPost,
      status: "NEEDS_APPROVAL",
      scheduledAt: null,
    };
    socialPostFindFirstMock
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce({ ...draftPost, revision: 1 });
    const { approveSocialPost } = await loadService();

    const post = await approveSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      revision: 0,
    });

    expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
      where: { id: POST_ID, revision: 0 },
      data: {
        status: "DRAFT",
        revision: { increment: 1 },
      },
    });
    expect(post).toMatchObject({ status: "DRAFT", canApprove: false });
  });

  it("rejects a pending post by canceling it", async () => {
    const pending = { ...draftPost, status: "NEEDS_APPROVAL" };
    socialPostFindFirstMock
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce({
        ...pending,
        status: "CANCELED",
        canceledAt: NOW,
        revision: 1,
      });
    const { rejectSocialPost } = await loadService();

    const post = await rejectSocialPost({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      revision: 0,
    });

    expect(socialPostUpdateManyMock).toHaveBeenCalledWith({
      where: { id: POST_ID, revision: 0 },
      data: {
        status: "CANCELED",
        canceledAt: NOW,
        revision: { increment: 1 },
      },
    });
    expect(post).toMatchObject({
      status: "CANCELED",
      canApprove: false,
      canReject: false,
    });
  });

  it.each(["approveSocialPost", "rejectSocialPost"] as const)(
    "refuses to %s a draft",
    async (operation) => {
      const service = await loadService();

      await expect(
        service[operation]({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          postId: POST_ID,
          revision: 0,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    },
  );
});
