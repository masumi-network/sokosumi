import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toolCalls: vi.fn(),
  posts: vi.fn(),
  workspace: vi.fn(),
  requireCuso: vi.fn(),
  findCusoOverviewForMember: vi.fn(),
  files: vi.fn(),
  getSocialPost: vi.fn(),
  scheduleSocialPost: vi.fn(),
  approveSocialPost: vi.fn(),
  cancelSocialPost: vi.fn(),
  updateSocialPost: vi.fn(),
  postUpdateMany: vi.fn(),
  postFindFirst: vi.fn(),
  publishNow: vi.fn(),
  creatorInfo: vi.fn(),
}));
vi.mock("@/services/social-post-publisher.service", () => ({
  publishSocialPostNow: mocks.publishNow,
}));
vi.mock("@/clients/social-post-providers/zernio-tiktok", () => ({
  getZernioTikTokCreatorInfo: mocks.creatorInfo,
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotToolCall: { findMany: mocks.toolCalls },
    socialPost: {
      findMany: mocks.posts,
      updateMany: mocks.postUpdateMany,
      findFirst: mocks.postFindFirst,
    },
    workspace: { findUniqueOrThrow: mocks.workspace },
  },
}));
vi.mock("@/lib/drive-blob", () => ({
  isInDataRoom: async () => false,
  publicDriveUrl: async (sourceId: string) => `https://blob.test/${sourceId}`,
}));
vi.mock("@/services/file-search.service", () => ({
  loadLiveResources: mocks.files,
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  CmoConflictError: class CmoConflictError extends Error {},
  CmoForbiddenError: class CmoForbiddenError extends Error {},
  requireCuso: mocks.requireCuso,
  findCusoOverviewForMember: mocks.findCusoOverviewForMember,
}));
vi.mock("@/services/social-posts.service", () => ({
  getSocialPost: mocks.getSocialPost,
  scheduleSocialPost: mocks.scheduleSocialPost,
  approveSocialPost: mocks.approveSocialPost,
  cancelSocialPost: mocks.cancelSocialPost,
  updateSocialPost: mocks.updateSocialPost,
}));

import {
  approveCmoDraft,
  CMO_APPROVED_POST_DELAY_MS,
  cmoReportAttachments,
  declineCmoDraft,
  editCmoDraft,
  listCmoDrafts,
  readCmoTikTokCreator,
} from "./cmo-drafts.service";

const NOW = new Date("2026-11-18T18:00:00.000Z");
const VIDEO = {
  kind: "video",
  name: "studio-intro.mp4",
  size: 5_000_000,
  fileUrl: "https://blob.test/studio-intro.mp4",
  mimeType: "video/mp4",
  pathname: "drive/studio-intro.mp4",
};

function post(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    provider: "x",
    text: "Studio gives creators a no-code way to sell.",
    status: "NEEDS_APPROVAL",
    revision: 0,
    scheduledAt: null,
    publishedUrl: null,
    media: [VIDEO],
    ...overrides,
  };
}

const SCOPE = {
  reports: [
    { id: "report-new", turnId: "turn-1", kind: "request" },
    { id: "report-old", turnId: "turn-1", kind: "request" },
    { id: "report-other", turnId: null, kind: "daily" },
  ],
  projectId: "project-1",
  workspaceId: "ws-1",
  organizationId: "org-1",
  userId: "user-1",
};

function membership(testCopyOfProjectId: string | null = null) {
  return {
    cuso: { projectId: "project-1", workspaceId: "ws-1" },
    project: { testCopyOfProjectId },
    memberRole: "owner",
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.requireCuso.mockResolvedValue(membership().cuso);
  mocks.findCusoOverviewForMember.mockResolvedValue(membership());
  mocks.workspace.mockResolvedValue({ organizationId: "org-1" });
  mocks.files.mockResolvedValue([]);
});

/** Each read gets the calls of the capabilities it names. */
function toolCallsAre<T extends { capability: string }>(calls: T[]) {
  mocks.toolCalls.mockImplementation(
    async ({ where }: { where: { capability: { in: string[] } } }) =>
      calls
        // Listed in the order they were made.
        .map((call, index) => ({
          id: `call-${index}`,
          createdAt: new Date(index),
          ...call,
        }))
        .filter((call) => where.capability.in.includes(call.capability)),
  );
}

describe("cmoReportAttachments", () => {
  it("puts the draft a turn made, with its video, on that turn's newest report alone", async () => {
    toolCallsAre([
      {
        turnId: "turn-1",
        capability: "get_video",
        targetId: null,
        result: { status: "SUCCEEDED", file: { id: "file-1" } },
      },
      {
        turnId: "turn-1",
        capability: "create_social_post",
        targetId: "post-1",
        result: {},
      },
    ]);
    mocks.posts.mockResolvedValue([post()]);

    const attachments = await cmoReportAttachments(SCOPE);

    expect([...attachments.keys()]).toEqual(["report-new"]);
    expect(attachments.get("report-new")).toEqual({
      posts: [
        {
          id: "post-1",
          provider: "x",
          text: "Studio gives creators a no-code way to sell.",
          status: "NEEDS_APPROVAL",
          revision: 0,
          scheduledAt: null,
          publishedUrl: null,
          media: [
            {
              kind: "video",
              url: "https://blob.test/studio-intro.mp4",
              name: "studio-intro.mp4",
            },
          ],
          heldForReview: false,
          askedIfPosted: false,
        },
      ],
      // The video is on the draft, so it is not shown a second time.
      media: [],
    });
    // A post call's result is the whole post: only a file call's is read.
    const reads = mocks.toolCalls.mock.calls.map(([args]) => ({
      capabilities: args.where.capability.in,
      result: "result" in args.select,
    }));
    expect(reads).toEqual([
      {
        capabilities: ["create_social_post", "cancel_social_post"],
        result: false,
      },
      { capabilities: ["get_video", "get_image"], result: true },
    ]);
    expect(mocks.posts).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { in: ["post-1"] },
          projectId: "project-1",
          marketingStrategyId: null,
        },
      }),
    );
  });

  it("leaves out a duplicate draft Cuso dropped in the same turn", async () => {
    toolCallsAre([
      {
        turnId: "turn-1",
        capability: "create_social_post",
        targetId: "post-1",
        result: {},
      },
      {
        turnId: "turn-1",
        capability: "create_social_post",
        targetId: "post-2",
        result: {},
      },
      {
        turnId: "turn-1",
        capability: "cancel_social_post",
        targetId: "post-2",
        result: {},
      },
    ]);
    mocks.posts.mockResolvedValue([
      post(),
      post({ id: "post-2", status: "CANCELED" }),
    ]);

    const attachments = await cmoReportAttachments(SCOPE);

    expect(attachments.get("report-new")?.posts.map((p) => p.id)).toEqual([
      "post-1",
    ]);
  });

  it("shows a video the turn made without a post as the report's own media", async () => {
    toolCallsAre([
      {
        turnId: "turn-1",
        capability: "get_video",
        targetId: null,
        result: { status: "RUNNING" },
      },
      {
        turnId: "turn-1",
        capability: "get_video",
        targetId: null,
        result: { status: "SUCCEEDED", file: { id: "file-1" } },
      },
    ]);
    mocks.files.mockResolvedValue([
      {
        id: "file-1",
        displayName: "studio-intro.mp4",
        mimeType: "video/mp4",
        sourceId: "source-1",
      },
    ]);

    const attachments = await cmoReportAttachments(SCOPE);

    expect(attachments.get("report-new")).toEqual({
      posts: [],
      media: [
        {
          kind: "video",
          url: "https://blob.test/source-1",
          name: "studio-intro.mp4",
        },
      ],
    });
    expect(mocks.files).toHaveBeenCalledWith(
      expect.objectContaining({ resourceIds: ["file-1"] }),
    );
  });

  it("reads nothing for reports without a turn and for the month's production", async () => {
    const attachments = await cmoReportAttachments({
      ...SCOPE,
      reports: [
        { id: "report-other", turnId: null, kind: "daily" },
        { id: "report-month", turnId: "turn-9", kind: "production" },
      ],
    });
    expect(attachments.size).toBe(0);
    expect(mocks.toolCalls).not.toHaveBeenCalled();
  });
});

describe("a TikTok video", () => {
  const target = {
    userId: "user-1",
    projectId: "project-1",
    postId: "post-1",
    revision: 0,
  };
  const scope = {
    projectId: "project-1",
    workspaceId: "ws-1",
    userId: "user-1",
    postId: "post-1",
  };
  const consent = {
    privacyLevel: "PUBLIC_TO_EVERYONE" as const,
    allowComment: true,
    allowDuet: false,
    allowStitch: false,
    promotesOwnBrand: true,
    acceptedMusicUsage: true as const,
    previewConsent: true as const,
  };

  beforeEach(() => {
    mocks.getSocialPost.mockResolvedValue(post({ provider: "tiktok" }));
    mocks.approveSocialPost.mockResolvedValue(
      post({ provider: "tiktok", status: "DRAFT", revision: 1 }),
    );
    mocks.postUpdateMany.mockResolvedValue({ count: 1 });
  });

  it("is never posted without the owner's confirmation of that video", async () => {
    await expect(approveCmoDraft(target)).rejects.toThrow(
      "TikTok needs your confirmation for each video",
    );
    await expect(
      approveCmoDraft({
        ...target,
        tikTokSettings: { ...consent, previewConsent: undefined },
      }),
    ).rejects.toThrow("TikTok needs your confirmation for each video");
    expect(mocks.approveSocialPost).not.toHaveBeenCalled();
    expect(mocks.scheduleSocialPost).not.toHaveBeenCalled();
    expect(mocks.publishNow).not.toHaveBeenCalled();
  });

  it("goes out at once with the owner's choices, never on a schedule", async () => {
    mocks.publishNow.mockResolvedValue(post({ status: "PUBLISHED" }));

    await approveCmoDraft({ ...target, tikTokSettings: consent });

    expect(mocks.publishNow).toHaveBeenCalledWith({
      ...scope,
      revision: 1,
      tikTokSettings: consent,
    });
    expect(mocks.scheduleSocialPost).not.toHaveBeenCalled();
    expect(mocks.postUpdateMany).not.toHaveBeenCalled();
  });

  it("waits for the owner again when TikTok does not take it", async () => {
    mocks.publishNow.mockRejectedValue(new Error("Zernio refused"));
    await expect(
      approveCmoDraft({ ...target, tikTokSettings: consent }),
    ).rejects.toThrow("Zernio refused");
    mocks.publishNow.mockResolvedValue(
      post({ status: "FAILED", lastError: "Choose an available audience" }),
    );
    await expect(
      approveCmoDraft({ ...target, tikTokSettings: consent }),
    ).rejects.toThrow("Choose an available audience");

    expect(mocks.postUpdateMany).toHaveBeenCalledTimes(2);
    expect(mocks.postUpdateMany).toHaveBeenLastCalledWith({
      where: {
        id: "post-1",
        status: { in: ["DRAFT", "SCHEDULED", "FAILED"] },
      },
      data: { status: "NEEDS_APPROVAL", revision: { increment: 1 } },
    });
  });

  it("is never posted from a test copy", async () => {
    mocks.findCusoOverviewForMember.mockResolvedValueOnce(
      membership("original"),
    );
    await expect(
      approveCmoDraft({ ...target, tikTokSettings: consent }),
    ).rejects.toThrow("A test copy sends nothing at once");
    expect(mocks.approveSocialPost).not.toHaveBeenCalled();
    expect(mocks.publishNow).not.toHaveBeenCalled();
  });

  it("reads what TikTok allows from the account the video goes to", async () => {
    mocks.postFindFirst.mockResolvedValue({
      socialConnection: {
        status: "active",
        composioConnectedAccountId: "zernio:0123456789abcdef01234567",
      },
    });
    mocks.creatorInfo.mockResolvedValue({ creator_nickname: "acme" });
    await expect(
      readCmoTikTokCreator({
        userId: "user-1",
        projectId: "project-1",
        postId: "post-1",
      }),
    ).resolves.toEqual({ creator_nickname: "acme" });
    expect(mocks.creatorInfo).toHaveBeenCalledWith("0123456789abcdef01234567");

    // A connection of our own TikTok app, or none: connect again.
    mocks.postFindFirst.mockResolvedValue({
      socialConnection: {
        status: "active",
        composioConnectedAccountId: "ca_own_app",
      },
    });
    await expect(
      readCmoTikTokCreator({
        userId: "user-1",
        projectId: "project-1",
        postId: "post-1",
      }),
    ).rejects.toThrow("Connect TikTok again");
  });
});

describe("listCmoDrafts", () => {
  it("lists the Project's posts that wait for approval", async () => {
    mocks.posts.mockResolvedValue([post()]);
    const drafts = await listCmoDrafts("project-1");
    expect(drafts.map((draft) => draft.id)).toEqual(["post-1"]);
    expect(mocks.posts).toHaveBeenCalledWith(
      expect.objectContaining({
        // Outside the month, and the month's TikTok videos, which wait for the owner.
        where: {
          projectId: "project-1",
          status: "NEEDS_APPROVAL",
          OR: [
            { marketingStrategyId: null },
            { provider: { in: ["tiktok"] } },
            {
              marketingStrategy: { approvedAt: { not: null } },
              socialConnection: { status: "active" },
              scheduledAt: { not: null },
            },
          ],
        },
      }),
    );
  });
});

describe("approveCmoDraft", () => {
  const target = {
    userId: "user-1",
    projectId: "project-1",
    postId: "post-1",
    revision: 0,
  };
  const scope = {
    projectId: "project-1",
    workspaceId: "ws-1",
    userId: "user-1",
    postId: "post-1",
  };

  it.each(["member", "admin", "owner"])(
    "checks commercial approval for a %s before scheduling",
    async (memberRole) => {
      mocks.findCusoOverviewForMember.mockResolvedValue({
        ...membership(),
        memberRole,
      });
      mocks.getSocialPost.mockResolvedValue({
        ...post({ scheduledAt: new Date(NOW.getTime() + 86_400_000) }),
        marketingStrategyId: null,
        planning: { commercialJobId: "job" },
      });
      if (memberRole === "member") {
        await expect(approveCmoDraft(target)).rejects.toThrow(
          "Only an owner or admin",
        );
        expect(mocks.approveSocialPost).not.toHaveBeenCalled();
      } else {
        await approveCmoDraft(target);
        expect(mocks.approveSocialPost).toHaveBeenCalledOnce();
      }
      expect(mocks.scheduleSocialPost).not.toHaveBeenCalled();
    },
  );

  it("refuses a post whose video waits for Alexa, and changes nothing", async () => {
    const held = {
      ...post({ provider: "tiktok" }),
      planning: {
        humanReview: {
          status: "flagged",
          reviewerName: "Studio review",
          reviewedAt: NOW.toISOString(),
          findings: ["Frozen presenter"],
        },
      },
    };
    mocks.getSocialPost.mockResolvedValue(held);
    mocks.posts.mockResolvedValue([held]);

    await expect(approveCmoDraft(target)).rejects.toThrow(
      "Alexa is checking this post",
    );
    expect(mocks.publishNow).not.toHaveBeenCalled();
    expect(mocks.scheduleSocialPost).not.toHaveBeenCalled();
    expect(mocks.approveSocialPost).not.toHaveBeenCalled();
    const [draft] = await listCmoDrafts("project-1");
    expect(draft?.heldForReview).toBe(true);
  });

  it("asks whether the owner already posted one a connect handed back", async () => {
    mocks.posts.mockResolvedValue([
      post({ needsAttentionReason: "Did you already post this?" }),
      post({ id: "post-2", needsAttentionReason: null }),
    ]);
    const drafts = await listCmoDrafts("project-1");
    expect(drafts.map((draft) => draft.askedIfPosted)).toEqual([true, false]);
  });

  it("sends a draft without a time out in two minutes", async () => {
    mocks.getSocialPost.mockResolvedValue(post());
    mocks.scheduleSocialPost.mockResolvedValue(post({ revision: 1 }));

    await approveCmoDraft(target);

    expect(mocks.scheduleSocialPost).toHaveBeenCalledWith({
      ...scope,
      revision: 0,
      scheduledAt: new Date(NOW.getTime() + CMO_APPROVED_POST_DELAY_MS),
    });
    expect(mocks.approveSocialPost).toHaveBeenCalledWith({
      ...scope,
      revision: 1,
    });
  });

  it("refuses to send a test copy's draft two minutes later, and changes nothing", async () => {
    mocks.findCusoOverviewForMember.mockResolvedValueOnce(
      membership("original"),
    );
    mocks.getSocialPost.mockResolvedValue(post());

    await expect(approveCmoDraft(target)).rejects.toThrow(
      "A test copy sends nothing at once",
    );
    expect(mocks.scheduleSocialPost).not.toHaveBeenCalled();
    expect(mocks.approveSocialPost).not.toHaveBeenCalled();
  });

  it("refuses a test copy's draft planned sooner than 12 hours ahead, and approves one planned later", async () => {
    mocks.findCusoOverviewForMember.mockResolvedValue(membership("original"));
    mocks.getSocialPost.mockResolvedValue(
      post({ scheduledAt: new Date(NOW.getTime() + 11 * 60 * 60 * 1_000) }),
    );
    await expect(approveCmoDraft(target)).rejects.toThrow(
      "at least 12 hours ahead",
    );
    expect(mocks.approveSocialPost).not.toHaveBeenCalled();

    mocks.getSocialPost.mockResolvedValue(
      post({ scheduledAt: new Date(NOW.getTime() + 13 * 60 * 60 * 1_000) }),
    );
    await approveCmoDraft(target);
    expect(mocks.scheduleSocialPost).not.toHaveBeenCalled();
    expect(mocks.approveSocialPost).toHaveBeenCalledWith({
      ...scope,
      revision: 0,
    });
  });

  it("keeps a draft's own planned time", async () => {
    mocks.getSocialPost.mockResolvedValue(
      post({ scheduledAt: new Date("2026-11-20T09:00:00.000Z") }),
    );

    await approveCmoDraft(target);

    expect(mocks.scheduleSocialPost).not.toHaveBeenCalled();
    expect(mocks.approveSocialPost).toHaveBeenCalledWith({
      ...scope,
      revision: 0,
    });
  });

  it("leaves the draft waiting when its network refuses the time", async () => {
    mocks.getSocialPost.mockResolvedValue(post());
    mocks.scheduleSocialPost.mockRejectedValue(new Error("not connected"));

    await expect(approveCmoDraft(target)).rejects.toThrow("not connected");
    expect(mocks.approveSocialPost).not.toHaveBeenCalled();
  });

  it("refuses a draft that changed since it was shown", async () => {
    mocks.getSocialPost.mockResolvedValue(post({ revision: 3 }));

    await expect(approveCmoDraft(target)).rejects.toThrow(
      "This post changed. Look at it again.",
    );
    expect(mocks.scheduleSocialPost).not.toHaveBeenCalled();
  });
});

describe("declineCmoDraft and editCmoDraft", () => {
  const target = {
    userId: "user-1",
    projectId: "project-1",
    postId: "post-1",
    revision: 2,
  };

  it("cancels the post", async () => {
    await declineCmoDraft(target);
    expect(mocks.cancelSocialPost).toHaveBeenCalledWith({
      projectId: "project-1",
      workspaceId: "ws-1",
      userId: "user-1",
      postId: "post-1",
      revision: 2,
    });
  });

  it("changes the words alone", async () => {
    await editCmoDraft({ ...target, text: "New words" });
    expect(mocks.updateSocialPost).toHaveBeenCalledWith({
      cmo: true,
      projectId: "project-1",
      workspaceId: "ws-1",
      organizationId: "org-1",
      userId: "user-1",
      postId: "post-1",
      revision: 2,
      text: "New words",
    });
  });
});
