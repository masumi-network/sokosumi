import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  projectImageJobFindMany,
  projectImageJobFindFirst,
  socialPostFindMany,
  txSocialPostFindMany,
  projectSocialConnectionFindMany,
  findCusoOverviewForMember,
  ensureStudioAssetDriveFile,
  isInDataRoom,
  publicDriveUrl,
  createSocialPost,
  recordSocialStudioAdEvents,
  serializableTransaction,
} = vi.hoisted(() => ({
  projectImageJobFindMany: vi.fn(),
  projectImageJobFindFirst: vi.fn(),
  socialPostFindMany: vi.fn(),
  txSocialPostFindMany: vi.fn(),
  projectSocialConnectionFindMany: vi.fn(),
  findCusoOverviewForMember: vi.fn(),
  ensureStudioAssetDriveFile: vi.fn(),
  isInDataRoom: vi.fn(),
  publicDriveUrl: vi.fn(),
  createSocialPost: vi.fn(),
  recordSocialStudioAdEvents: vi.fn(),
  serializableTransaction: vi.fn(),
}));

const mockTx = {
  socialPost: {
    findMany: txSocialPostFindMany,
  },
  project: {
    findUniqueOrThrow: vi.fn(),
  },
};

vi.mock("@/lib/db/prisma", () => ({
  default: {
    projectImageJob: {
      findMany: projectImageJobFindMany,
      findFirst: projectImageJobFindFirst,
    },
    socialPost: {
      findMany: socialPostFindMany,
    },
    projectSocialConnection: {
      findMany: projectSocialConnectionFindMany,
    },
  },
}));

vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction,
}));

vi.mock("@/services/cmo-cuso.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-cuso.service")>();
  return {
    ...actual,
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

vi.mock("@/services/social-studio-events.service", () => ({
  recordSocialStudioAdEvents,
}));

import { CmoNotFoundError } from "@/services/cmo-cuso.service";
import {
  autoScheduleCmoCommercial,
  listCmoCommercials,
  scheduleCmoCommercial,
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

beforeEach(() => {
  vi.clearAllMocks();
  findCusoOverviewForMember.mockResolvedValue(FOUND_CUSO);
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

describe("listCmoCommercials", () => {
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

  it("surfaces active/completed Chat commercials on Calendar, hides failed Chat retries, and replaces stale failed weekly cards", async () => {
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
        idempotencyKey: "cmo-commercial:2026-12-07:2",
        status: "FAILED",
        prompt: "Make a commercial for Acme.\nFocus on Checkout.",
        settings: { aspectRatio: "9:16" },
        error: "Render failed.",
        createdAt: new Date("2026-12-09T08:00:00Z"),
        asset: null,
      },
    ]);

    const items = await listCmoCommercials({
      projectId: "proj-1",
      workspaceId: "ws-1",
      organizationId: "org-1",
      userId: "user-1",
    });

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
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

  it("auto-schedules across connected video channels, respects channel reviews, keeps TikTok NEEDS_APPROVAL, and stays idempotent", async () => {
    projectImageJobFindFirst.mockResolvedValue(succeededJob);
    projectSocialConnectionFindMany.mockResolvedValue([
      { id: "conn-ig", provider: "instagram" },
      { id: "conn-tt", provider: "tiktok" },
      { id: "conn-li", provider: "linkedin" },
      { id: "conn-x", provider: "x" },
    ]);
    mockTx.project.findUniqueOrThrow.mockResolvedValue({
      cmoChannelReviews: { linkedin: "always" },
    });
    // Instagram already has an active post for this commercial -> must be skipped (idempotent).
    txSocialPostFindMany.mockResolvedValue([
      {
        id: "post-ig-existing",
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

    const now = new Date("2026-12-14T11:00:00.000Z"); // past 09:00 UTC slot -> schedules at now + 30m
    const expectedAt = new Date("2026-12-14T11:30:00.000Z");
    const result = await autoScheduleCmoCommercial({
      jobId: JOB_ID_1,
      projectId: "proj-1",
      now,
    });

    expect(result.channels).toEqual(["tiktok", "linkedin", "x"]);
    expect(createSocialPost).toHaveBeenCalledTimes(3);

    // TikTok stays strictly NEEDS_APPROVAL with no scheduledAt.
    expect(createSocialPost).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        socialConnectionId: "conn-tt",
        agent: true,
        text: "Ship faster, before Friday. Start free trial",
      }),
      mockTx,
    );
    expect(createSocialPost.mock.calls[0]?.[0].scheduledAt).toBeUndefined();

    // LinkedIn has review="always" -> NEEDS_APPROVAL with scheduledAt.
    expect(createSocialPost).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        socialConnectionId: "conn-li",
        agent: true,
        scheduledAt: expectedAt,
        timezone: "Europe/Berlin",
      }),
      mockTx,
    );

    // X auto-schedules cleanly.
    expect(createSocialPost).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        socialConnectionId: "conn-x",
        scheduledAt: expectedAt,
        timezone: "Europe/Berlin",
      }),
      mockTx,
    );
    expect(createSocialPost.mock.calls[2]?.[0]).not.toHaveProperty("agent");
  });

  it("is a clean no-op when zero video channels are connected", async () => {
    projectImageJobFindFirst.mockResolvedValue(succeededJob);
    projectSocialConnectionFindMany.mockResolvedValue([]);

    const result = await autoScheduleCmoCommercial({
      jobId: JOB_ID_1,
      projectId: "proj-1",
    });

    expect(result).toEqual({ postIds: [], channels: [] });
    expect(createSocialPost).not.toHaveBeenCalled();
  });
});
