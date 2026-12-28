import type { SocialPostThreadPart } from "@sokosumi/database";
import {
  SOCIAL_POST_TEXT_LIMITS,
  SOCIAL_PUBLIC_PROVIDERS,
  type SocialPostProvider,
} from "@sokosumi/utils";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { ComposioApiError } from "@/clients/composio.client";
import {
  ComposioPublishOutcomeUnknownError,
  ComposioToolError,
} from "@/clients/social-post-providers/tools";
import { forbidden } from "@/helpers/error";
import { summarizeSocialPostThread } from "@/helpers/social-post-thread";
import prisma from "@/lib/db/prisma";
import { forgetEvalWorkspaces } from "@/lib/evals/eval-guard";
import {
  causeMessage,
  coreLogEvents,
  expectCoreLog,
  expectCoreLogWhys,
} from "@/test/core-log";

const {
  publishingAccessMock,
  attemptFindFirstMock,
  attemptAggregateMock,
  attemptCreateMock,
  attemptUpdateMock,
  getSocialPostMock,
  publishFirstCommentMock,
  publishXPostMock,
  socialPostFindFirstMock,
  socialPostFindManyMock,
  socialPostUpdateManyMock,
  threadPartUpdateMock,
  connectionUpdateManyMock,
  projectFindFirstMock,
  projectFindManyMock,
  isCmoSubscribedMock,
  queryRawMock,
  transactionMock,
  ssrfSafeFetchMock,
  resolveXSubscriptionTypeMock,
  recordAdEventsMock,
  evalLaneFindManyMock,
  evalLaneFindUniqueMock,
} = vi.hoisted(() => ({
  publishingAccessMock: vi.fn(),
  evalLaneFindManyMock: vi.fn(),
  evalLaneFindUniqueMock: vi.fn(),
  attemptFindFirstMock: vi.fn(),
  attemptAggregateMock: vi.fn(),
  attemptCreateMock: vi.fn(),
  attemptUpdateMock: vi.fn(),
  getSocialPostMock: vi.fn(),
  publishFirstCommentMock: vi.fn(),
  publishXPostMock: vi.fn(),
  socialPostFindFirstMock: vi.fn(),
  socialPostFindManyMock: vi.fn(),
  socialPostUpdateManyMock: vi.fn(),
  threadPartUpdateMock: vi.fn(),
  connectionUpdateManyMock: vi.fn(),
  projectFindFirstMock: vi.fn(),
  projectFindManyMock: vi.fn(),
  isCmoSubscribedMock: vi.fn(),
  queryRawMock: vi.fn(),
  transactionMock: vi.fn(),
  ssrfSafeFetchMock: vi.fn(),
  resolveXSubscriptionTypeMock: vi.fn(),
  recordAdEventsMock: vi.fn(),
}));

vi.mock("@/services/social-studio-events.service", () => ({
  recordSocialStudioAdEvents: recordAdEventsMock,
}));

vi.mock("@/services/x-subscription-tier.service", () => ({
  resolveXSubscriptionType: resolveXSubscriptionTypeMock,
}));

vi.mock("@sokosumi/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: ssrfSafeFetchMock,
}));

vi.mock("@/helpers/social-post-access", () => ({
  requireSocialPostPublishingAccess: publishingAccessMock,
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    project: { findFirst: projectFindFirstMock, findMany: projectFindManyMock },
    $queryRaw: queryRawMock,
    $transaction: transactionMock,
    socialPost: {
      findFirst: socialPostFindFirstMock,
      findMany: socialPostFindManyMock,
      updateMany: socialPostUpdateManyMock,
    },
    projectSocialConnection: { updateMany: connectionUpdateManyMock },
    socialPostPublishAttempt: {
      findFirst: attemptFindFirstMock,
      aggregate: attemptAggregateMock,
      create: attemptCreateMock,
      update: attemptUpdateMock,
    },
    socialPostThreadPart: { update: threadPartUpdateMock },
    evalLane: {
      findMany: evalLaneFindManyMock,
      findUnique: evalLaneFindUniqueMock,
    },
  },
}));

vi.mock("@/clients/social-post-providers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/social-post-providers")>()),
  publishSocialPostToProvider: publishXPostMock,
}));

const findYouTubeUploadMock = vi.hoisted(() => vi.fn());
vi.mock("@/clients/social-post-providers/youtube", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/clients/social-post-providers/youtube")
  >()),
  findYouTubeUpload: findYouTubeUploadMock,
}));

vi.mock("@/clients/social-post-providers/first-comment", () => ({
  publishSocialPostFirstComment: publishFirstCommentMock,
}));

const memberMock = vi.hoisted(() => vi.fn());
vi.mock("@/services/cmo-cuso.service", async (original) => ({
  ...(await original<typeof import("@/services/cmo-cuso.service")>()),
  findCusoOverviewForMember: memberMock,
}));
vi.mock("@/services/cmo-billing.service", () => ({
  isCmoSubscribed: isCmoSubscribedMock,
}));
vi.mock("@/services/social-posts.service", () => ({
  getSocialPost: getSocialPostMock,
}));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const SOCIAL_CONNECTION_ID = "33333333-3333-4333-8333-333333333333";
const POST_ID = "44444444-4444-4444-8444-444444444444";
const ATTEMPT_ID = "55555555-5555-4555-8555-555555555555";
const USER_ID = "user_123";
const NOW = new Date("2026-09-15T10:00:00.000Z");
const SCHEDULED_AT = new Date("2026-09-15T09:59:00.000Z");

const activeConnection = {
  id: SOCIAL_CONNECTION_ID,
  provider: "x",
  status: "active",
  composioConnectedAccountId: "ca_123",
  externalAccountId: "x_account",
  externalHandle: "sokosumi",
  subscriptionType: "Premium",
};

const IMAGE_REF = {
  pathname: "drive/users/user_123/launch.png",
  fileUrl:
    "https://store.public.blob.vercel-storage.com/drive/users/user_123/launch.png",
  name: "launch.png",
  size: 3,
  mimeType: "image/png",
  kind: "image",
};

const CLIP_REF = {
  pathname: "drive/users/user_123/clip.mp4",
  fileUrl:
    "https://store.public.blob.vercel-storage.com/drive/users/user_123/clip.mp4",
  name: "clip.mp4",
  size: 3,
  mimeType: "video/mp4",
  kind: "video",
};

function mediaResponse(
  body: Uint8Array<ArrayBuffer>,
  contentType: string | null,
  status = 200,
): Response {
  const headers = new Headers();
  if (contentType) headers.set("content-type", contentType);
  return new Response(status === 204 ? null : body, { status, headers });
}

const duePost = {
  project: { workspace: { organization: null } },
  id: POST_ID,
  projectId: PROJECT_ID,
  workspaceId: WORKSPACE_ID,
  provider: "x",
  text: "Hello world",
  firstComment: null,
  media: [],
  threadParts: [],
  publishedExternalId: null,
  quotedPostId: null,
  needsAttentionReason: null,
  publishingThreadPartPosition: null,
  status: "SCHEDULED",
  scheduledAt: SCHEDULED_AT,
  attemptCount: 0,
  nextAttemptAt: null,
  leaseToken: null,
  leaseExpiresAt: null,
  revision: 1,
  socialConnection: activeConnection,
};

const syncContext = {
  abortSignal: new AbortController().signal,
  deadlineMs: NOW.getTime() + 60_000,
  shouldContinue: () => true,
};

const ALL_PROVIDERS = Object.keys(
  SOCIAL_POST_TEXT_LIMITS,
) as SocialPostProvider[];

const DISABLED_PROVIDERS = [["tiktok", "TikTok"]] as const;

async function loadService() {
  return import("./social-post-publisher.service");
}

function claimCall() {
  return socialPostUpdateManyMock.mock.calls[0]?.[0];
}

function settleCall() {
  return socialPostUpdateManyMock.mock.calls[1]?.[0];
}

describe("social post publisher service", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    evalLaneFindManyMock.mockResolvedValue([]);
    evalLaneFindUniqueMock.mockResolvedValue(null);
    vi.setSystemTime(NOW);
    resolveXSubscriptionTypeMock.mockImplementation(
      async (connection) => connection.subscriptionType ?? null,
    );
    projectFindFirstMock.mockResolvedValue({
      id: PROJECT_ID,
      closingAt: null,
      closedAt: null,
    });
    queryRawMock.mockResolvedValue([{ id: PROJECT_ID }]);
    transactionMock.mockImplementation(async (callback) =>
      callback({ ...prisma }),
    );
    socialPostFindFirstMock
      .mockResolvedValueOnce(duePost)
      .mockResolvedValue(null);
    socialPostUpdateManyMock.mockResolvedValue({ count: 1 });
    socialPostFindManyMock.mockResolvedValue([]);
    // No Cuso's Project has a post due: nothing is held.
    projectFindManyMock.mockResolvedValue([]);
    connectionUpdateManyMock.mockResolvedValue({ count: 1 });
    attemptFindFirstMock.mockResolvedValue(null);
    attemptAggregateMock.mockResolvedValue({ _max: { attempt: null } });
    attemptCreateMock.mockResolvedValue({ id: ATTEMPT_ID });
    attemptUpdateMock.mockResolvedValue({ id: ATTEMPT_ID });
    publishXPostMock.mockResolvedValue({
      externalId: "1907",
      publishedUrl: "https://x.com/sokosumi/status/1907",
      toolSlug: "TWITTER_CREATION_OF_A_POST",
    });
    publishFirstCommentMock.mockResolvedValue("sent");
    findYouTubeUploadMock.mockResolvedValue(null);
    getSocialPostMock.mockResolvedValue({ id: POST_ID, status: "PUBLISHED" });
    ssrfSafeFetchMock.mockImplementation(async () =>
      mediaResponse(new Uint8Array([1, 2, 3]), "image/png"),
    );
  });

  describe("a Cuso paused without a CMO plan", () => {
    const PAUSED_PROJECT_ID = "99999999-9999-4999-8999-999999999999";

    it("holds his posts: none is claimed, attempted or failed", async () => {
      projectFindManyMock.mockResolvedValue([{ id: PAUSED_PROJECT_ID }]);
      isCmoSubscribedMock.mockResolvedValue(false);
      socialPostFindFirstMock.mockReset().mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        claimed: 0,
        failed: 0,
      });
      // One gate per Project, not per post.
      expect(isCmoSubscribedMock).toHaveBeenCalledExactlyOnceWith({
        projectId: PAUSED_PROJECT_ID,
      });
      expect(projectFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            sokoBots: { some: expect.objectContaining({ archivedAt: null }) },
          }),
        }),
      );
      const claimed = socialPostFindFirstMock.mock.calls[0]?.[0].where;
      expect(claimed.OR[0]).toMatchObject({
        status: "SCHEDULED",
        projectId: { notIn: [PAUSED_PROJECT_ID] },
      });
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(publishXPostMock).not.toHaveBeenCalled();
    });

    it("claims the posts of a Cuso who may work, and of a Project without one", async () => {
      projectFindManyMock.mockResolvedValue([{ id: PROJECT_ID }]);
      isCmoSubscribedMock.mockResolvedValue(true);
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        published: 1,
      });
      const claimed = socialPostFindFirstMock.mock.calls[0]?.[0].where;
      expect(claimed.OR[0].projectId).toBeUndefined();
    });

    const publishNowInput = {
      projectId: PAUSED_PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      postId: POST_ID,
      userId: USER_ID,
      revision: 1,
    };

    it("refuses publish now with the paused reason and leaves the post as it was", async () => {
      projectFindManyMock.mockResolvedValue([{ id: PAUSED_PROJECT_ID }]);
      isCmoSubscribedMock.mockResolvedValue(false);
      const { publishSocialPostNow } = await loadService();

      await expect(publishSocialPostNow(publishNowInput)).rejects.toMatchObject(
        { status: 409, message: "Cuso is paused until a CMO plan is paid" },
      );
      // The scheduler's gate, asked about this Project of this Workspace only.
      expect(projectFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: PAUSED_PROJECT_ID,
            workspaceId: WORKSPACE_ID,
            sokoBots: { some: expect.objectContaining({ archivedAt: null }) },
          }),
        }),
      );
      expect(isCmoSubscribedMock).toHaveBeenCalledExactlyOnceWith({
        projectId: PAUSED_PROJECT_ID,
      });
      expect(transactionMock).not.toHaveBeenCalled();
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(publishXPostMock).not.toHaveBeenCalled();
    });

    it("publishes now for a Cuso the gate lets work", async () => {
      projectFindManyMock.mockResolvedValue([{ id: PAUSED_PROJECT_ID }]);
      isCmoSubscribedMock.mockResolvedValue(true);
      const { publishSocialPostNow } = await loadService();

      await publishSocialPostNow(publishNowInput);
      expect(publishXPostMock).toHaveBeenCalledOnce();
    });

    it("misses a post whose time passed by over an hour while he was paused, so the person decides", async () => {
      // Resumed: he may work again, and the post is two hours late.
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce({
          ...duePost,
          scheduledAt: new Date(NOW.getTime() - 2 * 60 * 60_000),
        })
        .mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        missed: 1,
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(settleCall()).toMatchObject({ data: { status: "MISSED" } });
    });
  });

  describe("X quote publishing", () => {
    const TARGET_ID = "77777777-7777-4777-8777-777777777777";
    const quotePost = { ...duePost, quotedPostId: TARGET_ID };
    const target = {
      status: "PUBLISHED",
      publishedExternalId: "1906",
      publishedAt: NOW,
    };

    function prepare(
      dependency: {
        status: string;
        publishedExternalId: string | null;
        publishedAt?: Date | null;
      } | null,
      post = quotePost,
    ) {
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce(post)
        .mockResolvedValueOnce(dependency)
        .mockResolvedValue(null);
    }

    it("publishes with the quoted post's stored X id", async () => {
      prepare(target);
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        published: 1,
      });
      expect(publishXPostMock).toHaveBeenCalledWith(
        expect.objectContaining({ quoteExternalId: "1906" }),
      );
      expect(recordAdEventsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          postId: POST_ID,
          type: "posted",
          media: [],
        }),
      );
    });

    it("also publishes now once the target has a confirmed X id", async () => {
      socialPostFindFirstMock
        .mockReset()
        .mockImplementation(async ({ where }) =>
          where.id === TARGET_ID
            ? { ...target, id: TARGET_ID, provider: "x", quotedPostId: null }
            : quotePost,
        );
      const { publishSocialPostNow } = await loadService();
      await publishSocialPostNow({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        postId: POST_ID,
        userId: USER_ID,
        revision: 1,
      });
      expect(publishXPostMock).toHaveBeenCalledWith(
        expect.objectContaining({ quoteExternalId: "1906" }),
      );
    });

    it("refuses to publish now a video held for Alexa", async () => {
      socialPostFindFirstMock.mockReset().mockResolvedValue({
        ...duePost,
        planning: {
          humanReview: {
            status: "flagged",
            reviewerName: "Studio review",
            reviewedAt: NOW.toISOString(),
            findings: ["Frozen presenter"],
          },
        },
      });
      const { publishSocialPostNow } = await loadService();
      await expect(
        publishSocialPostNow({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          postId: POST_ID,
          userId: USER_ID,
          revision: 1,
        }),
      ).rejects.toMatchObject({
        status: 409,
        message: "Alexa is checking this post before it goes out.",
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
    });

    it("flags dependent quotes immediately when their target fails before its first part", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      socialPostFindManyMock.mockResolvedValue([
        { id: TARGET_ID, status: "SCHEDULED" },
      ]);
      publishXPostMock.mockRejectedValueOnce(
        new ComposioToolError({
          message: "X refused",
          providerStatus: 400,
          providerMessage: "Rejected",
        }),
      );
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
      });
      expect(socialPostUpdateManyMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            quotedPostId: POST_ID,
            publishedExternalId: null,
          }),
          data: expect.objectContaining({
            status: "FAILED",
            needsAttentionReason: "The post it quotes failed to publish",
          }),
        }),
      );
    });

    it("defers without consuming attempts, then publishes after the target becomes live", async () => {
      prepare({ status: "SCHEDULED", publishedExternalId: null });
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        retried: 1,
        failed: 0,
      });
      expect(settleCall().data).toMatchObject({
        status: "SCHEDULED",
        nextAttemptAt: new Date(NOW.getTime() + 60_000),
      });
      expect(settleCall().data).not.toHaveProperty("attemptCount");
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(recordAdEventsMock).not.toHaveBeenCalled();
      vi.setSystemTime(new Date(NOW.getTime() + 60_000));
      prepare(target);
      expect(
        await publishDueSocialPosts({
          ...syncContext,
          deadlineMs: Date.now() + 60_000,
        }),
      ).toMatchObject({ published: 1 });
      expect(publishXPostMock).toHaveBeenCalledTimes(1);
    });

    it.each(["FAILED", "MISSED", "CANCELED", "DRAFT"])(
      "needs attention when its target is %s without a head",
      async (status) => {
        prepare({ status, publishedExternalId: null });
        const { publishDueSocialPosts } = await loadService();
        expect(await publishDueSocialPosts(syncContext)).toMatchObject({
          failed: 1,
          published: 0,
        });
        expect(settleCall().data).toMatchObject({
          status: "FAILED",
          needsAttentionReason: ["CANCELED", "DRAFT"].includes(status)
            ? "The quoted post was cancelled"
            : "The post it quotes failed to publish",
        });
        expect(publishXPostMock).not.toHaveBeenCalled();
      },
    );

    it("quotes the head of a partially failed thread", async () => {
      prepare({ status: "FAILED", publishedExternalId: "1906" });
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        published: 1,
      });
      expect(publishXPostMock).toHaveBeenCalledWith(
        expect.objectContaining({ quoteExternalId: "1906" }),
      );
    });

    it("waits past a week without failing, then publishes when the target becomes live", async () => {
      vi.setSystemTime(new Date(SCHEDULED_AT.getTime() + 7 * 24 * 60 * 60_000));
      prepare({ status: "NEEDS_APPROVAL", publishedExternalId: null });
      const { publishDueSocialPosts } = await loadService();
      const context = { ...syncContext, deadlineMs: Date.now() + 60_000 };
      expect(await publishDueSocialPosts(context)).toMatchObject({
        failed: 0,
        missed: 0,
        retried: 1,
      });
      expect(settleCall().data).not.toHaveProperty("attemptCount");
      expect(attemptCreateMock).not.toHaveBeenCalled();
      prepare(target);
      expect(await publishDueSocialPosts(context)).toMatchObject({
        published: 1,
        failed: 0,
        missed: 0,
      });
      expect(publishXPostMock).toHaveBeenCalledWith(
        expect.objectContaining({ quoteExternalId: "1906" }),
      );
    });

    it("keeps the missed rule when the quoted post was already live at the planned time", async () => {
      vi.setSystemTime(new Date(SCHEDULED_AT.getTime() + 7 * 24 * 60 * 60_000));
      prepare({
        ...target,
        publishedAt: new Date(SCHEDULED_AT.getTime() - 60_000),
      });
      const { publishDueSocialPosts } = await loadService();
      expect(
        await publishDueSocialPosts({
          ...syncContext,
          deadlineMs: Date.now() + 60_000,
        }),
      ).toMatchObject({ missed: 1, published: 0 });
      expect(publishXPostMock).not.toHaveBeenCalled();
    });

    it("publishes on the first check if the quoted post only became live after the planned time", async () => {
      vi.setSystemTime(new Date(SCHEDULED_AT.getTime() + 7 * 24 * 60 * 60_000));
      prepare({ ...target, publishedAt: new Date(Date.now() - 60_000) });
      const { publishDueSocialPosts } = await loadService();
      expect(
        await publishDueSocialPosts({
          ...syncContext,
          deadlineMs: Date.now() + 60_000,
        }),
      ).toMatchObject({ published: 1, missed: 0 });
    });

    it("keeps a recorded dependency wait exempt even when the head's publication time is unavailable", async () => {
      vi.setSystemTime(new Date(SCHEDULED_AT.getTime() + 7 * 24 * 60 * 60_000));
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce({
          ...quotePost,
          nextAttemptAt: new Date(Date.now() - 60_000),
        })
        .mockResolvedValueOnce({ ...target, publishedAt: null })
        .mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();
      expect(
        await publishDueSocialPosts({
          ...syncContext,
          deadlineMs: Date.now() + 60_000,
        }),
      ).toMatchObject({ published: 1, missed: 0 });
    });

    it("retains provider retries after an unlimited dependency wait", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      vi.setSystemTime(new Date(SCHEDULED_AT.getTime() + 7 * 24 * 60 * 60_000));
      prepare(target);
      publishXPostMock.mockRejectedValueOnce(
        new ComposioApiError(503, undefined, "Unavailable"),
      );
      const { publishDueSocialPosts } = await loadService();
      expect(
        await publishDueSocialPosts({
          ...syncContext,
          deadlineMs: Date.now() + 60_000,
        }),
      ).toMatchObject({ retried: 1, failed: 0, missed: 0 });
      expect(settleCall().data).toMatchObject({
        status: "SCHEDULED",
        attemptCount: 1,
      });
    });

    it.each([1, 16])(
      "starts a delayed quote's provider retry window at its first publish attempt (%i minutes ago)",
      async (minutes) => {
        vi.setSystemTime(
          new Date(SCHEDULED_AT.getTime() + 7 * 24 * 60 * 60_000),
        );
        prepare(target, { ...quotePost, attemptCount: 1 });
        attemptFindFirstMock.mockResolvedValue({
          startedAt: new Date(Date.now() - minutes * 60_000),
        });
        const { publishDueSocialPosts } = await loadService();
        expect(
          await publishDueSocialPosts({
            ...syncContext,
            deadlineMs: Date.now() + 60_000,
          }),
        ).toMatchObject(minutes === 1 ? { published: 1 } : { failed: 1 });
        expect(attemptFindFirstMock).toHaveBeenCalledWith({
          where: { socialPostId: POST_ID },
          orderBy: { attempt: "desc" },
          skip: 0,
          select: { startedAt: true },
        });
      },
    );

    it("fails with the existing reason if the target fails after a long wait", async () => {
      vi.setSystemTime(new Date(SCHEDULED_AT.getTime() + 7 * 24 * 60 * 60_000));
      prepare({ status: "FAILED", publishedExternalId: null });
      const { publishDueSocialPosts } = await loadService();
      expect(
        await publishDueSocialPosts({
          ...syncContext,
          deadlineMs: Date.now() + 60_000,
        }),
      ).toMatchObject({ failed: 1, retried: 0 });
      expect(settleCall().data).toMatchObject({
        lastError: "The post it quotes failed to publish",
        needsAttentionReason: "The post it quotes failed to publish",
      });
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it("recovers a lease lost during a dependency check without failing the quote", async () => {
      prepare(
        { status: "SCHEDULED", publishedExternalId: null },
        { ...quotePost, status: "PUBLISHING", leaseExpiresAt: null },
      );
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        retried: 1,
        failed: 0,
      });
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });

    it("ignores an attempt settled before the recovered lease while the quote waits", async () => {
      const lastAttemptAt = new Date(NOW.getTime() - 6 * 60_000);
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce({
          ...quotePost,
          status: "PUBLISHING",
          leaseExpiresAt: new Date(NOW.getTime() - 1_000),
          lastAttemptAt,
        })
        .mockResolvedValueOnce({
          status: "SCHEDULED",
          publishedExternalId: null,
        })
        .mockResolvedValue(null);
      // An earlier cycle's failed attempt is filtered out by the query.
      attemptFindFirstMock.mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        retried: 1,
        failed: 0,
        missed: 0,
      });
      expect(attemptFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            socialPostId: POST_ID,
            OR: [{ finishedAt: null }, { finishedAt: { gte: lastAttemptAt } }],
          },
        }),
      );
      expect(settleCall().data).toMatchObject({ status: "SCHEDULED" });
    });

    it("backs off checks and keeps processing other due posts", async () => {
      const lastAttemptAt = new Date(NOW.getTime() - 120_000);
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce({
          ...quotePost,
          lastAttemptAt,
          nextAttemptAt: NOW,
        })
        .mockResolvedValueOnce({
          status: "SCHEDULED",
          publishedExternalId: null,
        })
        .mockResolvedValueOnce({ ...duePost, id: TARGET_ID })
        .mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        claimed: 2,
        retried: 1,
        published: 1,
      });
      expect(settleCall().data.nextAttemptAt).toEqual(
        new Date(NOW.getTime() + 240_000),
      );
      expect(attemptCreateMock).toHaveBeenCalledTimes(1);
      expect(publishXPostMock).toHaveBeenCalledTimes(1);
    });

    it("blocks a deleted quote even after its FK was cleared", async () => {
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce({
          ...duePost,
          needsAttentionReason: "The quoted post was cancelled",
        })
        .mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
    });

    it("rejects post now before claiming when the quoted post is not live", async () => {
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce(quotePost)
        .mockResolvedValueOnce({
          id: TARGET_ID,
          provider: "x",
          status: "SCHEDULED",
          quotedPostId: null,
          publishedExternalId: null,
        });
      const { publishSocialPostNow } = await loadService();
      await expect(
        publishSocialPostNow({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          postId: POST_ID,
          userId: USER_ID,
          revision: 1,
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining("quoted post is not live yet"),
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
      expect(publishXPostMock).not.toHaveBeenCalled();
    });

    it("uses normal provider failure handling when X refuses a deleted external post", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      prepare(target);
      publishXPostMock.mockRejectedValueOnce(
        new ComposioToolError({
          message: "X refused",
          providerStatus: 400,
          providerMessage: "Quoted post does not exist",
        }),
      );
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
      });
      expect(settleCall().data.lastError).toContain(
        "Quoted post does not exist",
      );
    });
  });

  describe("X thread publishing", () => {
    interface ThreadState
      extends Omit<
        typeof duePost,
        | "threadParts"
        | "publishedExternalId"
        | "publishingThreadPartPosition"
        | "leaseToken"
        | "leaseExpiresAt"
        | "nextAttemptAt"
        | "firstComment"
      > {
      threadParts: SocialPostThreadPart[];
      publishedExternalId: string | null;
      publishedAt: Date | null;
      publishedUrl: string | null;
      publishingThreadPartPosition: number | null;
      leaseToken: string | null;
      leaseExpiresAt: Date | null;
      nextAttemptAt: Date | null;
      lastError: string | null;
      firstComment: string | null;
    }
    let state: ThreadState;

    function readPost({
      where,
    }: {
      where: { OR?: unknown; leaseToken?: string };
    }) {
      if (where.OR) {
        if (
          state.status === "SCHEDULED" &&
          state.nextAttemptAt &&
          state.nextAttemptAt > new Date()
        )
          return null;
        if (
          state.status === "PUBLISHING" &&
          state.leaseExpiresAt &&
          state.leaseExpiresAt >= new Date()
        )
          return null;
        if (state.status !== "SCHEDULED" && state.status !== "PUBLISHING")
          return null;
      }
      if (where.leaseToken && where.leaseToken !== state.leaseToken)
        return null;
      return structuredClone(state);
    }

    function result(externalId: string) {
      return {
        externalId,
        publishedUrl: `https://x.com/sokosumi/status/${externalId}`,
        toolSlug: "TWITTER_CREATION_OF_A_POST",
      };
    }

    beforeEach(() => {
      state = {
        ...duePost,
        publishedAt: null,
        publishedUrl: null,
        lastError: null,
        threadParts: [2, 3].map((position) => ({
          id: `part-${position}`,
          postId: POST_ID,
          position,
          text: position === 2 ? "Second" : "Third",
          media: position === 2 ? [IMAGE_REF] : [],
          externalPostId: null,
          publishedAt: null,
          error: null,
        })),
      };
      socialPostFindFirstMock.mockReset().mockImplementation(readPost);
      socialPostUpdateManyMock.mockImplementation(async ({ where, data }) => {
        if (where.leaseToken && where.leaseToken !== state.leaseToken)
          return { count: 0 };
        if (where.revision !== undefined && where.revision !== state.revision)
          return { count: 0 };
        const revision = state.revision;
        Object.assign(state, data);
        if (data.revision?.increment)
          state.revision = revision + data.revision.increment;
        return { count: 1 };
      });
      threadPartUpdateMock.mockImplementation(async ({ where, data }) => {
        const part = state.threadParts.find((part) => part.id === where.id);
        Object.assign(part ?? {}, data);
        return part;
      });
      transactionMock.mockImplementation(async (callback) => {
        const snapshot = structuredClone(state);
        try {
          return await callback({ ...prisma });
        } catch (error) {
          Object.assign(state, snapshot);
          throw error;
        }
      });
      publishXPostMock.mockImplementation(async ({ text }) =>
        result(
          text === "Hello world" ? "1907" : text === "Second" ? "1908" : "1909",
        ),
      );
      getSocialPostMock.mockImplementation(async () => ({
        ...state,
        ...summarizeSocialPostThread(state),
      }));
    });

    it("publishes three parts in order with each part's own media and comments on the last", async () => {
      state.firstComment = "#launch";
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        published: 1,
      });
      expect(
        publishXPostMock.mock.calls.map(([input]) => ({
          text: input.text,
          replyTo: input.replyToExternalId,
          media: input.media,
        })),
      ).toEqual([
        { text: "Hello world", replyTo: undefined, media: [] },
        { text: "Second", replyTo: "1907", media: [IMAGE_REF] },
        { text: "Third", replyTo: "1908", media: [] },
      ]);
      expect(state.publishedExternalId).toBe("1907");
      expect(state.threadParts.map((part) => part.externalPostId)).toEqual([
        "1908",
        "1909",
      ]);
      expect(
        state.threadParts.every((part) => part.publishedAt && !part.error),
      ).toBe(true);
      expect(publishFirstCommentMock).toHaveBeenCalledWith(
        expect.objectContaining({ externalId: "1909" }),
      );
    });

    it("quotes only on the first part and keeps subsequent parts as replies", async () => {
      socialPostFindFirstMock.mockImplementation((input) => {
        if (input.where.id === "quote-target")
          return { status: "PUBLISHED", publishedExternalId: "1906" };
        return { ...readPost(input), quotedPostId: "quote-target" };
      });
      const { publishDueSocialPosts } = await loadService();
      expect(
        await publishDueSocialPosts({
          ...syncContext,
          shouldContinue: () => publishXPostMock.mock.calls.length === 0,
        }),
      ).toMatchObject({ published: 1 });
      expect(
        publishXPostMock.mock.calls.map(([input]) => [
          input.quoteExternalId,
          input.replyToExternalId,
        ]),
      ).toEqual([
        ["1906", undefined],
        [undefined, "1907"],
        [undefined, "1908"],
      ]);
    });

    it("publishes a long part for a Premium account", async () => {
      const text = "x".repeat(5000);
      state.threadParts[0].text = text;
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        published: 1,
      });
      expect(publishXPostMock).toHaveBeenCalledWith(
        expect.objectContaining({ text, replyToExternalId: "1907" }),
      );
    });

    it("fails before any X call when a part exceeds the non-Premium limit", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      state.threadParts[1].text = "界".repeat(141);
      resolveXSubscriptionTypeMock.mockResolvedValue("None");
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(state.lastError).toBe(
        "Thread part 3 is 282 characters, but @sokosumi can now post at most 280 characters on X (no X Premium). Shorten it or renew Premium, then retry.",
      );
    });

    it("flags the connection for reconnect when X refuses the login on a later part", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      publishXPostMock.mockResolvedValueOnce(result("1907")).mockRejectedValue(
        new ComposioToolError({
          message: "X refused the post",
          providerMessage: "Unauthorized: token expired",
          providerStatus: 401,
        }),
      );
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
      });
      expect(connectionUpdateManyMock).toHaveBeenCalledWith({
        where: { id: SOCIAL_CONNECTION_ID, status: "active" },
        data: { status: "reauthorization_required" },
      });
    });

    it("persists the head on failure at part 2 and post-now resumes only parts 2..3", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      socialPostFindManyMock.mockResolvedValue([
        { id: "dependent-quote", status: "SCHEDULED" },
      ]);
      publishXPostMock
        .mockResolvedValueOnce(result("1907"))
        .mockRejectedValueOnce(
          new ComposioToolError({
            message: "X refused the post",
            providerStatus: 400,
            providerMessage: "Rejected",
          }),
        );
      const { publishDueSocialPosts, publishSocialPostNow } =
        await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
      });
      expect(state).toMatchObject({
        status: "FAILED",
        publishedExternalId: "1907",
        publishingThreadPartPosition: null,
      });
      expect(summarizeSocialPostThread(state)).toMatchObject({
        partiallyPublished: true,
        publishedThreadPartCount: 1,
        failedThreadPartPosition: 2,
      });
      expect(state.threadParts[0].error).toContain("Thread part 2 failed");
      expect(state.threadParts[1].externalPostId).toBeNull();
      expect(publishFirstCommentMock).not.toHaveBeenCalled();
      expect(socialPostFindManyMock).not.toHaveBeenCalled();

      vi.setSystemTime(new Date(NOW.getTime() + 86_400_000));
      Object.assign(state, {
        marketingStrategyId: "strategy",
        planning: { format: "image" },
      });
      const retried = await publishSocialPostNow({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        postId: POST_ID,
        revision: state.revision,
      });
      expect(retried).toMatchObject({
        status: "PUBLISHED",
        partiallyPublished: false,
        failedThreadPartPosition: null,
        publishedThreadPartCount: 3,
        publishedAt: NOW,
      });
      expect(
        publishXPostMock.mock.calls
          .slice(2)
          .map(([input]) => [input.text, input.replyToExternalId]),
      ).toEqual([
        ["Second", "1907"],
        ["Third", "1908"],
      ]);
      expect(
        publishXPostMock.mock.calls.filter(
          ([input]) => input.text === "Hello world",
        ),
      ).toHaveLength(1);
    });

    it("flags the connection for reconnect when X refuses the login on a later part", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      publishXPostMock
        .mockResolvedValueOnce(result("1907"))
        .mockRejectedValueOnce(
          new ComposioToolError({
            message: "X refused the post",
            providerMessage: "Unauthorized: token expired",
            providerStatus: 401,
          }),
        );
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
      });
      expect(state).toMatchObject({
        status: "FAILED",
        publishedExternalId: "1907",
        publishingThreadPartPosition: null,
      });
      expect(connectionUpdateManyMock).toHaveBeenCalledWith({
        where: { id: SOCIAL_CONNECTION_ID, status: "active" },
        data: { status: "reauthorization_required" },
      });
    });

    it("blocks retry when X confirms a part without returning its id", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      publishXPostMock
        .mockResolvedValueOnce(result("1907"))
        .mockResolvedValueOnce({ externalId: null, publishedUrl: null });
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
      });
      expect(state).toMatchObject({
        status: "FAILED",
        publishedExternalId: "1907",
        publishingThreadPartPosition: 2,
      });
      expect(publishXPostMock).toHaveBeenCalledTimes(2);
      expect(publishFirstCommentMock).not.toHaveBeenCalled();
      expect(connectionUpdateManyMock).not.toHaveBeenCalled();
    });

    it("resumes an automatic transient retry from the stored head", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      publishXPostMock
        .mockResolvedValueOnce(result("1907"))
        .mockRejectedValueOnce(
          new ComposioApiError(429, undefined, "Rate limited"),
        );
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        retried: 1,
      });
      expect(state.status).toBe("SCHEDULED");
      expect(summarizeSocialPostThread(state).partiallyPublished).toBe(true);
      Object.assign(state, {
        marketingStrategyId: "strategy",
        planning: { format: "image" },
      });
      vi.setSystemTime(new Date(NOW.getTime() + 60_000));
      expect(
        await publishDueSocialPosts({
          ...syncContext,
          deadlineMs: Date.now() + 60_000,
        }),
      ).toMatchObject({ published: 1 });
      expect(
        publishXPostMock.mock.calls
          .slice(2)
          .map(([input]) => input.replyToExternalId),
      ).toEqual(["1907", "1908"]);
    });

    it("recovers a worker crash between parts without duplicating the stored head", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      let reads = 0;
      socialPostFindFirstMock.mockImplementation((input) => {
        if (input.where.leaseToken && ++reads === 2)
          throw new Error("Worker stopped between parts");
        return readPost(input);
      });
      attemptUpdateMock.mockRejectedValueOnce(
        new Error("Worker stopped before settlement"),
      );
      const { publishDueSocialPosts, LEASE_MS } = await loadService();
      await expect(publishDueSocialPosts(syncContext)).rejects.toThrow(
        "Worker stopped before settlement",
      );
      expect(state).toMatchObject({
        status: "PUBLISHING",
        publishedExternalId: "1907",
        publishingThreadPartPosition: null,
      });
      socialPostFindFirstMock.mockImplementation(readPost);
      vi.setSystemTime(new Date(NOW.getTime() + LEASE_MS + 1));
      expect(
        await publishDueSocialPosts({
          ...syncContext,
          deadlineMs: Date.now() + 60_000,
        }),
      ).toMatchObject({ published: 1 });
      expect(publishXPostMock.mock.calls.map(([input]) => input.text)).toEqual([
        "Hello world",
        "Second",
        "Third",
      ]);
    });

    it("reconciles all saved ids after a crash before final settlement without calling X", async () => {
      state.status = "PUBLISHING";
      state.leaseExpiresAt = new Date(NOW.getTime() - 1);
      state.publishedExternalId = "1907";
      state.publishedUrl = result("1907").publishedUrl;
      state.threadParts.forEach((part) => {
        part.externalPostId = String(1906 + part.position);
        part.publishedAt = NOW;
      });
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        published: 1,
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
    });

    it("blocks an unconfirmed create after a crash instead of duplicating it", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      state.status = "PUBLISHING";
      state.leaseExpiresAt = new Date(NOW.getTime() - 1);
      state.publishedExternalId = "1907";
      state.publishingThreadPartPosition = 2;
      const { publishDueSocialPosts, publishSocialPostNow } =
        await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
        retried: 0,
      });
      expect(state.threadParts[0].error).toContain("Check X before retrying");
      expect(publishXPostMock).not.toHaveBeenCalled();
      await expect(
        publishSocialPostNow({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          postId: POST_ID,
          revision: state.revision,
        }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it("recovers a finalized permanent failure without dispatching rejected parts again", async () => {
      state.status = "PUBLISHING";
      state.leaseExpiresAt = new Date(NOW.getTime() - 1);
      state.publishedExternalId = "1907";
      state.threadParts[0].error = "Thread part 2 failed: Rejected";
      attemptFindFirstMock.mockResolvedValue({
        outcome: "failed_permanent",
        finishedAt: NOW,
        externalId: null,
        providerOutcome: "Thread part 2 failed: Rejected",
      });
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(state.status).toBe("FAILED");
      expect(summarizeSocialPostThread(state).failedThreadPartPosition).toBe(2);
    });

    it("keeps the in-flight marker if storage fails after X creates a part", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      state.publishedExternalId = "1907";
      threadPartUpdateMock.mockRejectedValueOnce(
        new Error("Storage unavailable after X returned an id"),
      );
      const { publishDueSocialPosts, publishSocialPostNow } =
        await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
        retried: 0,
      });
      expect(state).toMatchObject({
        publishedExternalId: "1907",
        publishingThreadPartPosition: 2,
      });
      expect(state.threadParts[0].externalPostId).toBeNull();
      expect(summarizeSocialPostThread(state)).toMatchObject({
        failedThreadPartPosition: 2,
        partiallyPublished: true,
      });
      await expect(
        publishSocialPostNow({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          postId: POST_ID,
          revision: state.revision,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(publishXPostMock).toHaveBeenCalledTimes(1);
    });

    it("retains the marker when X returns an ambiguous outcome", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      publishXPostMock.mockRejectedValueOnce(
        new ComposioPublishOutcomeUnknownError("X"),
      );
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
        retried: 0,
      });
      expect(state).toMatchObject({
        status: "FAILED",
        publishedExternalId: null,
        publishingThreadPartPosition: 1,
      });
    });

    it("stops before the next call when its lease is lost", async () => {
      let reads = 0;
      socialPostFindFirstMock.mockImplementation((input) => {
        if (input.where.leaseToken && ++reads === 2)
          state.leaseToken = "new-worker";
        return readPost(input);
      });
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        skipped: 1,
      });
      expect(publishXPostMock).toHaveBeenCalledTimes(1);
      expect(state.publishedExternalId).toBe("1907");
    });
  });

  it("fails a Premium-written post after a fresh downgrade without calling X", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({ ...duePost, text: "x".repeat(1240) })
      .mockResolvedValue(null);
    resolveXSubscriptionTypeMock.mockResolvedValue("None");
    const { publishDueSocialPosts } = await loadService();
    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      failed: 1,
      published: 0,
      retried: 0,
    });
    expect(resolveXSubscriptionTypeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        subscriptionType: "Premium",
        projectId: PROJECT_ID,
        provider: "x",
      }),
      expect.objectContaining({
        signal: expect.any(AbortSignal),
      }),
    );
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(publishFirstCommentMock).not.toHaveBeenCalled();
    const message =
      "This post is 1,240 characters, but @sokosumi can now post at most 280 characters on X (no X Premium). Shorten it or renew Premium, then retry.";
    expect(settleCall().data).toMatchObject({
      status: "FAILED",
      lastError: message,
    });
    expect(attemptUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          outcome: "failed_permanent",
          errorKind: "text_limit",
          providerOutcome: message,
        }),
      }),
    );
  });

  it("publishes long posts and replies when a failed lookup preserves stored Premium", async () => {
    const text = "x".repeat(5000);
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({ ...duePost, text, firstComment: text })
      .mockResolvedValue(null);
    // The resolver owns failure handling; its fallback is the persisted Premium tier.
    resolveXSubscriptionTypeMock.mockResolvedValue("Premium");
    const { publishDueSocialPosts } = await loadService();
    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      published: 1,
      failed: 0,
    });
    expect(publishXPostMock).toHaveBeenCalledWith(
      expect.objectContaining({ text }),
    );
    expect(publishFirstCommentMock).toHaveBeenCalledWith(
      expect.objectContaining({ text }),
    );
  });

  it("uses weighted counts in the publish guard", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({ ...duePost, text: "界".repeat(141) })
      .mockResolvedValue(null);
    resolveXSubscriptionTypeMock.mockResolvedValue("None");
    const { publishDueSocialPosts } = await loadService();
    await publishDueSocialPosts(syncContext);
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(settleCall().data.lastError).toContain("282 characters");
  });

  it("checks a long first comment before publishing the main post", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({ ...duePost, firstComment: "x".repeat(5000) })
      .mockResolvedValue(null);
    resolveXSubscriptionTypeMock.mockResolvedValue("None");
    const { publishDueSocialPosts } = await loadService();
    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      failed: 1,
    });
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(settleCall().data.lastError).toContain(
      "The first comment is 5,000 characters",
    );
  });

  it("applies the downgrade guard to Post now", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    socialPostFindFirstMock.mockReset().mockResolvedValueOnce({
      ...duePost,
      status: "DRAFT",
      text: "x".repeat(5000),
    });
    resolveXSubscriptionTypeMock.mockResolvedValue("None");
    const { publishSocialPostNow } = await loadService();
    await publishSocialPostNow({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      revision: 1,
    });
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(settleCall().data).toMatchObject({
      status: "FAILED",
      lastError: expect.stringContaining("no X Premium"),
    });
  });

  it.each(["closingAt", "closedAt"])(
    "does not dispatch a claimed post when its Project has %s",
    async (field) => {
      projectFindFirstMock.mockResolvedValue({ id: PROJECT_ID, [field]: NOW });
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        claimed: 1,
        failed: 1,
        published: 0,
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(settleCall().data).toMatchObject({
        status: "FAILED",
        lastError: "Cannot publish Social posts in a closing or closed Project",
        leaseToken: null,
        leaseExpiresAt: null,
        nextAttemptAt: null,
      });
    },
  );

  it("rechecks the Project immediately before dispatch", async () => {
    projectFindFirstMock
      .mockResolvedValueOnce({ id: PROJECT_ID })
      .mockResolvedValue({ id: PROJECT_ID, closingAt: NOW });
    const { publishDueSocialPosts } = await loadService();

    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      failed: 1,
      published: 0,
    });
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(attemptUpdateMock).toHaveBeenCalledWith({
      where: { id: ATTEMPT_ID },
      data: { finishedAt: NOW, outcome: "project_closed" },
    });
  });

  it("never dispatches a test copy's post, whatever claimed it", async () => {
    projectFindFirstMock.mockResolvedValue({
      id: PROJECT_ID,
      testCopyOfProjectId: "22222222-2222-4222-8222-222222222222",
    });
    const { publishDueSocialPosts } = await loadService();

    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      failed: 1,
      published: 0,
    });
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(socialPostUpdateManyMock.mock.lastCall?.[0].data).toMatchObject({
      status: "FAILED",
      lastError: "A test copy never publishes",
    });
  });

  it("does not requeue a transient failure after its Project closes", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    publishXPostMock.mockImplementation(async () => {
      projectFindFirstMock.mockResolvedValue({
        id: PROJECT_ID,
        closingAt: NOW,
      });
      throw new ComposioApiError(429, undefined, "publish X post failed (429)");
    });
    const { publishDueSocialPosts } = await loadService();

    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      failed: 1,
      retried: 0,
    });
    expect(settleCall().data).toMatchObject({
      status: "FAILED",
      nextAttemptAt: null,
      leaseToken: null,
    });
    expect(socialPostUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SCHEDULED" }),
      }),
    );
  });

  it("does not recover a transient failure into a schedule after close", async () => {
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({ ...duePost, status: "PUBLISHING" })
      .mockResolvedValue(null);
    projectFindFirstMock.mockResolvedValue({ id: PROJECT_ID, closedAt: NOW });
    attemptFindFirstMock.mockResolvedValue({
      outcome: "failed_transient",
      finishedAt: NOW,
    });
    const { publishDueSocialPosts } = await loadService();

    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      failed: 1,
      retried: 0,
    });
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(settleCall().data).toMatchObject({
      status: "FAILED",
      nextAttemptAt: null,
      leaseToken: null,
    });
  });

  it("reconciles a recorded success after close without publishing again", async () => {
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({ ...duePost, status: "PUBLISHING" })
      .mockResolvedValue(null);
    projectFindFirstMock.mockResolvedValue({ id: PROJECT_ID, closedAt: NOW });
    attemptFindFirstMock.mockResolvedValue({
      outcome: "succeeded",
      externalId: "1907",
      finishedAt: NOW,
    });
    const { publishDueSocialPosts } = await loadService();

    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      published: 1,
    });
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(settleCall().data.status).toBe("PUBLISHED");
  });

  it("aborts provider work at the execution deadline and settles before the lease expires", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    vi.useRealTimers();
    const { publishDueSocialPosts } = await loadService();
    const now = Date.now();
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({ ...duePost, scheduledAt: new Date(now - 1_000) })
      .mockResolvedValue(null);
    publishXPostMock.mockImplementation(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        }),
    );
    await publishDueSocialPosts({ ...syncContext, deadlineMs: now + 20_100 });
    expect(publishXPostMock).toHaveBeenCalledOnce();
    expect(settleCall().data.leaseToken).toBeNull();
    expect(settleCall().data.status).not.toBe("PUBLISHING");
  });

  it("does not claim another post when only settlement time remains", async () => {
    const { publishDueSocialPosts } = await loadService();
    const result = await publishDueSocialPosts({
      ...syncContext,
      deadlineMs: Date.now() + 19_000,
    });
    expect(result.claimed).toBe(0);
    expect(socialPostFindFirstMock).not.toHaveBeenCalled();
  });

  it("cancels provider work without publishing and durably settles the attempt", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    const controller = new AbortController();
    publishXPostMock.mockImplementation(async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    });
    const { publishDueSocialPosts } = await loadService();
    await publishDueSocialPosts({
      ...syncContext,
      abortSignal: controller.signal,
    });
    expect(settleCall().data.leaseToken).toBeNull();
    expect(settleCall().data.status).not.toBe("PUBLISHING");
  });

  it("never claims a post in an eval lane's workspace, whatever its account", async () => {
    evalLaneFindManyMock.mockResolvedValue([{ workspaceId: "ws-eval-3" }]);
    const { publishDueSocialPosts } = await loadService();

    await publishDueSocialPosts(syncContext);

    expect(socialPostFindFirstMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: { notIn: ["ws-eval-3"] },
        }),
      }),
    );
  });

  it("claims a due post, publishes it, and records the attempt", async () => {
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toEqual({
      claimed: 1,
      published: 1,
      retried: 0,
      failed: 0,
      missed: 0,
      skipped: 0,
      pausedProjectIds: [],
    });
    expect(socialPostFindFirstMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          workspaceId: { notIn: [] },
          NOT: {
            socialConnection: {
              is: { composioConnectedAccountId: { startsWith: "eval:" } },
            },
          },
          OR: [
            {
              status: "SCHEDULED",
              project: {
                closingAt: null,
                closedAt: null,
                testCopyOfProjectId: null,
              },
              NOT: {
                socialConnection: {
                  is: {
                    status: {
                      in: ["reauthorization_required", "disconnected"],
                    },
                  },
                },
              },
              scheduledAt: { lte: NOW },
              OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: NOW } }],
            },
            { status: "PUBLISHING", leaseExpiresAt: { lt: NOW } },
          ],
        },
        orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
      }),
    );
    expect(claimCall()).toEqual({
      where: {
        id: POST_ID,
        status: "SCHEDULED",
        revision: 1,
        project: { closingAt: null, closedAt: null },
      },
      data: {
        status: "PUBLISHING",
        leaseToken: expect.any(String),
        leaseExpiresAt: new Date(NOW.getTime() + 5 * 60_000),
        lastAttemptAt: NOW,
        revision: { increment: 1 },
      },
    });
    const leaseToken = claimCall().data.leaseToken;
    expect(attemptCreateMock).toHaveBeenCalledWith({
      data: {
        socialPostId: POST_ID,
        attempt: 1,
        trigger: "scheduler",
        actorUserId: null,
        toolSlug: "TWITTER_CREATION_OF_A_POST",
      },
      select: { id: true },
    });
    expect(publishXPostMock).toHaveBeenCalledWith({
      provider: "x",
      connectedAccountId: "ca_123",
      executorUserId: `sokosumi:project-executor:${PROJECT_ID}`,
      externalAccountId: "x_account",
      externalHandle: "sokosumi",
      text: "Hello world",
      media: [],
      signal: expect.any(AbortSignal),
    });
    expect(ssrfSafeFetchMock).not.toHaveBeenCalled();
    expect(attemptUpdateMock).toHaveBeenCalledWith({
      where: { id: ATTEMPT_ID },
      data: {
        finishedAt: NOW,
        outcome: "succeeded",
        errorKind: null,
        toolSlug: "TWITTER_CREATION_OF_A_POST",
        providerOutcome: "published",
        externalId: "1907",
      },
    });
    expect(settleCall()).toEqual({
      where: { id: POST_ID, leaseToken },
      data: {
        status: "PUBLISHED",
        publishedAt: NOW,
        publishedExternalId: "1907",
        publishedUrl: "https://x.com/sokosumi/status/1907",
        lastError: null,
        needsAttentionReason: null,
        attemptCount: 1,
        nextAttemptAt: null,
        leaseToken: null,
        leaseExpiresAt: null,
        revision: { increment: 1 },
      },
    });
    expect(publishFirstCommentMock).not.toHaveBeenCalled();
  });

  describe("retry a live offer reply", () => {
    const request = {
      userId: USER_ID,
      projectId: PROJECT_ID,
      postId: POST_ID,
      revision: 3,
    };
    const live = {
      ...duePost,
      revision: 3,
      marketingStrategyId: "plan",
      status: "PUBLISHED",
      publishedExternalId: "parent",
      firstCommentStatus: "failed",
      firstComment: "https://example.org/pricing",
      threadParts: [{ externalPostId: "last" }],
    };
    beforeEach(() => {
      memberMock.mockResolvedValue({
        memberRole: "owner",
        cuso: { workspaceId: WORKSPACE_ID },
      });
      isCmoSubscribedMock.mockResolvedValue(true);
      socialPostFindFirstMock.mockReset().mockResolvedValue(live);
    });
    it("claims only the matching project, revision and failure and replies to the last thread part once", async () => {
      const { retryCmoFirstComment } = await loadService();
      await retryCmoFirstComment(request);
      expect(socialPostFindFirstMock.mock.calls[0]?.[0].where).toMatchObject({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        status: "PUBLISHED",
        revision: 3,
        firstCommentStatus: "failed",
      });
      expect(claimCall()).toMatchObject({
        where: {
          revision: 3,
          firstCommentStatus: "failed",
          socialConnectionId: SOCIAL_CONNECTION_ID,
        },
        data: { firstCommentStatus: "unknown" },
      });
      expect(publishFirstCommentMock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          text: live.firstComment,
          externalId: "last",
          connectedAccountId: "ca_123",
        }),
      );
      expect(settleCall().data.firstCommentStatus).toBe("sent");
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(attemptCreateMock).not.toHaveBeenCalled();
    });
    it.each([
      "member",
      "paused",
      "test copy",
      "disconnected",
      "stale",
      "lost claim",
      "no parent id",
    ])("never sends for %s", async (cause) => {
      if (cause === "member")
        memberMock.mockResolvedValue({
          memberRole: "member",
          cuso: { workspaceId: WORKSPACE_ID },
        });
      if (cause === "paused") isCmoSubscribedMock.mockResolvedValue(false);
      if (cause === "test copy")
        projectFindFirstMock.mockResolvedValue({
          id: PROJECT_ID,
          testCopyOfProjectId: "original",
        });
      if (cause === "disconnected")
        socialPostFindFirstMock.mockResolvedValue({
          ...live,
          socialConnection: { ...activeConnection, status: "disconnected" },
        });
      if (cause === "stale") socialPostFindFirstMock.mockResolvedValue(null);
      if (cause === "lost claim")
        socialPostUpdateManyMock.mockResolvedValue({ count: 0 });
      if (cause === "no parent id")
        socialPostFindFirstMock.mockResolvedValue({
          ...live,
          threadParts: [],
          publishedExternalId: null,
        });
      const { retryCmoFirstComment } = await loadService();
      await expect(retryCmoFirstComment(request)).rejects.toThrow();
      expect(publishFirstCommentMock).not.toHaveBeenCalled();
    });
    it("keeps a timeout unconfirmed instead of enabling blind retries", async () => {
      expectCoreLog(
        "warn",
        "Published a Social post without its first comment",
      );
      publishFirstCommentMock.mockRejectedValue(
        new ComposioPublishOutcomeUnknownError("X"),
      );
      const { retryCmoFirstComment } = await loadService();
      await retryCmoFirstComment(request);
      expect(settleCall().data.firstCommentStatus).toBe("unknown");
    });
  });
  it("posts the first comment after the post is live", async () => {
    socialPostFindFirstMock.mockReset();
    socialPostFindFirstMock
      .mockResolvedValueOnce({ ...duePost, firstComment: " #launch " })
      .mockResolvedValue(null);
    const { publishDueSocialPosts } = await loadService();

    await publishDueSocialPosts(syncContext);

    expect(settleCall().data.firstCommentStatus).toBe("unknown");
    expect(
      socialPostUpdateManyMock.mock.calls.at(-1)?.[0].data.firstCommentStatus,
    ).toBe("sent");
    expect(publishFirstCommentMock).toHaveBeenCalledWith({
      provider: "x",
      subscriptionType: "Premium",
      connectedAccountId: "ca_123",
      executorUserId: `sokosumi:project-executor:${PROJECT_ID}`,
      externalAccountId: "x_account",
      externalId: "1907",
      text: "#launch",
      signal: expect.any(AbortSignal),
    });
    expect(settleCall().data.status).toBe("PUBLISHED");
  });

  it("publishes a Sokosumi post on a LinkedIn Page connection through Zernio, as the Page", async () => {
    const page = {
      ...activeConnection,
      provider: "linkedin",
      composioConnectedAccountId: "zernio:abcdef0123456789abcdef01",
      externalAccountId: "urn:li:organization:42",
      externalHandle: "acme",
      subscriptionType: null,
    };
    socialPostFindFirstMock.mockReset();
    socialPostFindFirstMock
      .mockResolvedValueOnce({
        ...duePost,
        provider: "linkedin",
        firstComment: "https://acme.example/launch",
        socialConnection: page,
      })
      .mockResolvedValue(null);
    publishXPostMock.mockResolvedValue({
      externalId: "zpost",
      publishedUrl: "https://www.linkedin.com/feed/update/urn:li:share:7",
      toolSlug: "ZERNIO_LINKEDIN_CREATE_POST",
      firstCommentIncluded: true,
    });
    const { publishDueSocialPosts } = await loadService();

    await publishDueSocialPosts(syncContext);

    expect(attemptCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        toolSlug: "ZERNIO_LINKEDIN_CREATE_POST",
      }),
      select: { id: true },
    });
    expect(publishXPostMock).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "linkedin",
        // Zernio's idempotency key and the comment it posts with the post.
        postId: POST_ID,
        connectedAccountId: "zernio:abcdef0123456789abcdef01",
        externalAccountId: "urn:li:organization:42",
        firstComment: "https://acme.example/launch",
      }),
    );
    // Zernio already posted the first comment: it is not posted twice.
    expect(publishFirstCommentMock).not.toHaveBeenCalled();
    expect(settleCall().data).toMatchObject({
      status: "PUBLISHED",
      publishedExternalId: "zpost",
    });
  });

  it("requires a separate receipt for a CMO LinkedIn offer via Zernio", async () => {
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({
        ...duePost,
        marketingStrategyId: "strategy",
        provider: "linkedin",
        firstComment: "https://acme.example/launch",
        socialConnection: {
          ...activeConnection,
          provider: "linkedin",
          composioConnectedAccountId: "zernio:abcdef0123456789abcdef01",
          externalAccountId: "urn:li:organization:42",
        },
      })
      .mockResolvedValue(null);
    publishXPostMock.mockResolvedValue({
      externalId: "zpost",
      publishedUrl: null,
      toolSlug: "ZERNIO_LINKEDIN_CREATE_POST",
    });
    const { publishDueSocialPosts } = await loadService();
    await publishDueSocialPosts(syncContext);
    expect(publishXPostMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "firstComment",
    );
    expect(publishFirstCommentMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        externalId: "zpost",
        provider: "linkedin",
        text: "https://acme.example/launch",
      }),
    );
    expect(
      socialPostUpdateManyMock.mock.calls.at(-1)?.[0].data.firstCommentStatus,
    ).toBe("sent");
  });
  it("keeps the post published when the first comment fails", async () => {
    expectCoreLog("warn", "Published a Social post without its first comment");
    socialPostFindFirstMock.mockReset();
    socialPostFindFirstMock
      .mockResolvedValueOnce({ ...duePost, firstComment: "#launch" })
      .mockResolvedValue(null);
    publishFirstCommentMock.mockRejectedValue(
      new Error("refused: SECRET-COMMENT #launch"),
    );
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toMatchObject({ published: 1, failed: 0 });
    expect(settleCall().data.status).toBe("PUBLISHED");
    expect(
      socialPostUpdateManyMock.mock.calls.at(-1)?.[0].data.firstCommentStatus,
    ).toBe("failed");
    // The provider's error can quote the comment: only its name reaches the log.
    expect(JSON.stringify(coreLogEvents())).not.toContain("SECRET-COMMENT");
    expect(coreLogEvents()).toContainEqual(
      expect.objectContaining({ failure: { errorName: "Error" } }),
    );
  });

  it("logs a failed publish without the provider's text", async () => {
    const warnings = expectCoreLog(
      "warn",
      "A Social post publish attempt failed",
    );
    publishXPostMock.mockRejectedValue(
      new ComposioToolError({
        message: "X refused SECRET-POST-TEXT",
        providerMessage: "Duplicate: SECRET-POST-TEXT",
        providerStatus: 403,
      }),
    );
    const { publishDueSocialPosts } = await loadService();

    await publishDueSocialPosts(syncContext);

    expect(JSON.stringify(coreLogEvents())).not.toContain("SECRET-POST-TEXT");
    expect(warnings[0]?.cause).toBeUndefined();
    expect(warnings[0]?.event).toMatchObject({
      operation: "social_post_publish",
      socialPost: { attempt: 1, provider: "x" },
      // The provider's own HTTP status, without its message.
      failure: { errorName: "ComposioToolError", status: 403 },
    });
  });

  const spendCap = () =>
    new ComposioToolError({
      message: "X publish failed",
      providerMessage:
        'Request failed error: `{"detail":"Your monthly spend cap has been reached.","status":403}`',
      providerStatus: 403,
    });

  it("holds a post X paused an hour on, in our words, and raises the alert", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    const alerts = expectCoreLog("error", "X paused our posting");
    publishXPostMock.mockRejectedValue(spendCap());
    attemptFindFirstMock.mockResolvedValue({
      startedAt: new Date(NOW.getTime() - 5 * 60_000),
    });
    const { publishDueSocialPosts } = await loadService();

    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      retried: 1,
      failed: 0,
    });
    expect(settleCall().data).toMatchObject({
      status: "SCHEDULED",
      scheduledAt: new Date(NOW.getTime() + 60 * 60_000),
      attemptCount: 0,
      nextAttemptAt: null,
      lastError: "X paused our posting for now. We try again every hour.",
    });
    expect(alerts[0]?.event).toMatchObject({
      alert: "x_posting_paused",
      holding: true,
    });
  });

  it("fails a post X kept paused for a day, still without the cap", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    expectCoreLog("error", "X paused our posting");
    publishXPostMock.mockRejectedValue(spendCap());
    attemptFindFirstMock.mockResolvedValue({
      startedAt: new Date(NOW.getTime() - 25 * 60 * 60_000),
    });
    const { publishDueSocialPosts } = await loadService();

    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      failed: 1,
    });
    expect(settleCall().data).toMatchObject({
      status: "FAILED",
      lastError: "X paused our posting for a day, so this post didn't go out.",
    });
  });

  it("records a failed publish when reading the provider's error throws", async () => {
    const warnings = expectCoreLog(
      "warn",
      "A Social post publish attempt failed",
    );
    const error = new Error("X refused the post");
    for (const key of ["name", "code", "status", "statusCode", "details"])
      Object.defineProperty(error, key, {
        get() {
          throw new Error("getter exploded");
        },
      });
    publishXPostMock.mockRejectedValue(error);
    const { publishDueSocialPosts } = await loadService();

    await publishDueSocialPosts(syncContext);

    // The attempt is still written: logging never interrupts the record.
    expect(attemptUpdateMock).toHaveBeenCalled();
    expect(warnings[0]?.event).toMatchObject({
      failure: { errorName: "Error" },
    });
  });

  it("keeps content in the provider error's name and code out of the drain", async () => {
    const warnings = expectCoreLog(
      "warn",
      "A Social post publish attempt failed",
    );
    publishXPostMock.mockRejectedValue(
      Object.assign(new Error("X refused SECRET-POST-TEXT"), {
        name: "SECRET-POST-TEXT in the name",
        code: "SECRET_POST_CODE",
      }),
    );
    const { publishDueSocialPosts } = await loadService();

    await publishDueSocialPosts(syncContext);

    expect(warnings[0]?.event.failure).toEqual({ errorName: "Error" });
    expect(JSON.stringify(coreLogEvents())).not.toMatch(/SECRET[-_]POST/);
  });

  it("stores the published URL the adapter returned", async () => {
    publishXPostMock.mockResolvedValue({
      externalId: "1907",
      publishedUrl: "https://x.com/i/web/status/1907",
      toolSlug: "TWITTER_CREATION_OF_A_POST",
    });
    const { publishDueSocialPosts } = await loadService();

    await publishDueSocialPosts(syncContext);

    expect(settleCall().data.publishedUrl).toBe(
      "https://x.com/i/web/status/1907",
    );
  });

  it("fails permanently on an unknown stored provider without dispatching", async () => {
    socialPostFindFirstMock.mockReset();
    socialPostFindFirstMock
      .mockResolvedValueOnce({ ...duePost, provider: "threads" })
      .mockResolvedValue(null);
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toMatchObject({ failed: 1 });
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(settleCall().data).toMatchObject({
      status: "FAILED",
      lastError: "Unsupported social provider: threads",
    });
  });

  describe.each([null, "other", "utxo"])(
    "publishing in Project workspace %s",
    (organizationSlug) => {
      it.each(ALL_PROVIDERS)(
        "checks the owning workspace before dispatching due %s",
        async (provider) => {
          const project = {
            workspace: {
              organization: organizationSlug
                ? { slug: organizationSlug }
                : null,
            },
          };
          projectFindFirstMock.mockResolvedValue({
            id: PROJECT_ID,
            ...project,
          });
          socialPostFindFirstMock
            .mockReset()
            .mockResolvedValueOnce({
              ...duePost,
              project,
              provider,
              media: [CLIP_REF],
              socialConnection: { ...activeConnection, provider },
            })
            .mockResolvedValue(null);
          const { publishDueSocialPosts } = await loadService();
          const result = await publishDueSocialPosts(syncContext);
          const enabled = (
            SOCIAL_PUBLIC_PROVIDERS as readonly string[]
          ).includes(provider);
          expect(result).toMatchObject({
            published: enabled ? 1 : 0,
            failed: enabled ? 0 : 1,
          });
          if (enabled) {
            expect(publishXPostMock).toHaveBeenCalledExactlyOnceWith(
              expect.objectContaining({ provider }),
            );
            expect(settleCall().data.status).toBe("PUBLISHED");
          } else {
            expect(publishXPostMock).not.toHaveBeenCalled();
            expect(settleCall().data.lastError).toContain(
              "is coming soon. Available now: X, YouTube, LinkedIn, Instagram, and Facebook.",
            );
          }
        },
      );

      it.each(ALL_PROVIDERS)(
        "checks availability before immediate publication of %s",
        async (provider) => {
          const project = {
            workspace: {
              organization: organizationSlug
                ? { slug: organizationSlug }
                : null,
            },
          };
          projectFindFirstMock.mockResolvedValue({
            id: PROJECT_ID,
            ...project,
          });
          socialPostFindFirstMock.mockReset().mockResolvedValue({
            ...duePost,
            status: "DRAFT",
            project,
            provider,
            media: [CLIP_REF],
            socialConnection: { ...activeConnection, provider },
          });
          const { publishSocialPostNow } = await loadService();
          const input = {
            projectId: PROJECT_ID,
            workspaceId: WORKSPACE_ID,
            userId: USER_ID,
            postId: POST_ID,
            revision: 1,
          };
          if (
            !(SOCIAL_PUBLIC_PROVIDERS as readonly string[]).includes(provider)
          ) {
            await expect(publishSocialPostNow(input)).rejects.toMatchObject({
              status: 400,
              message: expect.stringContaining(
                "is coming soon. Available now:",
              ),
            });
            expect(publishXPostMock).not.toHaveBeenCalled();
            expect(attemptCreateMock).not.toHaveBeenCalled();
            return;
          }
          await publishSocialPostNow(input);
          expect(publishXPostMock).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ provider }),
          );
        },
      );
    },
  );

  it("publishes now in an eval lane's workspace only on a stand-in account, even a lane this process has not cached", async () => {
    // The cached lane list (another process registered the lane) has none.
    forgetEvalWorkspaces();
    evalLaneFindManyMock.mockResolvedValue([]);
    evalLaneFindUniqueMock.mockResolvedValue({ lane: 3 });
    const draft = (composioConnectedAccountId: string) => ({
      ...duePost,
      status: "DRAFT",
      socialConnection: { ...activeConnection, composioConnectedAccountId },
    });
    const input = {
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      postId: POST_ID,
      revision: 1,
    };
    const { publishSocialPostNow } = await loadService();

    socialPostFindFirstMock.mockReset().mockResolvedValue(draft("ca_real"));
    await expect(publishSocialPostNow(input)).rejects.toMatchObject({
      status: 409,
      message: "An eval lane publishes only on its stand-in accounts",
    });
    expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    expect(publishXPostMock).not.toHaveBeenCalled();

    socialPostFindFirstMock.mockReset().mockResolvedValue(draft("eval:3:x"));
    await publishSocialPostNow(input).catch(() => undefined);
    expect(publishXPostMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ connectedAccountId: "eval:3:x" }),
    );
    expect(evalLaneFindUniqueMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: WORKSPACE_ID } }),
    );
  });

  it("fails a due post on our own TikTok app outside utxo's workspace, unsent", async () => {
    vi.stubEnv("ZERNIO_API_KEY", "configured");
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({
        ...duePost,
        provider: "tiktok",
        socialConnection: {
          ...activeConnection,
          provider: "tiktok",
          composioConnectedAccountId: "ca_own_app",
        },
      })
      .mockResolvedValue(null);
    const { publishDueSocialPosts } = await loadService();

    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      failed: 1,
      published: 0,
    });
    expect(settleCall().data).toMatchObject({
      status: "FAILED",
      lastError:
        "This TikTok connection is no longer supported. Connect the account again.",
    });
    expect(publishXPostMock).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("hands an eval stand-in TikTok post to the adapter, with no Zernio key", async () => {
    vi.stubEnv("ZERNIO_API_KEY", "");
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({
        ...duePost,
        provider: "tiktok",
        media: [CLIP_REF],
        project: {
          ...duePost.project,
          workspace: {
            ...duePost.project.workspace,
            organization: { slug: "sokosumi-evals-3" },
          },
        },
        socialConnection: {
          ...activeConnection,
          provider: "tiktok",
          composioConnectedAccountId: "eval:3:tiktok",
        },
      })
      .mockResolvedValue(null);
    const { publishDueSocialPosts } = await loadService();

    await publishDueSocialPosts(syncContext);

    expect(publishXPostMock).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "tiktok",
        connectedAccountId: "eval:3:tiktok",
      }),
    );
    vi.unstubAllEnvs();
  });

  it.each(DISABLED_PROVIDERS)(
    "keeps a due %s post and fails it with the coming-soon reason",
    async (provider, label) => {
      const message = `${label} is coming soon. Available now: X, YouTube, LinkedIn, Instagram, and Facebook.`;
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce({
          ...duePost,
          provider,
          socialConnection: { ...activeConnection, provider },
        })
        .mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        claimed: 1,
        failed: 1,
        published: 0,
        retried: 0,
      });
      expect(settleCall().data).toMatchObject({
        status: "FAILED",
        lastError: message,
        nextAttemptAt: null,
        leaseToken: null,
        leaseExpiresAt: null,
      });
      expect(settleCall().data).not.toHaveProperty("text");
      expect(settleCall().data).not.toHaveProperty("media");
      expect(settleCall().data).not.toHaveProperty("scheduledAt");
      expect(attemptCreateMock).toHaveBeenCalledWith({
        data: {
          socialPostId: POST_ID,
          attempt: 1,
          trigger: "scheduler",
          actorUserId: null,
          finishedAt: NOW,
          outcome: "failed_permanent",
          errorKind: `provider_coming_soon:${provider}`,
          providerOutcome: message,
        },
        select: { id: true },
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(publishFirstCommentMock).not.toHaveBeenCalled();
      expect(ssrfSafeFetchMock).not.toHaveBeenCalled();
    },
  );

  it("blocks a disabled target account even when the stored post provider is X", async () => {
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({
        ...duePost,
        socialConnection: { ...activeConnection, provider: "tiktok" },
      })
      .mockResolvedValue(null);
    const { publishDueSocialPosts } = await loadService();

    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      failed: 1,
      published: 0,
    });
    expect(settleCall().data.lastError).toBe(
      "TikTok is coming soon. Available now: X, YouTube, LinkedIn, Instagram, and Facebook.",
    );
    expect(publishXPostMock).not.toHaveBeenCalled();
  });

  it("numbers a new attempt after the highest recorded one", async () => {
    attemptAggregateMock.mockResolvedValue({ _max: { attempt: 4 } });
    const { publishDueSocialPosts } = await loadService();

    await publishDueSocialPosts(syncContext);

    expect(attemptCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ attempt: 5 }),
      }),
    );
  });

  it.each(["x", ...DISABLED_PROVIDERS.map(([provider]) => provider)])(
    "recovers a recorded %s success without republishing",
    async (provider) => {
      attemptFindFirstMock.mockResolvedValue({
        outcome: "succeeded",
        externalId: "1907",
        finishedAt: NOW,
      });
      socialPostFindFirstMock.mockReset();
      socialPostFindFirstMock
        .mockResolvedValueOnce({
          ...duePost,
          provider,
          socialConnection: { ...activeConnection, provider },
          status: "PUBLISHING",
          leaseToken: "stale-lease",
          leaseExpiresAt: new Date(NOW.getTime() - 1_000),
          revision: 2,
        })
        .mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();

      const result = await publishDueSocialPosts(syncContext);

      expect(result).toMatchObject({ claimed: 1, published: 1 });
      expect(socialPostFindFirstMock).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          where: {
            workspaceId: { notIn: [] },
            NOT: {
              socialConnection: {
                is: { composioConnectedAccountId: { startsWith: "eval:" } },
              },
            },
            OR: [
              {
                status: "SCHEDULED",
                project: {
                  closingAt: null,
                  closedAt: null,
                  testCopyOfProjectId: null,
                },
                NOT: {
                  socialConnection: {
                    is: {
                      status: {
                        in: ["reauthorization_required", "disconnected"],
                      },
                    },
                  },
                },
                scheduledAt: { lte: NOW },
                OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: NOW } }],
              },
              { status: "PUBLISHING", leaseExpiresAt: { lt: NOW } },
            ],
          },
        }),
      );
      expect(claimCall().where).toEqual({
        id: POST_ID,
        status: "PUBLISHING",
        revision: 2,
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(settleCall().data).toMatchObject({
        status: "PUBLISHED",
        publishedExternalId: "1907",
      });
      expect(claimCall().data.leaseToken).not.toBe("stale-lease");
      expect(settleCall().where).toEqual({
        id: POST_ID,
        leaseToken: claimCall().data.leaseToken,
      });
    },
  );

  it.each([null, { outcome: null, externalId: null, finishedAt: null }])(
    "requires verification for an expired lease with an uncertain result %j",
    async (attempt) => {
      attemptFindFirstMock.mockResolvedValue(attempt);
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce({ ...duePost, status: "PUBLISHING" })
        .mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();
      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
        published: 0,
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(settleCall().data.lastError).toContain("Check X before retrying");
    },
  );

  it.each([
    {
      outcome: "failed_transient",
      providerOutcome: "X rate limit",
      post: {
        scheduledAt: new Date(NOW.getTime() - 10 * 60_000),
      },
      expectedResult: { retried: 1, failed: 0, missed: 0 },
      expectedData: {
        status: "SCHEDULED",
        nextAttemptAt: new Date(NOW.getTime() - 4 * 60_000),
        attemptCount: 1,
        lastError: "X rate limit",
      },
    },
    {
      outcome: "failed_permanent",
      providerOutcome: "X rejected the post",
      post: {},
      expectedResult: { retried: 0, failed: 1, missed: 0 },
      expectedData: {
        status: "FAILED",
        attemptCount: 1,
        lastError: "X rejected the post",
      },
    },
    {
      outcome: "missed",
      providerOutcome: null,
      post: {
        scheduledAt: new Date(NOW.getTime() - 70 * 60_000),
      },
      expectedResult: { retried: 0, failed: 0, missed: 1 },
      expectedData: {
        status: "MISSED",
        lastError: "Missed: found 65 minutes after the planned time",
      },
    },
    {
      outcome: "project_closed",
      providerOutcome: null,
      post: {},
      expectedResult: { retried: 0, failed: 1, missed: 0 },
      expectedData: {
        status: "FAILED",
        lastError: "Cannot publish Social posts in a closing or closed Project",
      },
    },
    {
      outcome: "connection_inactive",
      providerOutcome: null,
      post: {},
      expectedResult: { retried: 0, failed: 1, missed: 0 },
      expectedData: {
        status: "FAILED",
        lastError: "Social connection needs reconnecting",
      },
    },
    {
      outcome: "authorization_revoked",
      providerOutcome: null,
      post: {},
      expectedResult: { retried: 0, failed: 1, missed: 0 },
      expectedData: {
        status: "FAILED",
        lastError:
          "Coworker scheduling access was revoked. A workspace member must reschedule this post.",
      },
    },
  ])(
    "recovers a finalized $outcome attempt after a crash before settling",
    async ({
      outcome,
      providerOutcome,
      post,
      expectedResult,
      expectedData,
    }) => {
      const finishedAt = new Date(NOW.getTime() - 5 * 60_000);
      attemptFindFirstMock.mockResolvedValue({
        outcome,
        externalId: null,
        finishedAt,
        providerOutcome,
      });
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce({
          ...duePost,
          ...post,
          status: "PUBLISHING",
          leaseToken: "stale-lease",
          leaseExpiresAt: new Date(NOW.getTime() - 1_000),
          revision: 2,
        })
        .mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();

      const result = await publishDueSocialPosts(syncContext);

      expect(result).toMatchObject(expectedResult);
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(settleCall().data).toMatchObject(expectedData);
      expect(settleCall().data.lastError).not.toContain(
        "could not be confirmed",
      );
    },
  );

  it("does not retry an ambiguous create-post timeout", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    publishXPostMock.mockRejectedValue(
      new ComposioPublishOutcomeUnknownError("X"),
    );
    const { publishDueSocialPosts } = await loadService();
    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      failed: 1,
      retried: 0,
    });
    expect(settleCall().data.lastError).toContain("Check X before retrying");
  });

  it("records a confirmed post without an id as published, without a link or first comment", async () => {
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({ ...duePost, firstComment: "#launch" })
      .mockResolvedValue(null);
    publishXPostMock.mockResolvedValue({
      externalId: null,
      publishedUrl: null,
      toolSlug: "TWITTER_CREATION_OF_A_POST",
    });
    const { publishDueSocialPosts } = await loadService();

    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      published: 1,
      failed: 0,
      retried: 0,
    });
    expect(attemptUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          outcome: "succeeded",
          externalId: null,
        }),
      }),
    );
    expect(settleCall().data).toMatchObject({
      status: "PUBLISHED",
      publishedExternalId: null,
      firstCommentStatus: "manual",
      publishedUrl: null,
      lastError: null,
    });
    expect(publishFirstCommentMock).not.toHaveBeenCalled();
  });

  it("recovers a recorded success without an id as published, without republishing", async () => {
    attemptFindFirstMock.mockResolvedValue({
      outcome: "succeeded",
      externalId: null,
      finishedAt: NOW,
    });
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({
        ...duePost,
        status: "PUBLISHING",
        leaseToken: "stale-lease",
        leaseExpiresAt: new Date(NOW.getTime() - 1_000),
        revision: 2,
      })
      .mockResolvedValue(null);
    const { publishDueSocialPosts } = await loadService();

    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      published: 1,
    });
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(settleCall().data).toMatchObject({
      status: "PUBLISHED",
      publishedExternalId: null,
      publishedUrl: null,
    });
  });

  it("does not publish a retry delayed beyond fifteen minutes by a cron outage", async () => {
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({
        ...duePost,
        attemptCount: 1,
        scheduledAt: new Date(NOW.getTime() - 2 * 60 * 60_000),
        nextAttemptAt: new Date(NOW.getTime() - 119 * 60_000),
      })
      .mockResolvedValue(null);
    const { publishDueSocialPosts } = await loadService();
    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      failed: 1,
      published: 0,
    });
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(settleCall().data.lastError).toContain("retry window expired");
  });

  it("marks a post missed when first seen over an hour late, without calling X", async () => {
    socialPostFindFirstMock.mockReset();
    socialPostFindFirstMock
      .mockResolvedValueOnce({
        ...duePost,
        scheduledAt: new Date(NOW.getTime() - 61 * 60_000),
      })
      .mockResolvedValue(null);
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toMatchObject({ claimed: 1, missed: 1, published: 0 });
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(attemptCreateMock).toHaveBeenCalledWith({
      data: {
        socialPostId: POST_ID,
        attempt: 1,
        trigger: "scheduler",
        actorUserId: null,
        toolSlug: null,
        finishedAt: NOW,
        outcome: "missed",
      },
      select: { id: true },
    });
    expect(settleCall()).toEqual({
      where: { id: POST_ID, leaseToken: claimCall().data.leaseToken },
      data: {
        status: "MISSED",
        lastError: "Missed: found 61 minutes after the planned time",
        nextAttemptAt: null,
        leaseToken: null,
        leaseExpiresAt: null,
        revision: { increment: 1 },
      },
    });
  });

  it("expires a retry instead of publishing more than an hour late", async () => {
    socialPostFindFirstMock.mockReset();
    socialPostFindFirstMock
      .mockResolvedValueOnce({
        ...duePost,
        scheduledAt: new Date(NOW.getTime() - 61 * 60_000),
        attemptCount: 1,
      })
      .mockResolvedValue(null);
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toMatchObject({ failed: 1, published: 0, missed: 0 });
    expect(publishXPostMock).not.toHaveBeenCalled();
  });

  it("honors a Project closing while the subscription lookup is in progress", async () => {
    resolveXSubscriptionTypeMock.mockImplementation(async () => {
      projectFindFirstMock.mockResolvedValue({
        id: PROJECT_ID,
        closingAt: NOW,
      });
      return "Premium";
    });
    const { publishDueSocialPosts } = await loadService();
    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      failed: 1,
      published: 0,
    });
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(settleCall().data.lastError).toBe(
      "Cannot publish Social posts in a closing or closed Project",
    );
  });

  it.each(["reauthorization_required", "disconnected"])(
    "keeps a claimed post scheduled for a reconnect when its connection is %s",
    async (status) => {
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce({
          ...duePost,
          socialConnection: { ...activeConnection, status },
        })
        .mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        retried: 1,
        failed: 0,
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(settleCall().data).toMatchObject({
        status: "SCHEDULED",
        attemptCount: 0,
        lastError: "Social connection needs reconnecting",
      });
    },
  );

  it.each([["missing", null]])(
    "fails a post whose connection is %s without calling X",
    async (_name, socialConnection) => {
      socialPostFindFirstMock.mockReset();
      socialPostFindFirstMock
        .mockResolvedValueOnce({ ...duePost, socialConnection })
        .mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();

      const result = await publishDueSocialPosts(syncContext);

      expect(result).toMatchObject({ claimed: 1, failed: 1 });
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(attemptCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            outcome: "connection_inactive",
            finishedAt: NOW,
          }),
        }),
      );
      expect(settleCall()).toEqual({
        where: { id: POST_ID, leaseToken: claimCall().data.leaseToken },
        data: {
          status: "FAILED",
          lastError: "Social connection needs reconnecting",
          nextAttemptAt: null,
          leaseToken: null,
          leaseExpiresAt: null,
          revision: { increment: 1 },
        },
      });
    },
  );

  it("re-schedules a transient failure with a backoff and records the attempt", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    publishXPostMock.mockRejectedValue(
      new ComposioApiError(429, undefined, "publish X post failed (429)"),
    );
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toMatchObject({ claimed: 1, retried: 1, failed: 0 });
    expect(attemptUpdateMock).toHaveBeenCalledWith({
      where: { id: ATTEMPT_ID },
      data: {
        finishedAt: NOW,
        outcome: "failed_transient",
        errorKind: "rate_limited",
        providerOutcome: "publish X post failed (429)",
        externalId: null,
      },
    });
    expect(settleCall()).toEqual({
      where: { id: POST_ID, leaseToken: claimCall().data.leaseToken },
      data: {
        status: "SCHEDULED",
        nextAttemptAt: new Date(NOW.getTime() + 60_000),
        attemptCount: 1,
        lastError: "publish X post failed (429)",
        leaseToken: null,
        leaseExpiresAt: null,
        revision: { increment: 1 },
      },
    });
  });

  it("uses the longer backoff for the second retry", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    socialPostFindFirstMock.mockReset();
    socialPostFindFirstMock
      .mockResolvedValueOnce({ ...duePost, attemptCount: 1 })
      .mockResolvedValue(null);
    publishXPostMock.mockRejectedValue(
      new ComposioApiError(503, undefined, "Composio API timed out"),
    );
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toMatchObject({ retried: 1 });
    expect(settleCall().data).toMatchObject({
      status: "SCHEDULED",
      nextAttemptAt: new Date(NOW.getTime() + 180_000),
      attemptCount: 2,
    });
  });

  it("fails permanently on the third transient failure", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    socialPostFindFirstMock.mockReset();
    socialPostFindFirstMock
      .mockResolvedValueOnce({ ...duePost, attemptCount: 2 })
      .mockResolvedValue(null);
    publishXPostMock.mockRejectedValue(
      new ComposioApiError(502, undefined, "publish X post failed (502)"),
    );
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toMatchObject({ retried: 0, failed: 1 });
    expect(attemptUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          outcome: "failed_permanent",
          errorKind: "provider_unavailable",
        }),
      }),
    );
    expect(settleCall().data).toEqual({
      status: "FAILED",
      lastError: "publish X post failed (502)",
      attemptCount: 3,
      nextAttemptAt: null,
      leaseToken: null,
      leaseExpiresAt: null,
      revision: { increment: 1 },
    });
  });

  it("fails permanently when a retry would land outside the retry window", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    socialPostFindFirstMock.mockReset();
    socialPostFindFirstMock
      .mockResolvedValueOnce({
        ...duePost,
        scheduledAt: new Date(NOW.getTime() - 14.5 * 60_000),
      })
      .mockResolvedValue(null);
    publishXPostMock.mockRejectedValue(
      new ComposioApiError(429, undefined, "publish X post failed (429)"),
    );
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toMatchObject({ retried: 0, failed: 1 });
    expect(settleCall().data.status).toBe("FAILED");
  });

  it("fails permanently on a rejected post at the first try", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    publishXPostMock.mockRejectedValue(
      new ComposioToolError({
        message: "X refused the post",
        providerMessage: "Duplicate content",
        providerStatus: 403,
      }),
    );
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toMatchObject({ retried: 0, failed: 1 });
    expect(attemptUpdateMock).toHaveBeenCalledWith({
      where: { id: ATTEMPT_ID },
      data: {
        finishedAt: NOW,
        outcome: "failed_permanent",
        errorKind: "rejected",
        providerOutcome: "X rejected the post (403): Duplicate content",
        externalId: null,
      },
    });
    expect(settleCall().data).toEqual({
      status: "FAILED",
      lastError: "X rejected the post (403): Duplicate content",
      attemptCount: 1,
      nextAttemptAt: null,
      leaseToken: null,
      leaseExpiresAt: null,
      revision: { increment: 1 },
    });
  });

  // A later post on the flagged connection is covered by "keeps a claimed post scheduled for a reconnect".
  it.each([
    ["X", "x", "Unauthorized: token expired"],
    ["YouTube", "youtube", "invalid_grant: Token has been expired or revoked."],
  ])(
    "keeps the post for a reconnect when %s refuses the login",
    async (label, provider, providerMessage) => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce({
          ...duePost,
          provider,
          ...(provider === "youtube" && { media: [CLIP_REF] }),
          socialConnection: { ...activeConnection, provider },
        })
        .mockResolvedValue(null);
      ssrfSafeFetchMock.mockImplementation(async () =>
        mediaResponse(new Uint8Array([1, 2, 3]), "video/mp4"),
      );
      publishXPostMock.mockRejectedValue(
        new ComposioToolError({
          message: `${label} refused the post`,
          providerMessage,
          providerStatus: 401,
        }),
      );
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        retried: 1,
        failed: 0,
      });
      expect(settleCall().data).toMatchObject({
        status: "SCHEDULED",
        attemptCount: 0,
        lastError: `${label} needs reconnecting in Channels. This post goes out after you reconnect.`,
      });
      expect(connectionUpdateManyMock).toHaveBeenCalledWith({
        where: { id: SOCIAL_CONNECTION_ID, status: "active" },
        data: { status: "reauthorization_required" },
      });
    },
  );

  const connectionGone = () =>
    new ComposioApiError(
      400,
      undefined,
      "upload X video or GIF failed (400)",
      null,
      "No active connection found for toolkit(s) 'twitter' in this session.",
    );

  it("keeps a post scheduled and asks for a reconnect when the account is gone at Composio", async () => {
    const warnings = expectCoreLog(
      "warn",
      "A Social post publish attempt failed",
    );
    publishXPostMock.mockRejectedValue(connectionGone());
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toMatchObject({ retried: 1, failed: 0 });
    expect(connectionUpdateManyMock).toHaveBeenCalledTimes(1);
    expect(connectionUpdateManyMock).toHaveBeenCalledWith({
      where: { id: SOCIAL_CONNECTION_ID, status: "active" },
      data: { status: "reauthorization_required" },
    });
    expect(settleCall().data).toMatchObject({
      status: "SCHEDULED",
      attemptCount: 0,
      nextAttemptAt: null,
      lastError:
        "X needs reconnecting in Channels. This post goes out after you reconnect.",
    });
    expect(settleCall().data).not.toHaveProperty("scheduledAt");
    expect(warnings[0]?.event).toMatchObject({
      publishFailure: { kind: "connection_gone", retrying: false },
    });
  });

  it("waits for a reconnect, without posting, when X's tier lookup finds the account gone", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    resolveXSubscriptionTypeMock.mockRejectedValue(connectionGone());
    const { publishDueSocialPosts } = await loadService();

    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      retried: 1,
      failed: 0,
    });
    expect(resolveXSubscriptionTypeMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: SOCIAL_CONNECTION_ID }),
      expect.objectContaining({ throwIfGone: true }),
    );
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(settleCall().data).toMatchObject({
      status: "SCHEDULED",
      attemptCount: 0,
      lastError:
        "X needs reconnecting in Channels. This post goes out after you reconnect.",
    });
  });

  describe("YouTube's daily upload quota", () => {
    const quotaExceeded = () =>
      new ComposioToolError({
        message: "YouTube rejected the post",
        providerMessage:
          "Quota exceeded for quota metric 'Video Uploads' and limit 'Video Uploads per day'",
        providerStatus: 429,
      });
    const youtubePost = {
      ...duePost,
      provider: "youtube",
      media: [CLIP_REF],
      // Its earlier tries spent the usual attempts.
      attemptCount: 2,
      socialConnection: { ...activeConnection, provider: "youtube" },
    };
    // 03:00 in Los Angeles (PDT): the quota resets at 07:00 UTC next day.
    const RESET_AT = new Date("2026-09-16T07:00:00.000Z");

    beforeEach(() => {
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce(youtubePost)
        .mockResolvedValue(null);
      publishXPostMock.mockRejectedValue(quotaExceeded());
      ssrfSafeFetchMock.mockImplementation(async () =>
        mediaResponse(new Uint8Array([1, 2, 3]), "video/mp4"),
      );
    });

    it("moves the post to just after the reset with fresh tries, in the owner's words", async () => {
      const warnings = expectCoreLog(
        "warn",
        "A Social post publish attempt failed",
      );
      attemptFindFirstMock.mockResolvedValue({
        startedAt: new Date(NOW.getTime() - 10 * 60_000),
      });
      const { publishDueSocialPosts, DAILY_QUOTA_JITTER_MS } =
        await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        retried: 1,
        failed: 0,
      });
      const data = settleCall().data;
      expect(data).toMatchObject({
        status: "SCHEDULED",
        attemptCount: 0,
        nextAttemptAt: null,
        lastError:
          "YouTube's daily upload limit is reached; this goes out after it resets.",
      });
      const delay = data.scheduledAt.getTime() - RESET_AT.getTime();
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThan(DAILY_QUOTA_JITTER_MS);
      expect(attemptUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            outcome: "failed_transient",
            errorKind: "daily_quota",
          }),
        }),
      );
      expect(warnings[0]?.event).toMatchObject({
        publishFailure: { kind: "daily_quota" },
      });
    });

    it("misses a post the quota held for more than a day", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      attemptFindFirstMock.mockResolvedValue({
        startedAt: new Date(NOW.getTime() - 20 * 60 * 60_000),
      });
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        missed: 1,
      });
      expect(settleCall().data).toMatchObject({
        status: "MISSED",
        lastError:
          "Missed: YouTube's daily upload limit held it for more than a day",
      });
    });

    it("still gives one try after the reset to tries that straddled midnight, whatever the jitter", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      const random = vi.spyOn(Math, "random").mockReturnValue(0.999);
      onTestFinished(() => random.mockRestore());
      // First tried 23:50 the day before in Los Angeles: just over a day
      // before the reset.
      attemptFindFirstMock.mockResolvedValue({
        startedAt: new Date(NOW.getTime() - (3 * 60 + 10) * 60_000),
      });
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        retried: 1,
      });
      expect(settleCall().data).toMatchObject({ status: "SCHEDULED" });
    });
  });

  describe("an unconfirmed YouTube upload", () => {
    const youtubePost = {
      ...duePost,
      provider: "youtube",
      media: [CLIP_REF],
      socialConnection: { ...activeConnection, provider: "youtube" },
    };
    const UPLOAD_STARTED_AT = new Date(NOW.getTime() - 11 * 60_000);
    const unconfirmedBefore = (
      startedAt: Date | null,
      providerOutcome:
        | string
        | null = 'Upload unconfirmed, uploaded as "Hello world"',
    ) =>
      attemptFindFirstMock.mockImplementation(async ({ where }) =>
        where.errorKind === "upload_unconfirmed" && startedAt
          ? { startedAt, providerOutcome }
          : null,
      );

    beforeEach(() => {
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce(youtubePost)
        .mockResolvedValue(null);
      ssrfSafeFetchMock.mockImplementation(async () =>
        mediaResponse(new Uint8Array([1, 2, 3]), "video/mp4"),
      );
    });

    it("looks the video up ten minutes later instead of failing", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      unconfirmedBefore(null);
      publishXPostMock.mockRejectedValue(
        new ComposioPublishOutcomeUnknownError("YouTube"),
      );
      const { publishDueSocialPosts, UPLOAD_CHECK_DELAY_MS } =
        await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        retried: 1,
        failed: 0,
      });
      expect(findYouTubeUploadMock).not.toHaveBeenCalled();
      expect(settleCall().data).toMatchObject({
        status: "SCHEDULED",
        scheduledAt: new Date(NOW.getTime() + UPLOAD_CHECK_DELAY_MS),
        nextAttemptAt: null,
        attemptCount: 0,
        lastError: "Checking YouTube for this upload before trying again.",
      });
      expect(attemptUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            outcome: "failed_transient",
            errorKind: "upload_unconfirmed",
            providerOutcome: 'Upload unconfirmed, uploaded as "Hello world"',
          }),
        }),
      );
    });

    it("looks for the title it uploaded, not one edited since", async () => {
      unconfirmedBefore(
        UPLOAD_STARTED_AT,
        'Upload unconfirmed, uploaded as "Launch day"',
      );
      const { publishDueSocialPosts } = await loadService();

      await publishDueSocialPosts(syncContext);
      expect(findYouTubeUploadMock).toHaveBeenCalledWith(
        expect.anything(),
        UPLOAD_STARTED_AT,
        "Launch day",
      );
    });

    it("falls back to the current title for an attempt that kept none", async () => {
      unconfirmedBefore(
        UPLOAD_STARTED_AT,
        "The publishing result could not be confirmed. Check YouTube before retrying to avoid a duplicate post.",
      );
      const { publishDueSocialPosts } = await loadService();

      await publishDueSocialPosts(syncContext);
      expect(findYouTubeUploadMock).toHaveBeenCalledWith(
        expect.anything(),
        UPLOAD_STARTED_AT,
        "Hello world",
      );
    });

    describe("found over an hour late", () => {
      beforeEach(() => {
        socialPostFindFirstMock
          .mockReset()
          .mockResolvedValueOnce({
            ...youtubePost,
            scheduledAt: new Date(NOW.getTime() - 70 * 60_000),
          })
          .mockResolvedValue(null);
        unconfirmedBefore(new Date(NOW.getTime() - 80 * 60_000));
      });

      it("marks a live video published instead of missed", async () => {
        findYouTubeUploadMock.mockResolvedValue({
          externalId: "yt_123",
          publishedUrl: "https://www.youtube.com/watch?v=yt_123",
          toolSlug: "YOUTUBE_LIST_CHANNEL_VIDEOS",
        });
        const { publishDueSocialPosts } = await loadService();

        expect(await publishDueSocialPosts(syncContext)).toMatchObject({
          published: 1,
          missed: 0,
        });
        expect(settleCall().data).toMatchObject({
          status: "PUBLISHED",
          publishedExternalId: "yt_123",
        });
      });

      it("misses it without uploading again when the video is not there", async () => {
        const { publishDueSocialPosts } = await loadService();

        expect(await publishDueSocialPosts(syncContext)).toMatchObject({
          missed: 1,
        });
        expect(publishXPostMock).not.toHaveBeenCalled();
        expect(attemptUpdateMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ outcome: "missed" }),
          }),
        );
        expect(settleCall().data).toMatchObject({
          status: "MISSED",
          lastError: "Missed: found 70 minutes after the planned time",
        });
      });
    });

    it("marks the post published when the channel has the video", async () => {
      unconfirmedBefore(UPLOAD_STARTED_AT);
      findYouTubeUploadMock.mockResolvedValue({
        externalId: "yt_123",
        publishedUrl: "https://www.youtube.com/watch?v=yt_123",
        providerOutcome: "public, found after an unconfirmed upload",
        toolSlug: "YOUTUBE_LIST_CHANNEL_VIDEOS",
      });
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        published: 1,
      });
      expect(findYouTubeUploadMock).toHaveBeenCalledWith(
        expect.objectContaining({ externalAccountId: "x_account" }),
        UPLOAD_STARTED_AT,
        "Hello world",
      );
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(settleCall().data).toMatchObject({
        status: "PUBLISHED",
        publishedExternalId: "yt_123",
      });
    });

    it("uploads once more when the channel does not have it", async () => {
      unconfirmedBefore(UPLOAD_STARTED_AT);
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        published: 1,
      });
      expect(findYouTubeUploadMock).toHaveBeenCalledOnce();
      expect(publishXPostMock).toHaveBeenCalledOnce();
    });

    it("fails a second unconfirmed upload for the owner to check", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      unconfirmedBefore(UPLOAD_STARTED_AT);
      publishXPostMock.mockRejectedValue(
        new ComposioPublishOutcomeUnknownError("YouTube"),
      );
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
        retried: 0,
      });
      expect(settleCall().data.lastError).toContain(
        "Check YouTube before retrying",
      );
    });

    it("never uploads again when the lookup fails", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      unconfirmedBefore(UPLOAD_STARTED_AT);
      findYouTubeUploadMock.mockRejectedValue(
        new ComposioToolError({
          message: "YouTube refused the uploads list",
          providerMessage: "Bad request",
          providerStatus: 400,
        }),
      );
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
    });
  });

  describe("held posts' reasons", () => {
    const PAUSED_PROJECT_ID = "99999999-9999-4999-8999-999999999999";

    it("tells the owner a due post waits for the paid plan or a reconnect", async () => {
      socialPostUpdateManyMock
        .mockResolvedValueOnce({ count: 2 })
        .mockResolvedValueOnce({ count: 1 });
      const { markHeldSocialPosts } = await loadService();

      expect(await markHeldSocialPosts([PAUSED_PROJECT_ID], NOW)).toBe(3);
      // The publish run already found the paused Projects.
      expect(projectFindManyMock).not.toHaveBeenCalled();
      const due = { status: "SCHEDULED", scheduledAt: { lte: NOW } };
      expect(socialPostUpdateManyMock).toHaveBeenNthCalledWith(1, {
        where: {
          ...due,
          projectId: { in: [PAUSED_PROJECT_ID] },
          OR: [
            { lastError: null },
            { lastError: { not: "Paused until your CMO plan is paid." } },
          ],
        },
        data: { lastError: "Paused until your CMO plan is paid." },
      });
      expect(socialPostUpdateManyMock).toHaveBeenNthCalledWith(2, {
        where: {
          ...due,
          projectId: { notIn: [PAUSED_PROJECT_ID] },
          socialConnection: {
            is: {
              status: { in: ["reauthorization_required", "disconnected"] },
            },
          },
          OR: [
            { lastError: null },
            { lastError: { not: { contains: "reconnect" } } },
          ],
        },
        data: { lastError: "Social connection needs reconnecting" },
      });
    });

    it("only marks reconnects when no plan is paused", async () => {
      socialPostUpdateManyMock.mockResolvedValue({ count: 0 });
      const { markHeldSocialPosts } = await loadService();

      expect(await markHeldSocialPosts([], NOW)).toBe(0);
      expect(socialPostUpdateManyMock).toHaveBeenCalledOnce();
      expect(
        socialPostUpdateManyMock.mock.calls[0]?.[0].where,
      ).not.toHaveProperty("projectId");
    });
  });

  it("fails the post when the account is gone and flagging the connection fails", async () => {
    expectCoreLog("warn", "Could not flag a Social connection for reconnect");
    expectCoreLog("warn", "A Social post publish attempt failed");
    publishXPostMock.mockRejectedValue(connectionGone());
    connectionUpdateManyMock.mockRejectedValue(new Error("db down"));
    const { publishDueSocialPosts } = await loadService();

    expect(await publishDueSocialPosts(syncContext)).toMatchObject({
      retried: 0,
      failed: 1,
    });
    expect(settleCall().data).toMatchObject({
      status: "FAILED",
      lastError: "Social connection needs reconnecting",
    });
  });

  it("still fails the post when flagging the connection fails", async () => {
    const flagWarnings = expectCoreLog(
      "warn",
      "Could not flag a Social connection for reconnect",
    );
    expectCoreLog("warn", "A Social post publish attempt failed");
    publishXPostMock.mockRejectedValue(
      new ComposioToolError({
        message: "X refused the post",
        providerMessage: "Unauthorized",
        providerStatus: 401,
      }),
    );
    connectionUpdateManyMock.mockRejectedValue(new Error("db down"));
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toMatchObject({ retried: 0, failed: 1 });
    expect(settleCall().data.status).toBe("FAILED");
    expect(flagWarnings[0]).toMatchObject({
      why: "The database update failed",
    });
    expect(causeMessage(flagWarnings[0]?.cause)).toBe("db down");
    // The all-digit test UUIDs read as card numbers to redaction, so only the key.
    expect(flagWarnings[0]?.event).toHaveProperty("socialConnection.id");
  });

  it.each([
    [
      "a Composio API 401",
      new ComposioApiError(401, undefined, "publish X post failed (401)"),
    ],
    [
      "a provider rejection",
      new ComposioToolError({
        message: "X refused the post",
        providerMessage: "Unprocessable entity",
        providerStatus: 422,
      }),
    ],
  ])("does not flag the connection for %s", async (_name, error) => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    publishXPostMock.mockRejectedValue(error);
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toMatchObject({ retried: 0, failed: 1 });
    expect(settleCall().data.status).toBe("FAILED");
    expect(connectionUpdateManyMock).not.toHaveBeenCalled();
  });

  it("redacts provider secrets from both persisted failure summaries", async () => {
    expectCoreLog("warn", "A Social post publish attempt failed");
    const opaqueId = "opaque_1234567890abcdefghijklmnopqrstuvwxyz";
    publishXPostMock.mockRejectedValue(
      new ComposioToolError({
        message: "X refused the post",
        providerMessage: `Duplicate content session sess_1 Bearer bearer-secret api_key=api-secret https://internal.example/path ${opaqueId} {"access_token":"short-secret","client_secret":"client-secret","authorization":"Basic dXNlcjpwYXNz","password":"my secret"}`,
        providerStatus: 403,
      }),
    );
    const { publishDueSocialPosts } = await loadService();

    await publishDueSocialPosts(syncContext);

    const providerOutcome = attemptUpdateMock.mock.calls[0]?.[0].data
      .providerOutcome as string;
    const lastError = settleCall().data.lastError as string;
    for (const persistedValue of [providerOutcome, lastError]) {
      expect(persistedValue).toContain("Duplicate content");
      expect(persistedValue).not.toContain("sess_1");
      expect(persistedValue).not.toContain("bearer-secret");
      expect(persistedValue).not.toContain("api-secret");
      expect(persistedValue).not.toContain("internal.example");
      expect(persistedValue).not.toContain(opaqueId);
      expect(persistedValue).not.toContain("short-secret");
      expect(persistedValue).not.toContain("client-secret");
      expect(persistedValue).not.toContain("dXNlcjpwYXNz");
      expect(persistedValue).not.toContain("my secret");
    }
  });

  describe("media", () => {
    function claimWithMedia(media: unknown[]) {
      socialPostFindFirstMock.mockReset();
      socialPostFindFirstMock
        .mockResolvedValueOnce({ ...duePost, media })
        .mockResolvedValue(null);
    }

    it.each([
      ...["x", "linkedin", "facebook"].map((provider) => ({
        provider,
        planning: { visual: "The shop window" },
        media: [],
        missing: "image",
      })),
      {
        provider: "x",
        planning: { script: "Here is how we make your order." },
        media: [],
        missing: "video",
      },
      {
        provider: "x",
        planning: { commercialJobId: POST_ID },
        media: [],
        missing: "video",
      },
      {
        provider: "linkedin",
        planning: {
          format: "images",
          slides: ["Cover", "One", "Two", "Three"],
        },
        media: [IMAGE_REF, { ...IMAGE_REF, name: "one.png" }],
        missing: "4 slides",
      },
    ])(
      "holds a planned post missing $missing on $provider for production",
      async ({ provider, planning, media, missing }) => {
        socialPostFindFirstMock
          .mockReset()
          .mockResolvedValueOnce({
            ...duePost,
            provider,
            socialConnection: { ...activeConnection, provider },
            marketingStrategyId:
              "commercialJobId" in planning ? null : "strategy",
            planning,
            media,
          })
          .mockResolvedValue(null);
        const { publishDueSocialPosts } = await loadService();

        expect(await publishDueSocialPosts(syncContext)).toMatchObject({
          skipped: 1,
          failed: 0,
          published: 0,
          retried: 0,
        });
        expect(publishXPostMock).not.toHaveBeenCalled();
        expect(attemptCreateMock).not.toHaveBeenCalled();
        expect(settleCall().data.lastError).toMatch(/^Waiting for media\./);
        expect(settleCall().data).toMatchObject({
          status: "DRAFT",
          leaseToken: null,
          attemptCount: 0,
          lastError: expect.stringContaining(missing),
        });
      },
    );

    it("puts a scheduled post Alexa sent back to a draft until she approves it", async () => {
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce({
          ...duePost,
          marketingStrategyId: "strategy",
          planning: {
            humanReview: {
              status: "regenerating",
              reviewerName: "Alexa",
              reviewedAt: NOW.toISOString(),
              requestedTarget: "visual",
            },
          },
        })
        .mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        skipped: 1,
        published: 0,
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(settleCall().data).toMatchObject({
        status: "DRAFT",
        scheduledByUserId: null,
        leaseToken: null,
        attemptCount: 0,
      });
      expect(settleCall().data.lastError).toBeUndefined();
    });

    it("publishes a planned text-only X post without attachments", async () => {
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce({
          ...duePost,
          marketingStrategyId: "strategy",
          planning: { format: "post" },
        })
        .mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        published: 1,
      });
      expect(publishXPostMock).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "x", media: [] }),
      );
    });

    it.each([2, 20])(
      "passes all %s stored image refs to the adapter without downloading them",
      async (count) => {
        const media = Array.from({ length: count }, (_, index) => ({
          ...IMAGE_REF,
          name: `image-${index + 1}.png`,
        }));
        claimWithMedia(media);
        const { publishDueSocialPosts } = await loadService();

        const result = await publishDueSocialPosts(syncContext);

        expect(result).toMatchObject({ published: 1 });
        expect(ssrfSafeFetchMock).not.toHaveBeenCalled();
        expect(publishXPostMock).toHaveBeenCalledWith(
          expect.objectContaining({ media }),
        );
      },
    );

    it("does not contact the provider when coworker access is revoked before dispatch", async () => {
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce({
          ...duePost,
          media: [IMAGE_REF],
          scheduledByUserId: USER_ID,
          scheduledByCoworker: { id: "cow_123", vendorId: "vendor_123" },
          workspace: { organizationId: null },
        })
        .mockResolvedValue(null);
      publishingAccessMock
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(forbidden("Grant revoked"));
      const { publishDueSocialPosts } = await loadService();

      const result = await publishDueSocialPosts(syncContext);

      expect(result).toMatchObject({ failed: 1, published: 0 });
      expect(publishingAccessMock).toHaveBeenCalledTimes(2);
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(attemptUpdateMock).toHaveBeenCalledWith({
        where: { id: ATTEMPT_ID },
        data: {
          finishedAt: NOW,
          outcome: "authorization_revoked",
          errorKind: null,
          providerOutcome: null,
          externalId: null,
        },
      });
      expect(settleCall().data).toMatchObject({
        status: "FAILED",
        nextAttemptAt: null,
      });
    });

    it("fails permanently when stored media violates the provider rules", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      claimWithMedia([IMAGE_REF, CLIP_REF]);
      const { publishDueSocialPosts } = await loadService();

      const result = await publishDueSocialPosts(syncContext);

      expect(result).toMatchObject({ failed: 1, retried: 0 });
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(attemptUpdateMock).toHaveBeenCalledWith({
        where: { id: ATTEMPT_ID },
        data: expect.objectContaining({
          outcome: "failed_permanent",
          errorKind: "media_type_mismatch",
          providerOutcome:
            "The attached media no longer matches X publishing rules",
        }),
      });
      expect(settleCall().data.status).toBe("FAILED");
    });

    it("fails permanently when the stored media cannot be read", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      expectCoreLogWhys(
        "warn",
        "A social post's media could not be read for publishing",
        ["The post's media column does not match the media list schema"],
      );
      claimWithMedia([{ pathname: 1 }]);
      const { publishDueSocialPosts } = await loadService();

      const result = await publishDueSocialPosts(syncContext);

      expect(result).toMatchObject({ failed: 1 });
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(attemptUpdateMock).toHaveBeenCalledWith({
        where: { id: ATTEMPT_ID },
        data: expect.objectContaining({
          outcome: "failed_permanent",
          errorKind: "media_missing",
        }),
      });
    });

    it("reports coming soon before checking a TikTok post's missing video", async () => {
      socialPostFindFirstMock.mockReset();
      socialPostFindFirstMock
        .mockResolvedValueOnce({ ...duePost, provider: "tiktok", media: [] })
        .mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();

      const result = await publishDueSocialPosts(syncContext);

      expect(result).toMatchObject({ failed: 1, published: 0 });
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(attemptCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          outcome: "failed_permanent",
          providerOutcome:
            "TikTok is coming soon. Available now: X, YouTube, LinkedIn, Instagram, and Facebook.",
        }),
        select: { id: true },
      });
    });

    it("fails an Instagram post without media before contacting the provider", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      socialPostFindFirstMock
        .mockReset()
        .mockResolvedValueOnce({
          ...duePost,
          provider: "instagram",
          media: [],
          socialConnection: { ...activeConnection, provider: "instagram" },
        })
        .mockResolvedValue(null);
      const { publishDueSocialPosts } = await loadService();

      expect(await publishDueSocialPosts(syncContext)).toMatchObject({
        failed: 1,
        published: 0,
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
      expect(attemptUpdateMock).toHaveBeenCalledWith({
        where: { id: ATTEMPT_ID },
        data: expect.objectContaining({
          outcome: "failed_permanent",
          errorKind: "media_missing",
          providerOutcome: "Instagram requires at least one image or video",
        }),
      });
    });
  });

  it("skips a post another worker claimed first", async () => {
    socialPostUpdateManyMock.mockResolvedValueOnce({ count: 0 });
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toEqual({
      claimed: 0,
      published: 0,
      retried: 0,
      failed: 0,
      missed: 0,
      skipped: 1,
      pausedProjectIds: [],
    });
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(attemptCreateMock).not.toHaveBeenCalled();
  });

  it("does not overwrite a post whose lease was lost mid-publish", async () => {
    const leaseWarnings = expectCoreLog(
      "warn",
      "Left a Social post untouched after losing its publish lease",
    );
    socialPostUpdateManyMock
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toMatchObject({ claimed: 1, published: 0, skipped: 1 });
    expect(socialPostUpdateManyMock).toHaveBeenCalledTimes(2);
    expect(attemptUpdateMock).toHaveBeenCalledTimes(1);
    expect(leaseWarnings[0]).toMatchObject({
      why: "Another worker took over the post's publish lease first",
    });
    expect(leaseWarnings[0]?.event).toMatchObject({
      operation: "social_post_publish",
      socialPost: { status: "PUBLISHED" },
    });
  });

  it("stops claiming once the sync context asks to stop", async () => {
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts({
      ...syncContext,
      shouldContinue: () => false,
    });

    expect(result).toEqual({
      claimed: 0,
      published: 0,
      retried: 0,
      failed: 0,
      missed: 0,
      skipped: 0,
      pausedProjectIds: [],
    });
    expect(socialPostFindFirstMock).not.toHaveBeenCalled();
  });

  describe("publishSocialPostNow", () => {
    const failedPost = {
      ...duePost,
      status: "FAILED",
      attemptCount: 3,
      lastError: "publish X post failed (502)",
      revision: 4,
    };

    beforeEach(() => {
      socialPostFindFirstMock.mockReset();
      socialPostFindFirstMock.mockResolvedValue(failedPost);
    });

    it.each([
      { planning: { visual: "Our studio" }, media: [] },
      { planning: { shortFormat: "talking" }, media: [] },
      { planning: { commercialJobId: POST_ID }, media: [] },
      {
        planning: {
          format: "carousel",
          slides: ["Cover", "One", "Two", "Three"],
        },
        media: [IMAGE_REF, { ...IMAGE_REF, name: "one.png" }],
      },
    ])(
      "refuses an incomplete planned post before claiming it ($planning)",
      async ({ planning, media }) => {
        socialPostFindFirstMock.mockResolvedValue({
          ...failedPost,
          marketingStrategyId:
            "commercialJobId" in planning ? null : "strategy",
          planning,
          media,
        });
        const { publishSocialPostNow } = await loadService();
        await expect(
          publishSocialPostNow({
            projectId: PROJECT_ID,
            workspaceId: WORKSPACE_ID,
            userId: USER_ID,
            postId: POST_ID,
            revision: 4,
          }),
        ).rejects.toMatchObject({ status: 409 });
        expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
        expect(attemptCreateMock).not.toHaveBeenCalled();
        expect(publishXPostMock).not.toHaveBeenCalled();
      },
    );

    describe.each(["closingAt", "closedAt"])("a Project with %s", (field) => {
      it.each(["DRAFT", "SCHEDULED", "FAILED", "MISSED"])(
        "rejects publishing a %s post",
        async (status) => {
          projectFindFirstMock.mockResolvedValue({
            id: PROJECT_ID,
            [field]: NOW,
          });
          socialPostFindFirstMock.mockResolvedValue({ ...failedPost, status });
          const { publishSocialPostNow } = await loadService();

          await expect(
            publishSocialPostNow({
              projectId: PROJECT_ID,
              workspaceId: WORKSPACE_ID,
              userId: USER_ID,
              postId: POST_ID,
              revision: 4,
            }),
          ).rejects.toMatchObject({
            status: 409,
            message:
              "Cannot publish Social posts in a closing or closed Project",
          });
          expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
          expect(attemptCreateMock).not.toHaveBeenCalled();
          expect(publishXPostMock).not.toHaveBeenCalled();
        },
      );
    });

    it("resets a failed post, claims it, and publishes inline", async () => {
      const { publishSocialPostNow } = await loadService();

      const post = await publishSocialPostNow({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        postId: POST_ID,
        revision: 4,
      });

      expect(socialPostFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: POST_ID,
            projectId: PROJECT_ID,
            workspaceId: WORKSPACE_ID,
          },
        }),
      );
      expect(claimCall()).toEqual({
        where: { id: POST_ID, revision: 4 },
        data: {
          status: "PUBLISHING",
          scheduledAt: NOW,
          scheduledByUserId: USER_ID,
          scheduledByCoworkerId: null,
          attemptCount: 0,
          nextAttemptAt: null,
          lastError: null,
          needsAttentionReason: null,
          leaseToken: expect.any(String),
          leaseExpiresAt: new Date(NOW.getTime() + 5 * 60_000),
          lastAttemptAt: NOW,
          revision: { increment: 1 },
        },
      });
      expect(attemptCreateMock).toHaveBeenCalledWith({
        data: {
          socialPostId: POST_ID,
          attempt: 1,
          trigger: "publish_now",
          actorUserId: USER_ID,
          toolSlug: "TWITTER_CREATION_OF_A_POST",
        },
        select: { id: true },
      });
      expect(publishXPostMock).toHaveBeenCalledTimes(1);
      expect(settleCall()).toMatchObject({
        where: { id: POST_ID, leaseToken: claimCall().data.leaseToken },
        data: { status: "PUBLISHED", attemptCount: 1 },
      });
      expect(getSocialPostMock).toHaveBeenCalledWith({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        postId: POST_ID,
      });
      expect(post).toEqual({ id: POST_ID, status: "PUBLISHED" });
    });

    it("returns the failed post when X rejects a publish-now", async () => {
      expectCoreLog("warn", "A Social post publish attempt failed");
      publishXPostMock.mockRejectedValue(
        new ComposioToolError({
          message: "X refused the post",
          providerMessage: "Duplicate content",
        }),
      );
      getSocialPostMock.mockResolvedValue({ id: POST_ID, status: "FAILED" });
      const { publishSocialPostNow } = await loadService();

      const post = await publishSocialPostNow({
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        postId: POST_ID,
        revision: 4,
      });

      expect(settleCall().data).toMatchObject({
        status: "FAILED",
        attemptCount: 1,
      });
      expect(post).toEqual({ id: POST_ID, status: "FAILED" });
    });

    it("rejects a stale revision before claiming", async () => {
      const { publishSocialPostNow } = await loadService();

      await expect(
        publishSocialPostNow({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          postId: POST_ID,
          revision: 3,
        }),
      ).rejects.toMatchObject({
        status: 409,
        message: "Social post was modified, reload and retry",
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
      expect(publishXPostMock).not.toHaveBeenCalled();
    });

    it("maps a lost claim race to the same conflict", async () => {
      socialPostUpdateManyMock.mockResolvedValueOnce({ count: 0 });
      const { publishSocialPostNow } = await loadService();

      await expect(
        publishSocialPostNow({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          postId: POST_ID,
          revision: 4,
        }),
      ).rejects.toMatchObject({
        status: 409,
        message: "Social post was modified, reload and retry",
      });
      expect(publishXPostMock).not.toHaveBeenCalled();
    });

    it("returns not found for a post outside the Project", async () => {
      socialPostFindFirstMock.mockResolvedValue(null);
      const { publishSocialPostNow } = await loadService();

      await expect(
        publishSocialPostNow({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          postId: POST_ID,
          revision: 4,
        }),
      ).rejects.toMatchObject({
        status: 404,
        message: "Social post not found",
      });
    });

    it.each(["NEEDS_APPROVAL", "PUBLISHING", "PUBLISHED", "CANCELED"])(
      "refuses to publish a %s post now",
      async (status) => {
        socialPostFindFirstMock.mockResolvedValue({ ...failedPost, status });
        const { publishSocialPostNow } = await loadService();

        await expect(
          publishSocialPostNow({
            projectId: PROJECT_ID,
            workspaceId: WORKSPACE_ID,
            userId: USER_ID,
            postId: POST_ID,
            revision: 4,
          }),
        ).rejects.toMatchObject({ status: 409 });
        expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
      },
    );

    it("requires an active connection to publish a draft now", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...failedPost,
        status: "DRAFT",
        scheduledAt: null,
        socialConnection: {
          ...activeConnection,
          status: "reauthorization_required",
        },
      });
      const { publishSocialPostNow } = await loadService();

      await expect(
        publishSocialPostNow({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          postId: POST_ID,
          revision: 4,
        }),
      ).rejects.toMatchObject({
        status: 409,
        message: "Social connection is not active",
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    });

    it("requires a connection to publish a draft now", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...failedPost,
        status: "DRAFT",
        scheduledAt: null,
        socialConnection: null,
      });
      const { publishSocialPostNow } = await loadService();

      await expect(
        publishSocialPostNow({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          postId: POST_ID,
          revision: 4,
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: "A social connection is required to publish a post",
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
    });

    it("refuses to publish an Instagram draft without media before claiming it", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...failedPost,
        status: "DRAFT",
        provider: "instagram",
        media: [],
        scheduledAt: null,
        socialConnection: { ...activeConnection, provider: "instagram" },
      });
      const { publishSocialPostNow } = await loadService();

      await expect(
        publishSocialPostNow({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          postId: POST_ID,
          revision: 4,
        }),
      ).rejects.toMatchObject({
        status: 400,
        message: "Instagram requires at least one image or video",
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
      expect(attemptCreateMock).not.toHaveBeenCalled();
      expect(publishXPostMock).not.toHaveBeenCalled();
    });

    it.each(DISABLED_PROVIDERS)(
      "refuses to publish a %s post now before claiming or contacting the provider",
      async (provider, label) => {
        socialPostFindFirstMock.mockResolvedValue({
          ...failedPost,
          status: "DRAFT",
          provider,
          media: [],
          scheduledAt: null,
          socialConnection: { ...activeConnection, provider },
        });
        const { publishSocialPostNow } = await loadService();

        await expect(
          publishSocialPostNow({
            projectId: PROJECT_ID,
            workspaceId: WORKSPACE_ID,
            userId: USER_ID,
            postId: POST_ID,
            revision: 4,
          }),
        ).rejects.toMatchObject({
          status: 400,
          message: `${label} is coming soon. Available now: X, YouTube, LinkedIn, Instagram, and Facebook.`,
        });
        expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
        expect(attemptCreateMock).not.toHaveBeenCalled();
        expect(publishXPostMock).not.toHaveBeenCalled();
        expect(ssrfSafeFetchMock).not.toHaveBeenCalled();
      },
    );

    it("rejects a disabled account even when the stored post provider is X", async () => {
      socialPostFindFirstMock.mockResolvedValue({
        ...failedPost,
        socialConnection: { ...activeConnection, provider: "tiktok" },
      });
      const { publishSocialPostNow } = await loadService();

      await expect(
        publishSocialPostNow({
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          postId: POST_ID,
          revision: 4,
        }),
      ).rejects.toMatchObject({
        status: 400,
        message:
          "TikTok is coming soon. Available now: X, YouTube, LinkedIn, Instagram, and Facebook.",
      });
      expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
      expect(publishXPostMock).not.toHaveBeenCalled();
    });
  });
  it("checks delegation immediately before publishing a coworker-scheduled post", async () => {
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({
        ...duePost,
        scheduledByUserId: USER_ID,
        scheduledByCoworker: { id: "cow_123", vendorId: "vendor_123" },
        workspace: { organizationId: null },
      })
      .mockResolvedValue(null);
    publishingAccessMock.mockResolvedValue(undefined);
    const { publishDueSocialPosts } = await loadService();
    const result = await publishDueSocialPosts(syncContext);
    expect(publishingAccessMock).toHaveBeenCalledWith(
      {
        actor: "coworker",
        coworkerId: "cow_123",
        vendorId: "vendor_123",
        context: { userId: USER_ID, organizationId: null },
      },
      WORKSPACE_ID,
    );
    expect(result.published).toBe(1);
  });
  it("fails revoked coworker schedules without contacting X", async () => {
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({
        ...duePost,
        scheduledByUserId: USER_ID,
        scheduledByCoworker: { id: "cow_123", vendorId: "vendor_123" },
        workspace: { organizationId: null },
      })
      .mockResolvedValue(null);
    publishingAccessMock.mockRejectedValue(forbidden("Grant revoked"));
    const { publishDueSocialPosts } = await loadService();
    const result = await publishDueSocialPosts(syncContext);
    expect(result.failed).toBe(1);
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(settleCall().data).toMatchObject({
      status: "FAILED",
      nextAttemptAt: null,
    });
    expect(attemptCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          outcome: "authorization_revoked",
          toolSlug: null,
        }),
      }),
    );
  });

  it("claims and fails a coworker schedule whose contextual user was deleted", async () => {
    socialPostFindFirstMock
      .mockReset()
      .mockResolvedValueOnce({
        ...duePost,
        scheduledByUserId: null,
        scheduledByCoworker: { id: "cow_123", vendorId: "vendor_123" },
        workspace: { organizationId: null },
      })
      .mockResolvedValue(null);
    const { publishDueSocialPosts } = await loadService();

    const result = await publishDueSocialPosts(syncContext);

    expect(result).toMatchObject({ claimed: 1, failed: 1, published: 0 });
    expect(publishingAccessMock).not.toHaveBeenCalled();
    expect(publishXPostMock).not.toHaveBeenCalled();
    expect(attemptCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          outcome: "authorization_revoked",
          toolSlug: null,
        }),
      }),
    );
    expect(settleCall().data).toMatchObject({
      status: "FAILED",
      nextAttemptAt: null,
    });
  });
});
