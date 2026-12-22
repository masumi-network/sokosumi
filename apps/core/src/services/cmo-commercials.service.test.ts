import { Prisma } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as cusoEmail from "@/lib/cuso-email/config";

const {
  projectImageJobFindMany,
  projectImageJobFindFirst,
  projectImageJobUpdate,
  reviewRenderedShortVideo,
  readStoredAssetBytes,
  socialPostFindMany,
  txSocialPostFindMany,
  projectSocialConnectionFindMany,
  activeConnectionsFindMany,
  createCommercialVideoJob,
  approvedMarketingStrategy,
  findCusoOverviewForMember,
  ensureStudioAssetDriveFile,
  isInDataRoom,
  publicDriveUrl,
  createSocialPost,
  cmoLinkSite,
  recordSocialStudioAdEvents,
  serializableTransaction,
  startCmoProduction,
  requireCuso,
  requireLockedOpenProject,
} = vi.hoisted(() => ({
  cmoLinkSite: vi.fn(),
  projectImageJobFindMany: vi.fn(),
  projectImageJobFindFirst: vi.fn(),
  projectImageJobUpdate: vi.fn(),
  reviewRenderedShortVideo: vi.fn(),
  readStoredAssetBytes: vi.fn(),
  socialPostFindMany: vi.fn(),
  txSocialPostFindMany: vi.fn(),
  projectSocialConnectionFindMany: vi.fn(),
  activeConnectionsFindMany: vi.fn(),
  createCommercialVideoJob: vi.fn(),
  approvedMarketingStrategy: vi.fn(),
  findCusoOverviewForMember: vi.fn(),
  ensureStudioAssetDriveFile: vi.fn(),
  isInDataRoom: vi.fn(),
  publicDriveUrl: vi.fn(),
  createSocialPost: vi.fn(),
  recordSocialStudioAdEvents: vi.fn(),
  serializableTransaction: vi.fn(),
  startCmoProduction: vi.fn(),
  requireCuso: vi.fn(),
  requireLockedOpenProject: vi.fn(),
}));

const mockTx = {
  socialPost: {
    findMany: txSocialPostFindMany,
    updateMany: vi.fn(),
  },
  projectSocialConnection: {
    findMany: projectSocialConnectionFindMany,
    findFirst: vi.fn(),
  },
  project: {
    findUniqueOrThrow: vi.fn(),
    update: vi.fn(),
  },
};

vi.mock("@/services/image-studio-jobs.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/image-studio-jobs.service")
  >()),
  createCommercialVideoJob,
}));
vi.mock("@/services/marketing-strategy.service", () => ({
  approvedMarketingStrategy,
  parseMarketingPlan: (plan: unknown) => plan ?? null,
  listMarketingStrategyPosts: async () => [],
  withSocialPostCalendar: (plan: unknown) => plan,
}));

vi.mock("@/services/project-social-connections.service", () => ({
  requireLockedOpenProject,
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    projectImageJob: {
      findMany: projectImageJobFindMany,
      findFirst: projectImageJobFindFirst,
      update: projectImageJobUpdate,
    },
    socialPost: {
      findMany: socialPostFindMany,
    },
    projectSocialConnection: { findMany: activeConnectionsFindMany },
    $transaction: serializableTransaction,
  },
}));
vi.mock("@/lib/image-studio/short-video-video-review", () => ({
  reviewRenderedShortVideo,
}));
vi.mock("@/services/image-studio-assets.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/image-studio-assets.service")
  >()),
  readStoredAssetBytes,
}));

vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction,
}));

vi.mock("@/services/cmo-cuso.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-cuso.service")>();
  return {
    ...actual,
    startCmoProduction,
    requireCuso,
    findCusoOverviewForMember,
  };
});

vi.mock("@/services/image-studio-drive.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/image-studio-drive.service")
    >();
  return {
    ...actual,
    ensureStudioAssetDriveFile,
  };
});

vi.mock("@/lib/drive-blob", () => ({
  isInDataRoom,
  publicDriveUrl,
}));

vi.mock("@/services/social-posts.service", () => ({
  createSocialPost,
}));

vi.mock("@/services/cmo-link-site", () => ({ cmoLinkSite }));

vi.mock("@/services/social-studio-events.service", () => ({
  recordSocialStudioAdEvents,
}));

import { CmoNotFoundError } from "@/services/cmo-cuso.service";
import {
  generateCmoCalendarEntry,
  setCmoChannelProductionMode,
} from "@/services/cmo-strategy.service";
import { expectCoreLog } from "@/test/core-log";
import {
  autoScheduleCmoCommercial,
  commercialAutoScheduledAt,
  listCmoCommercials,
  reviewAndScheduleCmoCommercial,
  scheduleCmoCommercial,
  settleCmoCommercialReview,
} from "./cmo-commercials.service";

const JOB_ID_1 = "019b1c2d-3e4f-7a8b-9c0d-111122223333";
const JOB_ID_2 = "019b1c2d-3e4f-7a8b-9c0d-444455556666";
const JOB_ID_3 = "019b1c2d-3e4f-7a8b-9c0d-777788889999";

const DRIVE_PATH_1 =
  "orgs/org-1/Content Studio/make-a-commercial-for-acme-22223333.mp4";

const FOUND_CUSO = {
  cuso: {
    projectId: "proj-1",
    workspaceId: "ws-1",
    sokoBotId: "bot-1",
    businessName: "Acme",
    websiteUrl: "https://acme.io",
  },
  project: {
    id: "proj-1",
    workspace: { organizationId: "org-1" },
  },
  bot: {
    ingestTimezone: "Europe/Berlin",
  },
  memberRole: "owner",
};

function connectAutoChannels(channels: Record<string, string>) {
  mockTx.projectSocialConnection.findFirst.mockImplementation(
    async ({ where: { provider } }: { where: { provider: string } }) => {
      const id = channels[provider];
      return id
        ? {
            id,
            project: {
              workspace: {
                id: "ws-1",
                organization: { slug: "sokosumi-evals-1" },
              },
            },
          }
        : null;
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  cmoLinkSite.mockReset();
  cmoLinkSite.mockResolvedValue({ siteUrl: null, offers: [] });
  connectAutoChannels({});
  requireCuso.mockResolvedValue(FOUND_CUSO.cuso);
  findCusoOverviewForMember.mockResolvedValue(FOUND_CUSO);
  approvedMarketingStrategy.mockResolvedValue({
    plan: {
      channels: ["instagram", "tiktok", "linkedin", "twitter"].map(
        (channel) => ({ channel }),
      ),
    },
  });
  isInDataRoom.mockResolvedValue(false);
  publicDriveUrl.mockResolvedValue("https://blob.example/commercial.mp4");
  ensureStudioAssetDriveFile.mockResolvedValue({
    id: "file-1",
    name: "make-a-commercial-for-acme-22223333.mp4",
    pathname: DRIVE_PATH_1,
    mimeType: "video/mp4",
    size: 4_200_000,
  });
  socialPostFindMany.mockResolvedValue([]);
  activeConnectionsFindMany.mockResolvedValue([]);
  txSocialPostFindMany.mockResolvedValue([]);
  mockTx.project.findUniqueOrThrow.mockResolvedValue({
    cmoChannelReviews: null,
  });
  serializableTransaction.mockImplementation(
    async (run: (tx: typeof mockTx) => Promise<unknown>) => run(mockTx),
  );
  recordSocialStudioAdEvents.mockResolvedValue(undefined);
  createSocialPost.mockImplementation(
    async (args: {
      socialConnectionId?: string;
      agent?: boolean;
      scheduledAt?: Date;
      media?: unknown[];
    }) => ({
      id: `post-${args.socialConnectionId ?? "new"}`,
      status: args.agent
        ? "NEEDS_APPROVAL"
        : args.scheduledAt
          ? "SCHEDULED"
          : "DRAFT",
      media: args.media ?? [],
      threadParts: [],
    }),
  );
});

it("holds commercial and strategy posts together when the owner switches X to review", async () => {
  await setCmoChannelProductionMode({
    projectId: "proj-1",
    userId: "user-1",
    channel: "x",
    mode: "review",
  });
  expect(requireLockedOpenProject).toHaveBeenCalledWith(mockTx, {
    projectId: "proj-1",
    workspaceId: "ws-1",
  });
  expect(mockTx.socialPost.updateMany).toHaveBeenCalledWith({
    where: {
      projectId: "proj-1",
      provider: { equals: "x", mode: "insensitive" },
      status: "SCHEDULED",
      OR: [
        { marketingStrategyId: { not: null } },
        { planning: { path: ["commercialJobId"], not: Prisma.AnyNull } },
      ],
    },
    data: { status: "NEEDS_APPROVAL", revision: { increment: 1 } },
  });
});

it("generates a newsletter named commercial:launch without authorizing a paid retry", async () => {
  const entryId = "commercial:launch";
  approvedMarketingStrategy.mockResolvedValueOnce({
    plan: {
      calendar: [{ id: entryId, channel: "newsletter", status: "idea" }],
    },
  });
  await expect(
    generateCmoCalendarEntry({
      projectId: "proj-1",
      userId: "user-1",
      entryId,
    }),
  ).resolves.toEqual({ queued: true, affectedEntryIds: [entryId] });
  expect(startCmoProduction).toHaveBeenCalledWith("bot-1", {
    onlyForEntryIds: [entryId],
  });
  expect(projectImageJobFindFirst).not.toHaveBeenCalled();
  expect(createCommercialVideoJob).not.toHaveBeenCalled();
});

describe("weekly commercial retry", () => {
  const input = {
    projectId: "proj-1",
    userId: "user-1",
    entryId: JOB_ID_1,
    action: "retryCommercial" as const,
  };
  const failed = {
    id: JOB_ID_1,
    idempotencyKey: "cmo-commercial:2026-12-07:2",
    status: "FAILED",
    settings: {
      commercialBrief: {
        prompt: "Show the new Acme checkout.",
        angle: "Launch faster.",
        durationSeconds: 30,
        aspectRatio: "9:16",
        maxCredits: 174,
      },
    },
  };

  it("uses the saved brief and weekly reserve, then schedules the replacement from the next day on connected strategy channels", async () => {
    projectImageJobFindFirst.mockResolvedValueOnce(failed);
    createCommercialVideoJob.mockResolvedValueOnce({
      id: JOB_ID_2,
      status: "PENDING",
    });
    await expect(generateCmoCalendarEntry(input)).resolves.toMatchObject({
      queued: true,
      affectedEntryIds: [`commercial:${JOB_ID_2}`],
    });
    expect(projectImageJobFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: "proj-1",
          id: JOB_ID_1,
          kind: "TALKING_VIDEO",
          status: { in: ["FAILED", "CANCELED"] },
        }),
      }),
    );
    expect(createCommercialVideoJob).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        ...failed.settings.commercialBrief,
        projectId: "proj-1",
        workspaceId: "ws-1",
        userId: "user-1",
        retryCommercialJobId: JOB_ID_1,
        idempotencyKey: failed.idempotencyKey,
        forCmoMonth: true,
        maxCredits: 234,
      }),
    );
    const retry = createCommercialVideoJob.mock.calls[0]![0];
    projectImageJobFindFirst.mockResolvedValueOnce({
      ...retry,
      id: JOB_ID_2,
      settings: failed.settings,
      requestedByUserId: retry.userId,
      project: {
        name: "Acme",
        workspace: { organizationId: "org-1" },
        sokoBots: [],
      },
      asset: { id: "asset-1", durationSeconds: 30 },
    });
    connectAutoChannels({ x: "conn-x", facebook: "conn-fb" });
    const result = await autoScheduleCmoCommercial({
      jobId: JOB_ID_2,
      projectId: "proj-1",
      now: new Date("2026-12-09T08:00:00Z"),
    });
    expect(result.channels).toEqual(["x"]);
    expect(createSocialPost).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        socialConnectionId: "conn-x",
        commercialJobId: JOB_ID_2,
        scheduledAt: new Date("2026-12-11T13:00:00Z"),
        media: [expect.objectContaining({ kind: "video" })],
      }),
      mockTx,
    );
  });

  it("does not let a regular member authorize a weekly retry", async () => {
    findCusoOverviewForMember.mockResolvedValueOnce({
      ...FOUND_CUSO,
      memberRole: "member",
    });
    await expect(generateCmoCalendarEntry(input)).rejects.toThrow(
      /owner or admin/,
    );
    expect(projectImageJobFindFirst).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { ...failed, idempotencyKey: "soko-bot:turn:call" },
    { ...failed, settings: {} },
  ])(
    "refuses missing, ad hoc or invalid jobs without spending",
    async (job) => {
      projectImageJobFindFirst.mockResolvedValueOnce(job);
      await expect(generateCmoCalendarEntry(input)).rejects.toThrow(
        /commercial/i,
      );
      expect(createCommercialVideoJob).not.toHaveBeenCalled();
    },
  );
});

describe("listCmoCommercials", () => {
  const viewer = {
    projectId: "proj-1",
    workspaceId: "ws-1",
    organizationId: "org-1",
    userId: "user-1",
    mayRetry: true,
  };
  const weekly = {
    id: JOB_ID_1,
    idempotencyKey: "cmo-commercial:2026-12-07:1",
    prompt: "Show the product.",
    settings: { commercialBrief: { prompt: "Show the product." } },
    status: "FAILED",
    error: null,
    createdAt: new Date("2026-12-07T08:00:00Z"),
    asset: null,
  };
  it("loads a focused job separately from the newest 24, keeping its links after media edits", async () => {
    projectImageJobFindMany.mockResolvedValueOnce(
      Array.from({ length: 24 }, (_, index) => ({
        ...weekly,
        id: `recent-${index}`,
        idempotencyKey: `commercial:extra-${index}`,
      })),
    );
    projectImageJobFindFirst.mockResolvedValueOnce(weekly);
    socialPostFindMany.mockResolvedValueOnce([
      {
        id: "edited",
        provider: "x",
        status: "NEEDS_APPROVAL",
        planning: { commercialJobId: JOB_ID_1 },
        media: [],
      },
    ]);
    const items = await listCmoCommercials({
      ...viewer,
      commercialId: JOB_ID_1,
    });
    expect(projectImageJobFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: "proj-1",
          id: JOB_ID_1,
          kind: "TALKING_VIDEO",
        }),
      }),
    );
    expect(items).toHaveLength(25);
    expect(items.find((item) => item.id === JOB_ID_1)).toMatchObject({
      canRetry: true,
      linkedPosts: [{ id: "edited" }],
    });
    expect(items.filter((item) => item.canRetry)).toHaveLength(1);
  });

  it.each([
    ["FAILED", "FAILED", true],
    ["CANCELED", "CANCELLED", true],
    ["SUBMISSION_UNCERTAIN", "CHECKING", false],
    ["ORPHANED", "UNAVAILABLE", false],
    ["SUCCEEDED", "UNAVAILABLE", false],
  ])(
    "computes retry availability for %s from persisted status and the saved brief",
    async (status, displayed, canRetry) => {
      projectImageJobFindMany.mockResolvedValueOnce([
        { ...weekly, status, asset: { id: "asset-1" } },
      ]);
      if (status === "SUCCEEDED")
        ensureStudioAssetDriveFile.mockResolvedValueOnce(null);
      const [item] = await listCmoCommercials(viewer);
      expect(item).toMatchObject({
        status: displayed,
        canRetry,
        videoUrl: null,
      });
    },
  );

  it.each([
    ["site_blocked", "turns away automatic visitors", "CMOxyzBot"],
    ["no_product_pictures", "could not take pictures of your website", "opens"],
  ])(
    "tells the owner what to do about %s, naming the inbox only while it is on",
    async (failureReason, happened, fix) => {
      const failed = {
        ...weekly,
        status: "FAILED",
        asset: null,
        error: "The studio's own words.",
        failureReason,
      };
      projectImageJobFindMany.mockResolvedValue([failed]);
      const config = vi.spyOn(cusoEmail, "cusoEmailConfig");
      config.mockReturnValueOnce({
        webhookSecret: "s",
        fromAddress: "cuso@cmo.example",
        inboxId: "inbox",
      });

      const [on] = await listCmoCommercials(viewer);
      expect(on?.error).toContain(happened);
      expect(on?.error).toContain(fix);
      expect(on?.error).toContain("cuso@cmo.example");
      expect(on?.error).toContain("Nothing was charged");

      config.mockReturnValueOnce(null);
      const [off] = await listCmoCommercials(viewer);
      expect(off?.error).toContain(happened);
      expect(off?.error).not.toContain("Email");
      config.mockRestore();
    },
  );

  it("excludes retired attempts and refuses a missing brief or insufficient role", async () => {
    projectImageJobFindMany.mockResolvedValue([
      { ...weekly, settings: { commercialBrief: {} } },
      { ...weekly, id: JOB_ID_2, idempotencyKey: "retired:cmo-commercial:old" },
    ]);
    expect(await listCmoCommercials(viewer)).toMatchObject([
      { id: JOB_ID_1, canRetry: false },
    ]);
    projectImageJobFindMany.mockResolvedValueOnce([weekly]);
    expect(
      await listCmoCommercials({ ...viewer, mayRetry: false }),
    ).toMatchObject([{ canRetry: false }]);
  });

  it("projects Mon/Wed/Fri weekly commercials with status, URLs, and linked social posts", async () => {
    projectImageJobFindMany.mockResolvedValue([
      {
        id: JOB_ID_1,
        idempotencyKey: "cmo-commercial:2026-12-07:1",
        status: "SUCCEEDED",
        prompt: "Make a commercial for Acme.\nFocus on Launch speed.",
        settings: {
          commercialBrief: {
            angle: "Open on the result.",
            durationSeconds: 30,
            aspectRatio: "9:16",
          },
        },
        error: null,
        createdAt: new Date("2026-12-07T08:00:00Z"),
        asset: { id: "asset-1", durationSeconds: 30 },
      },
      {
        id: JOB_ID_2,
        idempotencyKey: "cmo-commercial:2026-12-07:2",
        status: "RUNNING",
        prompt: "Make a commercial for Acme.\nFocus on Reliability.",
        settings: { aspectRatio: "9:16", durationSeconds: 30 },
        error: null,
        createdAt: new Date("2026-12-09T08:00:00Z"),
        asset: null,
      },
      {
        id: JOB_ID_3,
        idempotencyKey: "cmo-commercial:2026-12-07:3",
        status: "FAILED",
        prompt: "Make a commercial for Acme.",
        settings: { aspectRatio: "9:16" },
        error: "Render timed out.",
        createdAt: new Date("2026-12-11T08:00:00Z"),
        asset: null,
      },
    ]);
    socialPostFindMany.mockResolvedValue([
      {
        id: "post-ig",
        provider: "instagram",
        status: "SCHEDULED",
        scheduledAt: new Date("2026-12-08T15:00:00Z"),
        publishedUrl: null,
        media: [
          {
            pathname: DRIVE_PATH_1,
            fileUrl: "https://blob.example/commercial.mp4",
            name: "make-a-commercial-for-acme-22223333.mp4",
            size: 4_200_000,
            mimeType: "video/mp4",
            kind: "video",
          },
        ],
      },
      {
        id: "post-tt",
        provider: "tiktok",
        status: "NEEDS_APPROVAL",
        scheduledAt: null,
        publishedUrl: null,
        media: [
          {
            pathname: DRIVE_PATH_1,
            fileUrl: "https://blob.example/commercial.mp4",
            name: "make-a-commercial-for-acme-22223333.mp4",
            size: 4_200_000,
            mimeType: "video/mp4",
            kind: "video",
          },
        ],
      },
    ]);

    const items = await listCmoCommercials({
      projectId: "proj-1",
      workspaceId: "ws-1",
      organizationId: "org-1",
      userId: "user-1",
    });

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      id: JOB_ID_1,
      week: "2026-12-07",
      slotIndex: 0,
      scheduledDate: "2026-12-07",
      status: "COMPLETED",
      title: "Commercial: Launch speed",
      pillar: "Launch speed",
      angle: "Open on the result.",
      videoUrl: "https://blob.example/commercial.mp4",
      durationSeconds: 30,
      aspectRatio: "9:16",
      linkedPosts: [
        {
          id: "post-ig",
          provider: "instagram",
          status: "SCHEDULED",
          needsConfirmation: false,
        },
        {
          id: "post-tt",
          provider: "tiktok",
          status: "NEEDS_APPROVAL",
          scheduledAt: null,
          needsConfirmation: true,
        },
      ],
    });
    expect(items[1]).toMatchObject({
      id: JOB_ID_2,
      slotIndex: 1,
      scheduledDate: "2026-12-09",
      status: "RUNNING",
      videoUrl: null,
    });
    expect(items[2]).toMatchObject({
      id: JOB_ID_3,
      slotIndex: 2,
      scheduledDate: "2026-12-11",
      status: "FAILED",
      error: "Render timed out.",
      videoUrl: null,
    });
  });

  it("filters commercials by from and to scheduledDate bounds", async () => {
    projectImageJobFindMany.mockResolvedValue([
      {
        id: JOB_ID_1,
        idempotencyKey: "cmo-commercial:2026-12-07:1",
        status: "QUEUED",
        prompt: "Make a commercial for Acme.",
        settings: {},
        error: null,
        createdAt: new Date("2026-12-07T08:00:00Z"),
        asset: null,
      },
      {
        id: JOB_ID_2,
        idempotencyKey: "cmo-commercial:2026-12-07:3",
        status: "QUEUED",
        prompt: "Make a commercial for Acme.",
        settings: {},
        error: null,
        createdAt: new Date("2026-12-11T08:00:00Z"),
        asset: null,
      },
    ]);

    const items = await listCmoCommercials({
      projectId: "proj-1",
      workspaceId: "ws-1",
      organizationId: "org-1",
      userId: "user-1",
      from: "2026-12-10",
      to: "2026-12-12",
    });

    expect(items.map((item) => item.scheduledDate)).toEqual(["2026-12-11"]);
  });

  it("keeps a failed Monday slot when an unrelated Chat commercial is made on Thursday", async () => {
    projectImageJobFindMany.mockResolvedValue([
      {
        id: JOB_ID_1,
        idempotencyKey: "soko-bot:turn-2:call-1",
        status: "SUCCEEDED",
        prompt: "Make a fresh 30-second commercial for Acme Pay.",
        settings: {
          commercialBrief: {
            product: "Acme Pay",
            angle: "Branded checkout",
            durationSeconds: 30,
            aspectRatio: "9:16",
          },
        },
        error: null,
        createdAt: new Date("2026-12-10T10:00:00Z"),
        asset: { id: "asset-1", durationSeconds: 30 },
      },
      {
        id: JOB_ID_2,
        idempotencyKey: "soko-bot:turn-1:call-1",
        status: "FAILED",
        prompt: "Earlier failed chat retry",
        settings: {
          commercialBrief: {
            product: "Acme Pay",
            durationSeconds: 30,
            aspectRatio: "9:16",
          },
        },
        error: "Render failed.",
        createdAt: new Date("2026-12-10T09:00:00Z"),
        asset: null,
      },
      {
        id: JOB_ID_3,
        idempotencyKey: "cmo-commercial:2026-12-07:1",
        status: "FAILED",
        prompt: "Make a commercial for Acme.\nFocus on Checkout.",
        settings: { aspectRatio: "9:16" },
        error: "Render failed.",
        createdAt: new Date("2026-12-07T08:00:00Z"),
        asset: null,
      },
    ]);

    const items = await listCmoCommercials({
      projectId: "proj-1",
      workspaceId: "ws-1",
      organizationId: "org-1",
      userId: "user-1",
    });

    expect(items.map((item) => item.id)).toEqual([
      JOB_ID_3,
      JOB_ID_2,
      JOB_ID_1,
    ]);
    expect(items[0]).toMatchObject({
      status: "FAILED",
      scheduledDate: "2026-12-07",
    });
    expect(items[1]).toMatchObject({ status: "FAILED", canRetry: false });
    expect(items[2]).toMatchObject({
      id: JOB_ID_1,
      week: "2026-12-07",
      scheduledDate: "2026-12-10",
      status: "COMPLETED",
      title: "Commercial: Acme Pay",
      videoUrl: "https://blob.example/commercial.mp4",
    });
  });
});

describe("scheduleCmoCommercial", () => {
  const completedJob = {
    id: JOB_ID_1,
    idempotencyKey: "cmo-commercial:2026-12-07:1",
    status: "SUCCEEDED",
    prompt: "Make a commercial for Acme.\nFocus on Launch speed.",
    settings: { aspectRatio: "9:16", durationSeconds: 30 },
    asset: {
      id: "asset-1",
      contentType: "video/mp4",
      bytes: 4_200_000,
      durationSeconds: 30,
      aiGenerated: true,
    },
  };

  it("schedules auto-publishable channels with scheduledAt and keeps TikTok confirmation-required", async () => {
    projectImageJobFindFirst.mockResolvedValue(completedJob);
    projectSocialConnectionFindMany.mockResolvedValue([
      { id: "conn-ig", provider: "instagram" },
      { id: "conn-tt", provider: "tiktok" },
      { id: "conn-yt", provider: "youtube" },
    ]);
    const scheduledAt = new Date("2026-12-15T14:00:00Z");

    await scheduleCmoCommercial({
      userId: "user-1",
      projectId: "proj-1",
      jobId: JOB_ID_1,
      channels: ["instagram", "tiktok", "youtube"],
      scheduledAt,
      caption: "See Acme cut deploy time in half.",
    });

    expect(serializableTransaction).toHaveBeenCalledTimes(1);
    expect(txSocialPostFindMany).toHaveBeenCalledTimes(1);
    expect(socialPostFindMany).not.toHaveBeenCalled();

    expect(createSocialPost).toHaveBeenCalledTimes(3);
    expect(createSocialPost).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        socialConnectionId: "conn-ig",
        commercialJobId: JOB_ID_1,
        scheduledAt,
        timezone: "Europe/Berlin",
        text: "See Acme cut deploy time in half.",
      }),
      mockTx,
    );
    expect(createSocialPost.mock.calls[0]?.[0]).not.toHaveProperty("agent");

    // TikTok MUST NEVER be auto-scheduled: agent: true => NEEDS_APPROVAL, no scheduledAt.
    expect(createSocialPost).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        socialConnectionId: "conn-tt",
        agent: true,
        text: "See Acme cut deploy time in half.",
      }),
      mockTx,
    );
    expect(createSocialPost.mock.calls[1]?.[0].scheduledAt).toBeUndefined();

    expect(createSocialPost).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        socialConnectionId: "conn-yt",
        scheduledAt,
        timezone: "Europe/Berlin",
      }),
      mockTx,
    );

    // Post-commit studio ad events: attached_to_post for all 3, scheduled only for ig + yt.
    expect(recordSocialStudioAdEvents).toHaveBeenCalledTimes(5);
    expect(
      recordSocialStudioAdEvents.mock.calls.filter(
        ([args]) => args.type === "scheduled",
      ),
    ).toHaveLength(2);
  });

  it("allows TikTok-only without scheduledAt and creates a NEEDS_APPROVAL draft", async () => {
    projectImageJobFindFirst.mockResolvedValue(completedJob);
    projectSocialConnectionFindMany.mockResolvedValue([
      { id: "conn-tt", provider: "tiktok" },
    ]);

    await scheduleCmoCommercial({
      userId: "user-1",
      projectId: "proj-1",
      jobId: JOB_ID_1,
      channels: ["tiktok"],
    });

    expect(createSocialPost).toHaveBeenCalledTimes(1);
    expect(createSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({
        socialConnectionId: "conn-tt",
        agent: true,
        text: "Acme: Launch speed.",
      }),
      mockTx,
    );
    expect(createSocialPost.mock.calls[0]?.[0].scheduledAt).toBeUndefined();
    expect(recordSocialStudioAdEvents).toHaveBeenCalledTimes(1);
    expect(recordSocialStudioAdEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: "post-conn-tt",
        type: "attached_to_post",
      }),
    );
  });

  it("rejects a job whose idempotencyKey is not a valid weekly commercial key", async () => {
    projectImageJobFindFirst.mockResolvedValue({
      ...completedJob,
      idempotencyKey: "cmo-commercial:malformed-key",
    });

    await expect(
      scheduleCmoCommercial({
        userId: "user-1",
        projectId: "proj-1",
        jobId: JOB_ID_1,
        channels: ["instagram"],
        scheduledAt: new Date("2026-12-15T14:00:00Z"),
      }),
    ).rejects.toThrow(CmoNotFoundError);
    expect(serializableTransaction).not.toHaveBeenCalled();
  });

  it("rolls back all channels atomically and skips studio ad events when a later channel fails", async () => {
    projectImageJobFindFirst.mockResolvedValue(completedJob);
    projectSocialConnectionFindMany.mockResolvedValue([
      { id: "conn-ig", provider: "instagram" },
      { id: "conn-x", provider: "x" },
    ]);

    const committedPosts: string[] = [];
    const rolledBackPosts: string[] = [];
    let activeStaged: string[] | null = null;

    serializableTransaction.mockImplementation(
      async (run: (tx: typeof mockTx) => Promise<unknown>) => {
        const staged: string[] = [];
        activeStaged = staged;
        try {
          const result = await run(mockTx);
          committedPosts.push(...staged);
          return result;
        } catch (err) {
          rolledBackPosts.push(...staged);
          throw err;
        } finally {
          activeStaged = null;
        }
      },
    );

    createSocialPost.mockImplementation(
      async (
        args: { socialConnectionId?: string; media?: unknown[] },
        tx?: unknown,
      ) => {
        expect(tx).toBe(mockTx);
        if (args.socialConnectionId === "conn-x") {
          throw new Error("X posts must be 280 characters or fewer");
        }
        const id = `post-${args.socialConnectionId}`;
        activeStaged?.push(id);
        return {
          id,
          status: "SCHEDULED",
          media: args.media ?? [],
          threadParts: [],
        };
      },
    );

    await expect(
      scheduleCmoCommercial({
        userId: "user-1",
        projectId: "proj-1",
        jobId: JOB_ID_1,
        channels: ["instagram", "x"],
        scheduledAt: new Date("2026-12-15T14:00:00Z"),
        caption: "a".repeat(320),
      }),
    ).rejects.toThrow(/280 characters/);

    expect(serializableTransaction).toHaveBeenCalledTimes(1);
    expect(committedPosts).toEqual([]);
    expect(rolledBackPosts).toEqual(["post-conn-ig"]);
    expect(recordSocialStudioAdEvents).not.toHaveBeenCalled();
  });

  it("refuses scheduling non-TikTok channels without a scheduledAt timestamp", async () => {
    projectImageJobFindFirst.mockResolvedValue(completedJob);

    await expect(
      scheduleCmoCommercial({
        userId: "user-1",
        projectId: "proj-1",
        jobId: JOB_ID_1,
        channels: ["instagram"],
      }),
    ).rejects.toThrow(/Choose a date and time/);
  });

  it("refuses scheduling a commercial that has not finished rendering", async () => {
    projectImageJobFindFirst.mockResolvedValue({
      ...completedJob,
      status: "RUNNING",
      asset: null,
    });

    await expect(
      scheduleCmoCommercial({
        userId: "user-1",
        projectId: "proj-1",
        jobId: JOB_ID_1,
        channels: ["instagram"],
        scheduledAt: new Date("2026-12-15T14:00:00Z"),
      }),
    ).rejects.toThrow(/Wait until this commercial finishes rendering/);
  });

  it("refuses scheduling to a channel that is not connected", async () => {
    projectImageJobFindFirst.mockResolvedValue(completedJob);
    projectSocialConnectionFindMany.mockResolvedValue([
      { id: "conn-ig", provider: "instagram" },
    ]);

    await expect(
      scheduleCmoCommercial({
        userId: "user-1",
        projectId: "proj-1",
        jobId: JOB_ID_1,
        channels: ["instagram", "x"],
        scheduledAt: new Date("2026-12-15T14:00:00Z"),
      }),
    ).rejects.toThrow(/Connect X in Channels/);
  });

  it("refuses duplicate scheduling on a channel that already has an active post for this commercial", async () => {
    projectImageJobFindFirst.mockResolvedValue(completedJob);
    projectSocialConnectionFindMany.mockResolvedValue([
      { id: "conn-ig", provider: "instagram" },
    ]);
    txSocialPostFindMany.mockResolvedValue([
      {
        id: "post-existing",
        provider: "instagram",
        status: "SCHEDULED",
        media: [
          {
            pathname: DRIVE_PATH_1,
            fileUrl: "https://blob.example/commercial.mp4",
            name: "make-a-commercial-for-acme-22223333.mp4",
            size: 4_200_000,
            mimeType: "video/mp4",
            kind: "video",
          },
        ],
      },
    ]);

    await expect(
      scheduleCmoCommercial({
        userId: "user-1",
        projectId: "proj-1",
        jobId: JOB_ID_1,
        channels: ["instagram"],
        scheduledAt: new Date("2026-12-15T14:00:00Z"),
      }),
    ).rejects.toThrow(/already scheduled or waiting confirmation on Instagram/);
    expect(serializableTransaction).toHaveBeenCalledTimes(1);
    expect(createSocialPost).not.toHaveBeenCalled();
    expect(recordSocialStudioAdEvents).not.toHaveBeenCalled();
  });
});

describe("commercialAutoScheduledAt", () => {
  const now = new Date("2026-12-20T06:15:00.000Z");
  const berlin = (local: string) =>
    new Date(new Date(`${local}:00.000Z`).getTime() - 3_600_000);

  it("waits two days, or for a later slot, and goes out mid-day", () => {
    const base = { now, timeZone: "Europe/Berlin", networks: ["x"], posts: [] };
    expect(
      commercialAutoScheduledAt({ ...base, scheduledDate: "2026-12-14" }),
    ).toEqual(berlin("2026-12-22T13:00"));
    expect(
      commercialAutoScheduledAt({ ...base, scheduledDate: "2026-12-24" }),
    ).toEqual(berlin("2026-12-24T13:00"));
  });

  it("mixes in among the brand's posts, 3 hours from its own network and an hour from the rest", () => {
    const at = commercialAutoScheduledAt({
      scheduledDate: "2026-12-20",
      now,
      timeZone: "Europe/Berlin",
      networks: ["x", "linkedin"],
      posts: [
        { provider: "x", scheduledAt: berlin("2026-12-22T08:40") },
        { provider: "x", scheduledAt: berlin("2026-12-22T12:40") },
        { provider: "instagram", scheduledAt: berlin("2026-12-22T14:30") },
        { provider: "x", scheduledAt: berlin("2026-12-22T19:40") },
      ],
    });
    expect(at).toEqual(berlin("2026-12-22T15:45"));
  });

  it("moves to the next day with room and never goes out before the brand's first post", () => {
    const full = Array.from({ length: 15 }, (_, hour) => ({
      provider: "x",
      scheduledAt: berlin(`2026-12-22T${String(7 + hour).padStart(2, "0")}:10`),
    }));
    expect(
      commercialAutoScheduledAt({
        scheduledDate: "2026-12-20",
        now,
        timeZone: "Europe/Berlin",
        networks: ["x"],
        posts: full,
      }),
    ).toEqual(berlin("2026-12-23T13:00"));
    expect(
      commercialAutoScheduledAt({
        scheduledDate: "2026-12-20",
        now,
        timeZone: "Europe/Berlin",
        networks: ["x"],
        posts: [
          { provider: "linkedin", scheduledAt: berlin("2026-12-25T14:00") },
        ],
      }),
    ).toEqual(berlin("2026-12-25T15:30"));
  });

  it("joins the time it already has on another network", () => {
    const crossPostAt = berlin("2026-12-23T15:30");
    expect(
      commercialAutoScheduledAt({
        scheduledDate: "2026-12-20",
        now,
        networks: ["linkedin"],
        posts: [],
        crossPostAt,
      }),
    ).toEqual(crossPostAt);
  });
});

describe("autoScheduleCmoCommercial", () => {
  const succeededJob = {
    id: JOB_ID_1,
    idempotencyKey: "cmo-commercial:2026-12-14:1",
    prompt: "Make a commercial for Acme.\nFocus on Launch speed.",
    settings: {
      commercialBrief: { cta: "Start free trial" },
      film: {
        story: {
          hook: "Ship faster — before Friday.",
          cta: "Start free trial",
        },
      },
      durationSeconds: 30,
      aspectRatio: "9:16",
    },
    workspaceId: "ws-1",
    requestedByUserId: "user-1",
    project: {
      name: "Acme",
      workspace: { organizationId: "org-1" },
      sokoBots: [{ ingestTimezone: "Europe/Berlin" }],
    },
    asset: {
      id: "asset-1",
      contentType: "video/mp4",
      bytes: 4_200_000,
      durationSeconds: 30,
      aiGenerated: true,
    },
  };

  it("auto-schedules the horizontal film on X and LinkedIn, leaves the vertical feeds alone, and stays idempotent", async () => {
    projectImageJobFindFirst.mockResolvedValue(succeededJob);
    connectAutoChannels({
      instagram: "conn-ig",
      tiktok: "conn-tt",
      linkedin: "conn-li",
      x: "conn-x",
    });
    // X already has an active post for this commercial -> must be skipped (idempotent).
    txSocialPostFindMany.mockResolvedValueOnce([
      {
        id: "post-x-existing",
        provider: "x",
        status: "SCHEDULED",
        media: [
          {
            pathname: DRIVE_PATH_1,
            fileUrl: "https://blob.example/commercial.mp4",
            name: "make-a-commercial-for-acme-22223333.mp4",
            size: 4_200_000,
            mimeType: "video/mp4",
            kind: "video",
          },
        ],
      },
    ]);

    // The slot day is today: the film waits two days, 13:00 in Berlin.
    const now = new Date("2026-12-14T11:00:00.000Z");
    const expectedAt = new Date("2026-12-16T12:00:00.000Z");
    const result = await autoScheduleCmoCommercial({
      jobId: JOB_ID_1,
      projectId: "proj-1",
      now,
    });

    expect(result.channels).toEqual(["linkedin"]);
    // Only upcoming posts bound the commercial: nothing published or past.
    expect(socialPostFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["DRAFT", "SCHEDULED", "NEEDS_APPROVAL"] },
          scheduledAt: expect.objectContaining({ gt: now }),
        }),
      }),
    );
    expect(createSocialPost).toHaveBeenCalledTimes(1);
    expect(createSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({
        socialConnectionId: "conn-li",
        commercialJobId: JOB_ID_1,
        scheduledAt: expectedAt,
        timezone: "Europe/Berlin",
      }),
      mockTx,
    );
  });

  it("rechecks a disconnected X account on retry and still schedules LinkedIn", async () => {
    projectImageJobFindFirst.mockResolvedValueOnce(succeededJob);
    const active = { x: "conn-x", linkedin: "conn-li" };
    connectAutoChannels(active);
    createSocialPost.mockImplementationOnce(async () => {
      active.x = "";
      throw new Error("Disconnected");
    });
    const result = await autoScheduleCmoCommercial({
      jobId: JOB_ID_1,
      projectId: "proj-1",
    });
    expect(result.channels).toEqual(["linkedin"]);
    expect(createSocialPost).toHaveBeenCalledTimes(2);
    expect(
      mockTx.projectSocialConnection.findFirst.mock.calls.filter(
        ([arg]) => arg.where.provider === "x",
      ),
    ).toHaveLength(2);
  });

  it("checks for an already committed post before retrying a transient failure", async () => {
    projectImageJobFindFirst.mockResolvedValueOnce(succeededJob);
    connectAutoChannels({ x: "conn-x" });
    createSocialPost.mockImplementationOnce(async () => {
      txSocialPostFindMany.mockResolvedValueOnce([
        {
          id: "existing",
          status: "SCHEDULED",
          planning: { commercialJobId: JOB_ID_1 },
          media: [],
        },
      ]);
      throw new Error("Lost confirmation");
    });
    await autoScheduleCmoCommercial({ jobId: JOB_ID_1, projectId: "proj-1" });
    expect(createSocialPost).toHaveBeenCalledOnce();
    expect(txSocialPostFindMany).toHaveBeenCalledTimes(2);
  });

  it("is a clean no-op when zero video channels are connected", async () => {
    projectImageJobFindFirst.mockResolvedValue(succeededJob);
    connectAutoChannels({});

    const result = await autoScheduleCmoCommercial({
      jobId: JOB_ID_1,
      projectId: "proj-1",
    });

    expect(result).toEqual({ postIds: [], channels: [] });
    expect(createSocialPost).not.toHaveBeenCalled();
  });

  describe("after the film review", () => {
    const film = {
      brief: {
        prompt: "Make a commercial for Acme.",
        durationSeconds: 30,
        aspectRatio: "16:9",
      },
      story: {
        person: "A founder at a desk",
        unfinishedJob: "Shipping a release",
        obstacle: "A failing build",
        result: "A green build",
        proof: "Ships in minutes",
        motif: "A red light",
        continuity: "Morning office",
        hook: "Still waiting?",
        narration: "Ship the release before lunch.",
        languageCode: "en",
        cta: "Start free trial",
        music: "Warm piano",
        actions: {
          hero: "Opens a laptop",
          obstacle: "A light turns red",
          detail: "A cursor blinks",
          payoff: "Closes the laptop",
        },
      },
      colors: [],
      preview: "preview.mp4",
      planningTokens: 1,
      processing: false,
      takes: [
        { name: "hero", model: "m", prompt: "p", credits: 1, seconds: 5 },
      ],
    };
    const delivered = {
      ...succeededJob,
      settings: { ...succeededJob.settings, film },
      asset: { ...succeededJob.asset, blobPathname: "studio/film.mp4" },
    };
    const finding = {
      severity: "p0",
      timestampSec: 8,
      category: "page_collision",
      detail: "Subtitles sit on the page headline",
      fix: "Move the subtitles",
    };
    const storedReview = () =>
      projectImageJobUpdate.mock.calls[0]?.[0].data.settings.film.review;

    beforeEach(() => {
      projectImageJobFindFirst.mockResolvedValue(delivered);
      connectAutoChannels({ linkedin: "conn-li" });
    });

    it("stores why a film was held back and schedules nothing", async () => {
      reviewRenderedShortVideo.mockResolvedValue({ findings: [finding] });
      const held = expectCoreLog(
        "warn",
        "A finished weekly commercial was not auto-scheduled",
      );
      const result = await reviewAndScheduleCmoCommercial({
        jobId: JOB_ID_1,
        projectId: "proj-1",
        bytes: Uint8Array.of(1),
      });
      const blocked = "8.0s page_collision: Subtitles sit on the page headline";
      expect(result).toEqual({ blocked, postIds: [], channels: [] });
      expect(storedReview()).toEqual({ blocked });
      expect(held[0]?.why).toContain(blocked);
      expect(createSocialPost).not.toHaveBeenCalled();
      expect(readStoredAssetBytes).not.toHaveBeenCalled();
    });

    describe("with a launch plan", () => {
      const launch = {
        script: {
          hook: "Art travels.",
          buildUp: "From hand to hand.",
          pivot: "Then a sale meant something new.",
          problem: "You are still at your desk.",
          convergence: "What if the mint ran itself?",
          reveal: "You make it. They choose.",
        },
        voice: "voice.mp3",
        words: [{ word: "Art", start: 0, end: 26 }],
        brief: "Film length: exactly 30 seconds.",
      };
      /** The job as settlement leaves it: the plan on the film, the outcome beside it. */
      const stored = (launchFilm?: Record<string, unknown>) =>
        projectImageJobFindFirst.mockResolvedValue({
          ...delivered,
          settings: {
            ...delivered.settings,
            film: { ...film, launch },
            ...(launchFilm ? { launchFilm } : {}),
          },
        });
      const reviewedAs = async () => {
        reviewRenderedShortVideo.mockResolvedValue({ findings: [] });
        await reviewAndScheduleCmoCommercial({
          jobId: JOB_ID_1,
          projectId: "proj-1",
          bytes: Uint8Array.of(1),
        });
        return reviewRenderedShortVideo.mock.calls[0]![0] as {
          voiceover: string;
          beatSummary: string;
        };
      };

      it("reviews the delivered launch film against its own script and rules", async () => {
        stored({ cutStartedAt: 1, delivered: true, scenes: 20 });
        const asked = await reviewedAs();
        expect(asked.voiceover).toContain("What if the mint ran itself?");
        expect(asked.beatSummary).toContain(
          "no subtitles or captions, by design",
        );
      });

      it.each([
        ["fell back to the ordinary edit", { delivered: false }],
        ["was cut but never recorded as delivered", { cutStartedAt: 1 }],
        ["has no recorded outcome", undefined],
      ])("reviews it as the ordinary edit when it %s", async (_, outcome) => {
        stored(outcome);
        const asked = await reviewedAs();
        expect(asked.voiceover).not.toContain("What if the mint ran itself?");
        expect(asked.beatSummary).not.toContain("by design");
      });
    });

    describe("the caption", () => {
      const posted = () =>
        Object.fromEntries(
          createSocialPost.mock.calls.map(([post]) => [
            post.socialConnectionId,
            { text: post.text, firstComment: post.firstComment },
          ]),
        );
      beforeEach(() => {
        connectAutoChannels({ x: "conn-x", youtube: "conn-yt" });
        approvedMarketingStrategy.mockResolvedValue({
          plan: {
            channels: ["twitter", "youtube"].map((channel) => ({ channel })),
          },
        });
      });

      it("is the script's opening sentence and call to action, with the main offer's link where each network takes it", async () => {
        cmoLinkSite.mockResolvedValue({
          siteUrl: "https://acme.example",
          offers: ["https://acme.example/trial", "https://acme.example/pro"],
        });

        await autoScheduleCmoCommercial({
          jobId: JOB_ID_1,
          projectId: "proj-1",
        });

        const caption = "Ship the release before lunch. Start free trial.";
        expect(posted()).toEqual({
          "conn-yt": {
            text: `${caption}\n\nhttps://acme.example/trial`,
            firstComment: undefined,
          },
          "conn-x": {
            text: caption,
            firstComment: "https://acme.example/trial",
          },
        });
      });

      it("links the site when the Brand Brain names no offer page, and nothing when there is no site", async () => {
        cmoLinkSite.mockResolvedValueOnce({
          siteUrl: "https://acme.example",
          offers: [],
        });
        cmoLinkSite.mockResolvedValue({ siteUrl: null, offers: undefined });

        await autoScheduleCmoCommercial({
          jobId: JOB_ID_1,
          projectId: "proj-1",
        });

        const caption = "Ship the release before lunch. Start free trial.";
        expect(posted()).toEqual({
          "conn-yt": {
            text: `${caption}\n\nhttps://acme.example/`,
            firstComment: undefined,
          },
          "conn-x": { text: caption, firstComment: undefined },
        });
      });

      it("is on the listing for the schedule form, and the manual default when the owner sends none", async () => {
        projectImageJobFindMany.mockResolvedValue([
          { ...delivered, status: "SUCCEEDED", createdAt: new Date() },
        ]);
        socialPostFindMany.mockResolvedValue([]);
        const [listed] = await listCmoCommercials({
          projectId: "proj-1",
          workspaceId: "ws-1",
          organizationId: "org-1",
          userId: "user-1",
        });
        expect(listed?.caption).toBe(
          "Ship the release before lunch. Start free trial.",
        );

        projectSocialConnectionFindMany.mockResolvedValue([
          { id: "conn-yt", provider: "youtube" },
        ]);
        projectImageJobFindFirst.mockResolvedValue({
          ...delivered,
          status: "SUCCEEDED",
        });

        await scheduleCmoCommercial({
          userId: "user-1",
          projectId: "proj-1",
          jobId: JOB_ID_1,
          channels: ["youtube"],
          scheduledAt: new Date("2026-12-15T14:00:00Z"),
        });

        expect(createSocialPost).toHaveBeenCalledWith(
          expect.objectContaining({
            text: "Ship the release before lunch. Start free trial.",
          }),
          mockTx,
        );
      });
    });

    it("schedules a film the review passed and one the reviewer could not watch", async () => {
      reviewRenderedShortVideo
        .mockResolvedValueOnce({ findings: [] })
        .mockRejectedValueOnce(new Error("503"));
      expectCoreLog(
        "warn",
        "The review of a finished commercial could not run",
      );
      for (const calls of [1, 2]) {
        const result = await reviewAndScheduleCmoCommercial({
          jobId: JOB_ID_1,
          projectId: "proj-1",
          bytes: Uint8Array.of(1),
        });
        expect(result.channels).toEqual(["linkedin"]);
        expect(createSocialPost).toHaveBeenCalledTimes(calls);
      }
      expect(storedReview()).toEqual({ blocked: null });
    });

    it("does not watch a reviewed film again", async () => {
      projectImageJobFindFirst.mockResolvedValue({
        ...delivered,
        settings: {
          ...delivered.settings,
          film: { ...film, review: { blocked: "8.0s empty_frame: blank" } },
        },
      });
      const result = await reviewAndScheduleCmoCommercial({
        jobId: JOB_ID_1,
        projectId: "proj-1",
      });
      expect(result.blocked).toBe("8.0s empty_frame: blank");
      expect(reviewRenderedShortVideo).not.toHaveBeenCalled();
      expect(projectImageJobUpdate).not.toHaveBeenCalled();
      expect(createSocialPost).not.toHaveBeenCalled();
    });

    it("lets the sync review a delivered film its worker never reviewed", async () => {
      const now = new Date("2026-12-14T11:00:00.000Z");
      projectImageJobFindMany.mockResolvedValue([
        {
          id: JOB_ID_2,
          settings: { film: { ...film, review: { blocked: null } } },
        },
        { id: JOB_ID_1, settings: delivered.settings },
      ]);
      readStoredAssetBytes.mockResolvedValue(Uint8Array.of(1));
      reviewRenderedShortVideo.mockResolvedValue({ findings: [] });
      await settleCmoCommercialReview("proj-1", now);
      expect(projectImageJobFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: "SUCCEEDED",
            updatedAt: {
              gte: new Date("2026-12-14T09:00:00.000Z"),
              lte: new Date("2026-12-14T10:50:00.000Z"),
            },
          }),
        }),
      );
      expect(readStoredAssetBytes).toHaveBeenCalledWith("studio/film.mp4");
      expect(projectImageJobUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: JOB_ID_1 } }),
      );
      expect(createSocialPost).toHaveBeenCalledOnce();
    });
  });
});
