import { Prisma } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-000000000099";
const WORKSPACE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-000000000099";
const BOT_ID = "cccccccc-cccc-4ccc-8ccc-000000000099";

const mocks = vi.hoisted(() => ({
  waitUntil: vi.fn((promise: Promise<unknown>) => {
    void promise.catch(() => undefined);
  }),
  findLiveCusoByProjectId: vi.fn(),
  cmoPayer: vi.fn(),
  cmoRunnerUserId: vi.fn(),
  startCmoTurn: vi.fn(),
  learnCmoBrandVisual: vi.fn(),
  captureCmoHomepage: vi.fn(),
  documentCmoSitePages: vi.fn(),
  resetForInPlaceRestart: vi.fn(),
  archive: vi.fn(),
  cancelUnpublishedSocialPosts: vi.fn(),
  memberFindFirst: vi.fn(),
  sokoBotFindUnique: vi.fn(),
  sokoBotMemoryRevisionFindFirst: vi.fn(),
  sokoBotTurnFindFirst: vi.fn(),
  sokoBotToolCallFindMany: vi.fn(),
  txExecuteRaw: vi.fn(),
  txBrandBrainDeleteMany: vi.fn(),
  txMarketingStrategyDeleteMany: vi.fn(),
  txProjectImageJobFindMany: vi.fn(),
  txProjectImageJobUpdate: vi.fn(),
  txProjectImageJobDeleteMany: vi.fn(),
  txCmoPicturePickDeleteMany: vi.fn(),
  txChatRoomMessageUpdateMany: vi.fn(),
  txChatRoomMentionUpdateMany: vi.fn(),
  txFileProjectLinkFindMany: vi.fn(),
  txFileProjectLinkDeleteMany: vi.fn(),
  txProjectUpdate: vi.fn(),
  audit: vi.fn(),
  loggerSet: vi.fn(),
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: mocks.waitUntil,
}));

vi.mock("@/lib/evlog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/evlog")>()),
  runAsBackgroundWork: (fn: () => Promise<unknown>) => fn(),
  tryUseLogger: () => ({ audit: mocks.audit, set: mocks.loggerSet }),
  recordCoreWarning: vi.fn(),
  emitCoreWarning: vi.fn(),
}));

vi.mock("@/helpers/social-post-quote", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/social-post-quote")>()),
  cancelUnpublishedSocialPosts: mocks.cancelUnpublishedSocialPosts,
}));

vi.mock("@/services/cmo-brand-visual.service", () => ({
  learnCmoBrandVisual: mocks.learnCmoBrandVisual,
}));

vi.mock("@/services/cmo-brand-media.service", () => ({
  CMO_BRAND_MEDIA_FOLDER: "Brand research",
  captureCmoHomepage: mocks.captureCmoHomepage,
  isCmoOwnerBrandFile: (path: string) => /\/owner-/.test(path),
}));

vi.mock("@/services/cmo-site-pages.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-site-pages.service")
  >()),
  documentCmoSitePages: mocks.documentCmoSitePages,
}));

vi.mock("@/services/soko-bot-control-plane.service", () => ({
  sokoBotControlPlane: {
    resetForInPlaceRestart: mocks.resetForInPlaceRestart,
    archive: mocks.archive,
  },
}));

vi.mock("@/services/cmo-cuso.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-cuso.service")>()),
  findLiveCusoByProjectId: mocks.findLiveCusoByProjectId,
  cmoPayer: mocks.cmoPayer,
  cmoRunnerUserId: mocks.cmoRunnerUserId,
  startCmoTurn: mocks.startCmoTurn,
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    member: { findFirst: mocks.memberFindFirst },
    sokoBot: { findUnique: mocks.sokoBotFindUnique },
    sokoBotMemoryRevision: { findFirst: mocks.sokoBotMemoryRevisionFindFirst },
    sokoBotTurn: { findFirst: mocks.sokoBotTurnFindFirst },
    sokoBotToolCall: { findMany: mocks.sokoBotToolCallFindMany },
  },
}));

import {
  CMO_ADMIN_RESTART_MEMORY_SOURCE,
  CmoConflictError,
  CmoNotFoundError,
} from "@/services/cmo-cuso.service";
import {
  cmoLearningState,
  cmoWork,
  restartCmoInPlace,
} from "@/services/cmo-hiring.service";

function liveCuso() {
  return {
    sokoBotId: BOT_ID,
    projectId: PROJECT_ID,
    createdAt: new Date("2026-10-01T09:00:00Z"),
    workspaceId: WORKSPACE_ID,
    websiteUrl: "https://acme.io",
    businessName: "acme.io",
    brandBrain: {
      summary: "Old Brand Brain",
      profile: {
        business: { headline: "Old", findings: [] },
      },
    },
    brandBrainUpdatedAt: new Date("2026-10-02T09:00:00Z"),
    brandBrainConfirmedAt: new Date("2026-10-02T10:00:00Z"),
    pendingAdBudget: { monthly: 500, currency: "USD", userId: "owner-1" },
  };
}

describe("restartCmoInPlace", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findLiveCusoByProjectId.mockResolvedValue(liveCuso());
    mocks.cmoPayer.mockResolvedValue({
      organizationId: "org-1",
      referenceId: "org-1",
    });
    mocks.memberFindFirst.mockResolvedValue({ userId: "admin-1" });
    mocks.cmoRunnerUserId.mockResolvedValue("owner-1");
    mocks.txProjectImageJobFindMany.mockResolvedValue([
      {
        id: "job-comm-1",
        idempotencyKey: "cmo-commercial:2026-W40:1",
      },
    ]);
    mocks.resetForInPlaceRestart.mockImplementation(
      async (
        _sokoBotId: string,
        _reason: string,
        options?: { onLockedReset?: (tx: unknown) => Promise<unknown> },
      ) => {
        const resetResult = await options?.onLockedReset?.({
          $executeRaw: mocks.txExecuteRaw,
          brandBrain: { deleteMany: mocks.txBrandBrainDeleteMany },
          marketingStrategy: {
            deleteMany: mocks.txMarketingStrategyDeleteMany,
          },
          projectImageJob: {
            findMany: mocks.txProjectImageJobFindMany,
            update: mocks.txProjectImageJobUpdate,
            deleteMany: mocks.txProjectImageJobDeleteMany,
          },
          cmoPicturePick: {
            deleteMany: mocks.txCmoPicturePickDeleteMany,
          },
          chatRoomMessage: { updateMany: mocks.txChatRoomMessageUpdateMany },
          chatRoomMention: { updateMany: mocks.txChatRoomMentionUpdateMany },
          fileProjectLink: {
            findMany: mocks.txFileProjectLinkFindMany,
            deleteMany: mocks.txFileProjectLinkDeleteMany,
          },
          project: { update: mocks.txProjectUpdate },
        });
        return { canceledTurns: 1, resetResult };
      },
    );
    mocks.txFileProjectLinkFindMany.mockResolvedValue([]);
    mocks.cancelUnpublishedSocialPosts.mockResolvedValue(4);
    mocks.sokoBotFindUnique.mockResolvedValue({ versionId: "cmo-v35" });
    mocks.sokoBotMemoryRevisionFindFirst.mockResolvedValue(null);
    mocks.sokoBotTurnFindFirst.mockResolvedValue(null);
    mocks.sokoBotToolCallFindMany.mockResolvedValue([]);
    mocks.learnCmoBrandVisual.mockResolvedValue(undefined);
    mocks.captureCmoHomepage.mockResolvedValue(undefined);
    mocks.documentCmoSitePages.mockResolvedValue(undefined);
    mocks.startCmoTurn.mockResolvedValue({ turnId: "turn-fresh-1" });
  });

  it("resets Brand Brain, strategies, unsent posts, and session in place while preserving bot, billing, connections, and published posts", async () => {
    const result = await restartCmoInPlace({
      adminUserId: "admin-1",
      projectId: PROJECT_ID,
    });

    expect(result).toEqual({ restarted: true, turnId: "turn-fresh-1" });

    // Never archives the bot (so billing, credits, version, room, and connections stay intact).
    expect(mocks.archive).not.toHaveBeenCalled();

    // Resets active turns, runtime session, and memory on the existing bot, running Project cleanup inside the lock.
    expect(mocks.resetForInPlaceRestart).toHaveBeenCalledExactlyOnceWith(
      BOT_ID,
      "CMO onboarding restarted in place by an administrator",
      expect.objectContaining({ onLockedReset: expect.any(Function) }),
    );

    // Cancels only unpublished social posts (never touches PUBLISHED or PUBLISHING).
    expect(mocks.cancelUnpublishedSocialPosts).toHaveBeenCalledWith(
      expect.anything(),
      { projectId: PROJECT_ID },
      ["DRAFT", "NEEDS_APPROVAL", "SCHEDULED", "FAILED", "MISSED"],
    );

    // Deletes Brand Brain and MarketingStrategy rows and resets visual/pending budget fields on Project.
    expect(mocks.txBrandBrainDeleteMany).toHaveBeenCalledExactlyOnceWith({
      where: { projectId: PROJECT_ID },
    });
    expect(mocks.txMarketingStrategyDeleteMany).toHaveBeenCalledExactlyOnceWith(
      { where: { projectId: PROJECT_ID } },
    );
    expect(mocks.txProjectImageJobDeleteMany).not.toHaveBeenCalled();
    expect(mocks.txProjectImageJobFindMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        projectId: PROJECT_ID,
        NOT: { idempotencyKey: { startsWith: "retired:" } },
        OR: [
          { idempotencyKey: { startsWith: "cmo-commercial:" } },
          {
            kind: "TALKING_VIDEO",
            settings: { path: ["commercialBrief"], not: Prisma.AnyNull },
          },
        ],
      },
      select: { id: true, idempotencyKey: true },
    });
    expect(mocks.txProjectImageJobUpdate).toHaveBeenCalledExactlyOnceWith({
      where: { id: "job-comm-1" },
      data: {
        idempotencyKey: "retired:job-comm-1:cmo-commercial:2026-W40:1",
      },
    });
    expect(mocks.txCmoPicturePickDeleteMany).toHaveBeenCalledExactlyOnceWith({
      where: { projectId: PROJECT_ID },
    });
    expect(mocks.txProjectUpdate).toHaveBeenCalledExactlyOnceWith({
      where: { id: PROJECT_ID },
      data: {
        cmoPendingAdBudget: Prisma.DbNull,
        designMdUrl: null,
        designMdExtractionId: null,
        cmoPictureStyle: null,
        cmoPictureStyleSource: null,
        logo: null,
      },
    });

    // Audits the admin restart.
    expect(mocks.loggerSet).toHaveBeenCalledWith({
      cmoAdminRestart: {
        sokoBotId: BOT_ID,
        canceledPosts: 4,
        canceledTurns: 1,
      },
    });
    expect(mocks.audit).toHaveBeenCalledWith({
      action: "cmo.admin_restart",
      actor: { type: "user", id: "admin-1" },
      target: { type: "project", id: PROJECT_ID },
      outcome: "success",
    });

    // Kicks off fresh visual learning, homepage capture, and Brand Brain research (NOT resuming).
    expect(mocks.waitUntil).toHaveBeenCalledTimes(2);
    await Promise.all(
      mocks.waitUntil.mock.calls.map(
        ([promise]) => promise as Promise<unknown>,
      ),
    );
    expect(mocks.learnCmoBrandVisual).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: PROJECT_ID,
        brandBrain: null,
        brandBrainConfirmedAt: null,
      }),
    );
    expect(mocks.captureCmoHomepage).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: PROJECT_ID,
        brandBrain: null,
        brandBrainConfirmedAt: null,
      }),
    );
    expect(mocks.documentCmoSitePages).toHaveBeenCalledWith(BOT_ID);
    expect(mocks.startCmoTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        sokoBotId: BOT_ID,
        brandBrain: null,
        brandBrainConfirmedAt: null,
      }),
      "admin-1",
      expect.objectContaining({
        message: expect.stringContaining("New CMO client: acme.io"),
      }),
    );
    expect(mocks.startCmoTurn.mock.calls[0]?.[2]?.message).not.toContain(
      "profile sections you saved are kept",
    );
  });

  it("empties Cuso's room without deleting it, so the chat opens blank and the next message still posts", async () => {
    await restartCmoInPlace({ adminUserId: "admin-1", projectId: PROJECT_ID });

    const inRoom = { room: { sharedSokoBot: { id: BOT_ID } } };
    expect(mocks.txChatRoomMentionUpdateMany).toHaveBeenCalledExactlyOnceWith({
      where: { message: inRoom, status: { in: ["pending", "sent"] } },
      data: { status: "failed", error: "Source message was deleted" },
    });
    expect(mocks.txChatRoomMessageUpdateMany).toHaveBeenCalledExactlyOnceWith({
      where: { ...inRoom, deletedAt: null },
      data: {
        deletedAt: expect.any(Date),
        content: "",
        metadata: Prisma.DbNull,
        clientMessageId: null,
        responsesApiResponseId: null,
      },
    });
  });

  it("unlinks the last site capture in Cuso's top-level folder only, so the next capture and site reading start over", async () => {
    const drive = "drive/organizations/org-1";
    mocks.txFileProjectLinkFindMany.mockResolvedValue([
      {
        id: "link-index",
        resource: { sourceId: `${drive}/Brand research/index.json` },
      },
      {
        id: "link-site-index",
        resource: { sourceId: `${drive}/Brand research/Site/pages.json` },
      },
      {
        id: "link-full-page",
        resource: { sourceId: `${drive}/Brand research/Full pages/home.jpg` },
      },
      {
        id: "link-owner-folder",
        resource: {
          sourceId: `${drive}/Investors/Brand research/deck.pdf`,
        },
      },
      {
        id: "link-owner-picture",
        resource: {
          sourceId: `${drive}/Brand research/Pictures/owner-workshop-1a2b3c4d.jpg`,
        },
      },
      {
        id: "link-owner-logo",
        resource: {
          sourceId: `${drive}/Brand research/owner-logo-main-1a2b3c4d.png`,
        },
      },
    ]);

    await restartCmoInPlace({ adminUserId: "admin-1", projectId: PROJECT_ID });

    expect(mocks.txFileProjectLinkFindMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        projectId: PROJECT_ID,
        resource: {
          sourceKind: "DRIVE_UPLOAD",
          sourceId: { contains: "/Brand research/" },
        },
      },
      select: { id: true, resource: { select: { sourceId: true } } },
    });
    expect(mocks.txFileProjectLinkDeleteMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: { in: ["link-index", "link-site-index", "link-full-page"] },
      },
    });
  });

  it("leaves file links alone when the Project has no site capture", async () => {
    await restartCmoInPlace({ adminUserId: "admin-1", projectId: PROJECT_ID });

    expect(mocks.txFileProjectLinkDeleteMany).not.toHaveBeenCalled();
  });

  it("falls back to cmoRunnerUserId when the platform admin is not an org member", async () => {
    mocks.memberFindFirst.mockResolvedValueOnce(null);

    const result = await restartCmoInPlace({
      adminUserId: "platform-admin-outside-org",
      projectId: PROJECT_ID,
    });

    expect(result).toEqual({ restarted: true, turnId: "turn-fresh-1" });
    expect(mocks.cmoRunnerUserId).toHaveBeenCalledOnce();
    expect(mocks.startCmoTurn).toHaveBeenCalledWith(
      expect.anything(),
      "owner-1",
      expect.anything(),
    );
  });

  it("throws CmoNotFoundError when no live Cuso exists on the project", async () => {
    mocks.findLiveCusoByProjectId.mockResolvedValueOnce(null);

    await expect(
      restartCmoInPlace({ adminUserId: "admin-1", projectId: PROJECT_ID }),
    ).rejects.toBeInstanceOf(CmoNotFoundError);
    expect(mocks.resetForInPlaceRestart).not.toHaveBeenCalled();
  });

  it("returns turnId: null without throwing if starting fresh research is blocked by funding", async () => {
    mocks.startCmoTurn.mockRejectedValueOnce(
      new CmoConflictError("You're out of credits"),
    );

    const result = await restartCmoInPlace({
      adminUserId: "admin-1",
      projectId: PROJECT_ID,
    });

    expect(result).toEqual({ restarted: true, turnId: null });
    expect(mocks.txBrandBrainDeleteMany).toHaveBeenCalledOnce();
  });

  it("ignores pre-restart COMPLETED turns in cmoLearningState and cmoWork when research failed to start after restart", async () => {
    const restartedAt = new Date("2026-10-05T12:00:00Z");
    const preRestartTurn = {
      id: "turn-pre-restart",
      status: "COMPLETED",
      clientTurnId: `cmo:onboarding:${BOT_ID}`,
      eveSessionId: "sess-old",
      createdAt: new Date("2026-10-01T10:00:00Z"),
    };
    mocks.sokoBotMemoryRevisionFindFirst.mockResolvedValue({
      createdAt: restartedAt,
    });
    mocks.sokoBotTurnFindFirst.mockImplementation(
      async (args?: { where?: { createdAt?: { gte?: Date } } }) => {
        if (
          args?.where?.createdAt?.gte &&
          preRestartTurn.createdAt < args.where.createdAt.gte
        ) {
          return null;
        }
        return preRestartTurn;
      },
    );

    const freshCuso = {
      sokoBotId: BOT_ID,
      websiteUrl: "https://acme.io",
      brandBrain: null,
    };

    expect(await cmoLearningState(freshCuso)).toBe("failed");
    expect(await cmoWork(freshCuso)).toBeNull();
    expect(mocks.sokoBotMemoryRevisionFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          sokoBotId: BOT_ID,
          source: CMO_ADMIN_RESTART_MEMORY_SOURCE,
        },
      }),
    );
  });
});
