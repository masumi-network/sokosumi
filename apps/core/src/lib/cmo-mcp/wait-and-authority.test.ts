import {
  cmoReportUpdateInputSchema,
  marketingStrategyPlanSchema,
} from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  requireCuso: vi.fn(),
  getCmoOverview: vi.fn(),
  cmoPaidFor: vi.fn(),
  readCmoBilling: vi.fn(),
  updateSocialPost: vi.fn(),
  cancelSocialPost: vi.fn(),
  sokoBotFindUnique: vi.fn(),
  brandBrainFindUnique: vi.fn(),
  sokoBotTurnFindFirst: vi.fn(),
  sokoBotTurnFindUnique: vi.fn(),
  chatRoomMentionFindFirst: vi.fn(),
  chatRoomMentionFindUnique: vi.fn(),
  socialPostFindFirst: vi.fn(),
  workspaceFindUniqueOrThrow: vi.fn(),
  apikeyFindMany: vi.fn(),
  apikeyUpdate: vi.fn(),
  userUpdateMany: vi.fn(),
  runSokoBotMentionDispatch: vi.fn(),
  resolveWorkspaceIdForChatRoom: vi.fn(),
  mentionTurnProvenance: vi.fn(),
  reconcileProjectJobs: vi.fn(),
  getJob: vi.fn(),
  ensureStudioAssetDriveFile: vi.fn(),
  publicDriveUrl: vi.fn(),
  workspaceFindUnique: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $queryRaw: async () => [{ now: new Date() }],
    sokoBot: { findUnique: h.sokoBotFindUnique },
    brandBrain: { findUnique: h.brandBrainFindUnique },
    sokoBotTurn: {
      findFirst: h.sokoBotTurnFindFirst,
      findUnique: h.sokoBotTurnFindUnique,
    },
    chatRoomMention: {
      findFirst: h.chatRoomMentionFindFirst,
      findUnique: h.chatRoomMentionFindUnique,
    },
    socialPost: { findFirst: h.socialPostFindFirst },
    workspace: {
      findUnique: h.workspaceFindUnique,
      findUniqueOrThrow: h.workspaceFindUniqueOrThrow,
    },
    apikey: {
      findMany: h.apikeyFindMany,
      update: h.apikeyUpdate,
    },
    user: { updateMany: h.userUpdateMany },
  },
}));
vi.mock("@/services/cmo-cuso.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-cuso.service")>();
  return {
    ...actual,
    requireCuso: h.requireCuso,
  };
});
vi.mock("@/services/cmo-overview.service", () => ({
  getCmoOverview: h.getCmoOverview,
}));
vi.mock("@/services/cmo-billing.service", () => ({
  cmoPaidFor: h.cmoPaidFor,
  readCmoBilling: h.readCmoBilling,
}));
vi.mock("@/services/social-posts.service", () => ({
  updateSocialPost: h.updateSocialPost,
  cancelSocialPost: h.cancelSocialPost,
}));
vi.mock("@/services/chat-room-soko-bot-dispatch.service", () => ({
  runSokoBotMentionDispatch: h.runSokoBotMentionDispatch,
  failUnclaimedSokoBotMention: vi.fn(),
}));
vi.mock("@/services/chat-room-mention-state", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/chat-room-mention-state")>();
  return {
    ...actual,
    mentionTurnProvenance: h.mentionTurnProvenance,
    markMentionFailed: vi.fn(),
  };
});
vi.mock("@/services/chat-room-mention-stream", () => ({
  failMentionWithCoworkerShell: vi.fn(),
  failMentionThoughtPlaceholder: vi.fn(),
  failStaleMention: vi.fn(),
}));
vi.mock("@/routes/v1/chats/rooms/helpers", () => ({
  resolveWorkspaceIdForChatRoom: h.resolveWorkspaceIdForChatRoom,
}));
vi.mock("@/services/image-studio-jobs.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/image-studio-jobs.service")
    >();
  return {
    ...actual,
    reconcileProjectJobs: h.reconcileProjectJobs,
  };
});
vi.mock("@/services/image-studio-assets.service", () => ({
  getJob: h.getJob,
}));
vi.mock("@/services/image-studio-drive.service", () => ({
  ensureStudioAssetDriveFile: h.ensureStudioAssetDriveFile,
}));
vi.mock("@/lib/drive-blob", () => ({
  publicDriveUrl: h.publicDriveUrl,
}));

import { dispatchChatRoomMention } from "@/services/chat-room-coworker-dispatch.service";
import { ownerChatApproves } from "@/services/cmo-apply-changes.service";
import { CmoConflictError } from "@/services/cmo-cuso.service";
import { editCmoDraft } from "@/services/cmo-drafts.service";
import type { CmoOverview } from "@/services/cmo-overview.service";
import { pauseCmoCalendarEntry } from "@/services/cmo-strategy.service";

import type { CmoMcpCaller } from "./auth";
import { formatCmoMcpStatus, waitForCmoMcpTarget } from "./status";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const BOT_ID = "33333333-3333-4333-8333-333333333333";
const POST_ID = "44444444-4444-4444-8444-444444444444";
const USER_ID = "user-owner-1";

function activeCaller(): CmoMcpCaller {
  return {
    userId: USER_ID,
    authKind: "agent_token",
    boundProjectId: PROJECT_ID,
    accessLevel: "active",
    agentKeyId: "key-1",
    authContext: {
      actor: "user",
      userId: USER_ID,
      organizationId: null,
      role: "user",
      authenticationMethod: "api_key",
    },
  };
}

describe("CMO MCP wait semantics, deadline enforcement, and ADR 0077 authority boundaries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.requireCuso.mockResolvedValue({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      sokoBotId: BOT_ID,
      businessName: "acme.io",
      websiteUrl: "https://acme.io/",
    });
    h.sokoBotFindUnique.mockResolvedValue({
      status: "IDLE",
      sharedRoomId: "room-1",
    });
    h.brandBrainFindUnique.mockResolvedValue(null);
    h.sokoBotTurnFindFirst.mockResolvedValue(null);
    h.apikeyFindMany.mockResolvedValue([]);
    h.apikeyUpdate.mockResolvedValue({ id: "key-1" });
    h.userUpdateMany.mockResolvedValue({ count: 1 });
    h.workspaceFindUniqueOrThrow.mockResolvedValue({ organizationId: "org-1" });
    h.updateSocialPost.mockResolvedValue(undefined);
    h.cancelSocialPost.mockResolvedValue(undefined);
    h.mentionTurnProvenance.mockResolvedValue({ network: "mainnet" });
    h.resolveWorkspaceIdForChatRoom.mockResolvedValue(WORKSPACE_ID);
    h.runSokoBotMentionDispatch.mockResolvedValue(undefined);
  });

  it("waits for subscription side-effect-free (never calls getCmoOverview) and returns false for lapsed Cusos with a Brand Brain", async () => {
    // Lapsed subscription WITH an existing Brand Brain must still report reached: false!
    h.brandBrainFindUnique.mockResolvedValue({ id: "bb-existing" });
    h.cmoPaidFor.mockResolvedValue({
      subscribed: false,
      tier: null,
      testerCreditsLeft: false,
    });
    h.readCmoBilling.mockResolvedValue({
      tier: "growth",
      interval: "month",
      status: "past_due",
      periodEnd: null,
      cancelAtPeriodEnd: false,
      pendingTier: null,
      hasTesterCredits: false,
    });

    const controller = new AbortController();
    const lapsed = await waitForCmoMcpTarget({
      caller: activeCaller(),
      projectId: PROJECT_ID,
      target: "subscription",
      timeoutSeconds: 1,
      pollIntervalMs: 50,
      signal: controller.signal,
      onProgress: () => controller.abort(),
    });

    expect(lapsed.reached).toBe(false);
    expect(lapsed.timedOut).toBe(true);
    expect(h.getCmoOverview).not.toHaveBeenCalled();

    // Confirmed funding returns reached: true and reports researchStarted separately
    h.brandBrainFindUnique.mockResolvedValue(null);
    h.sokoBotTurnFindFirst.mockResolvedValue(null);
    h.cmoPaidFor.mockResolvedValue({
      subscribed: true,
      tier: "growth",
      testerCreditsLeft: false,
    });
    h.readCmoBilling.mockResolvedValue({
      tier: "growth",
      interval: "month",
      status: "active",
      periodEnd: null,
      cancelAtPeriodEnd: false,
      pendingTier: null,
      hasTesterCredits: false,
    });

    const paid = await waitForCmoMcpTarget({
      caller: activeCaller(),
      projectId: PROJECT_ID,
      target: "subscription",
      timeoutSeconds: 2,
      pollIntervalMs: 10,
    });

    expect(paid.reached).toBe(true);
    expect(paid.detail).toMatchObject({
      paid: true,
      subscribed: true,
      researchStarted: false,
    });
    expect(h.getCmoOverview).not.toHaveBeenCalled();
  });

  it("tracks chat_reply by mentionId until status is responded (never completing while pending/sent)", async () => {
    h.chatRoomMentionFindFirst
      .mockResolvedValueOnce({
        id: "mention-1",
        messageId: "msg-1",
        status: "pending",
        error: null,
        responseMessageId: null,
        responseMessage: null,
      })
      .mockResolvedValueOnce({
        id: "mention-1",
        messageId: "msg-1",
        status: "sent",
        error: null,
        responseMessageId: null,
        responseMessage: null,
      })
      .mockResolvedValueOnce({
        id: "mention-1",
        messageId: "msg-1",
        status: "responded",
        error: null,
        responseMessageId: "reply-1",
        responseMessage: {
          id: "reply-1",
          content: "Here are 3 demo-focused campaign angles.",
          createdAt: new Date(),
        },
      });

    const progressMessages: string[] = [];
    const result = await waitForCmoMcpTarget({
      caller: activeCaller(),
      projectId: PROJECT_ID,
      target: "chat_reply",
      mentionId: "mention-1",
      timeoutSeconds: 3,
      pollIntervalMs: 10,
      onProgress: ({ message }) => {
        progressMessages.push(message);
      },
    });

    expect(result.reached).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(result.detail).toMatchObject({
      mentionId: "mention-1",
      mentionStatus: "responded",
      responseMessageId: "reply-1",
      replyPreview: "Here are 3 demo-focused campaign angles.",
    });
    expect(progressMessages).toHaveLength(3);
  });

  it("enforces the request-wide deadline even when an awaited DB query or onProgress call hangs", async () => {
    h.cmoPaidFor.mockImplementation(
      () => new Promise(() => undefined), // Never resolves
    );

    const start = Date.now();
    const timedOut = await waitForCmoMcpTarget({
      caller: activeCaller(),
      projectId: PROJECT_ID,
      target: "subscription",
      timeoutSeconds: 1,
      pollIntervalMs: 10,
    });
    const elapsedMs = Date.now() - start;

    expect(timedOut.reached).toBe(false);
    expect(timedOut.timedOut).toBe(true);
    expect(elapsedMs).toBeLessThan(1_800);
  });

  it("forwards agent: true in editCmoDraft and rejects stale expectedRevision in pauseCmoCalendarEntry", async () => {
    await editCmoDraft({
      userId: USER_ID,
      projectId: PROJECT_ID,
      postId: POST_ID,
      revision: 4,
      text: "Agent-edited copy",
      agent: true,
    });
    expect(h.updateSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: POST_ID,
        revision: 4,
        text: "Agent-edited copy",
        agent: true,
      }),
    );

    h.socialPostFindFirst.mockResolvedValueOnce({
      status: "SCHEDULED",
      revision: 7,
    });
    await expect(
      pauseCmoCalendarEntry({
        userId: USER_ID,
        projectId: PROJECT_ID,
        entryId: POST_ID,
        expectedRevision: 5,
      }),
    ).rejects.toBeInstanceOf(CmoConflictError);
    expect(h.cancelSocialPost).not.toHaveBeenCalled();

    h.socialPostFindFirst.mockResolvedValueOnce({
      status: "SCHEDULED",
      revision: 7,
    });
    await pauseCmoCalendarEntry({
      userId: USER_ID,
      projectId: PROJECT_ID,
      entryId: POST_ID,
      expectedRevision: 7,
    });
    expect(h.cancelSocialPost).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: POST_ID,
        revision: 7,
      }),
    );
  });

  it("preserves delegated assistant authority (askedByBot: true) at mention dispatch and denies ownerChatApproves for MCP chat messages", async () => {
    h.chatRoomMentionFindUnique.mockResolvedValueOnce({
      id: "mention-mcp-1",
      status: "pending",
      createdAt: new Date(),
      updatedAt: new Date(),
      chainDepth: 0,
      coworkerId: null,
      coworker: null,
      sokoBotId: BOT_ID,
      sokoBot: {
        id: BOT_ID,
        userId: null,
        workspaceId: WORKSPACE_ID,
        archivedAt: null,
      },
      responseMessageId: null,
      responseMessage: null,
      message: {
        id: "msg-mcp-1",
        roomId: "room-1",
        parentMessageId: null,
        deletedAt: null,
        senderUserId: USER_ID,
        senderSokoBot: null,
        senderCoworker: null,
        senderUser: { id: USER_ID, name: "Founder" },
        metadata: { source: "mcp" },
        room: {
          id: "room-1",
          kind: "channel",
          name: "Cuso",
          organizationId: "org-1",
        },
      },
    });

    await dispatchChatRoomMention("mention-mcp-1");

    expect(h.runSokoBotMentionDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        mentionId: "mention-mcp-1",
        userId: USER_ID,
        askedByBot: true,
      }),
    );

    // Defense in depth: ownerChatApproves ALSO rejects any turn triggered by an MCP message
    h.sokoBotTurnFindUnique.mockResolvedValueOnce({
      source: "CHAT",
      clientTurnId: "chat:mention-mcp-1",
      parentTurnId: null,
      chainDepth: 0,
      requestedByUserId: USER_ID,
      askedByUserId: USER_ID,
      chatMention: {
        message: {
          metadata: { source: "mcp" },
        },
      },
      sokoBot: {
        project: {
          workspace: {
            id: WORKSPACE_ID,
            userId: USER_ID,
            organizationId: null,
          },
        },
      },
    });

    const approves = await ownerChatApproves({
      id: "turn-mcp-1",
      actingUserId: USER_ID,
    });
    expect(approves).toBe(false);
  });

  it("grants direct owner authority (askedByBot: false) and allows ownerChatApproves for first-party CLI chat messages (source: cmo_cli)", async () => {
    h.chatRoomMentionFindUnique.mockResolvedValueOnce({
      id: "mention-cli-1",
      status: "pending",
      createdAt: new Date(),
      updatedAt: new Date(),
      chainDepth: 0,
      coworkerId: null,
      coworker: null,
      sokoBotId: BOT_ID,
      sokoBot: {
        id: BOT_ID,
        userId: null,
        workspaceId: WORKSPACE_ID,
        archivedAt: null,
      },
      responseMessageId: null,
      responseMessage: null,
      message: {
        id: "msg-cli-1",
        roomId: "room-1",
        parentMessageId: null,
        deletedAt: null,
        senderUserId: USER_ID,
        senderSokoBot: null,
        senderCoworker: null,
        senderUser: { id: USER_ID, name: "Founder" },
        metadata: { source: "cmo_cli" },
        room: {
          id: "room-1",
          kind: "channel",
          name: "Cuso",
          organizationId: "org-1",
        },
      },
    });

    await dispatchChatRoomMention("mention-cli-1");

    expect(h.runSokoBotMentionDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        mentionId: "mention-cli-1",
        userId: USER_ID,
        askedByBot: false,
      }),
    );

    h.sokoBotTurnFindUnique.mockResolvedValueOnce({
      source: "CHAT",
      clientTurnId: "chat:mention-cli-1",
      parentTurnId: null,
      chainDepth: 0,
      requestedByUserId: USER_ID,
      askedByUserId: USER_ID,
      chatMention: {
        message: {
          metadata: { source: "cmo_cli" },
        },
      },
      sokoBot: {
        project: {
          workspace: {
            id: WORKSPACE_ID,
            userId: USER_ID,
            organizationId: null,
          },
        },
      },
    });

    const approves = await ownerChatApproves({
      id: "turn-cli-1",
      actingUserId: USER_ID,
    });
    expect(approves).toBe(true);
  });

  it("runs an emailed message with direct member authority (askedByBot: false) but never lets it approve (source: email)", async () => {
    h.chatRoomMentionFindUnique.mockResolvedValueOnce({
      id: "mention-email-1",
      status: "pending",
      createdAt: new Date(),
      updatedAt: new Date(),
      chainDepth: 0,
      coworkerId: null,
      coworker: null,
      sokoBotId: BOT_ID,
      sokoBot: {
        id: BOT_ID,
        userId: null,
        workspaceId: WORKSPACE_ID,
        archivedAt: null,
      },
      responseMessageId: null,
      responseMessage: null,
      message: {
        id: "msg-email-1",
        roomId: "room-1",
        parentMessageId: null,
        deletedAt: null,
        senderUserId: USER_ID,
        senderSokoBot: null,
        senderCoworker: null,
        senderUser: { id: USER_ID, name: "Founder" },
        metadata: { source: "email", email_thread_id: "thread-1" },
        room: {
          id: "room-1",
          kind: "channel",
          name: "Cuso",
          organizationId: "org-1",
        },
      },
    });

    await dispatchChatRoomMention("mention-email-1");

    expect(h.runSokoBotMentionDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        mentionId: "mention-email-1",
        userId: USER_ID,
        askedByBot: false,
      }),
    );

    h.sokoBotTurnFindUnique.mockResolvedValueOnce({
      source: "CHAT",
      clientTurnId: "chat:mention-email-1",
      parentTurnId: null,
      chainDepth: 0,
      requestedByUserId: USER_ID,
      askedByUserId: USER_ID,
      chatMention: {
        message: {
          metadata: { source: "email", email_thread_id: "thread-1" },
        },
      },
      sokoBot: {
        project: {
          workspace: {
            id: WORKSPACE_ID,
            userId: USER_ID,
            organizationId: null,
          },
        },
      },
    });

    const approves = await ownerChatApproves({
      id: "turn-email-1",
      actingUserId: USER_ID,
    });
    expect(approves).toBe(false);
  });

  it("honors turnId on cuso_wait(target='strategy') instead of returning an older strategy, and terminates cleanly when strategy work fails", async () => {
    const baseOverview = {
      cuso: {
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        sokoBotId: BOT_ID,
        businessName: "acme.io",
        websiteUrl: "https://acme.io/",
        brandBrainConfirmedAt: new Date("2026-11-29T08:00:00.000Z"),
        brandBrainUpdatedAt: new Date("2026-11-29T08:00:00.000Z"),
      },
      onboardingStep: "strategy" as const,
      botStatus: "IDLE",
      timeZone: "UTC",
      learning: "done" as const,
      activity: { step: "Drafting week 3 calendar", reasoning: null },
      work: null,
      brandBrain: { summary: "Acme" },
      strategy: { summary: "Old strategy v1", calendar: [] },
      approvedStrategy: null,
      strategyVersions: [
        {
          id: "strat-v1",
          createdAt: new Date("2026-11-28T08:00:00.000Z"),
          approvedAt: null,
        },
      ],
      viewerCanApprove: true,
      subscriptionActive: true,
      billing: {
        tier: "growth",
        interval: "month" as const,
        status: "active",
        availableCredits: 10_000,
        periodEnd: null,
        cancelAtPeriodEnd: false,
        pendingTier: null,
        hasTesterCredits: false,
        viewerCanManage: true,
        maySkipSubscription: false,
      },
      production: {
        state: "waiting" as const,
        ready: 0,
        total: 0,
        written: 0,
        pictured: 0,
        needPictures: 0,
        withoutPicture: [],
        unreadyFrom: null,
      },
      channels: [],
      drafts: [],
      upNext: [],
      posts: {},
      postRevisions: {},
      media: [],
      updates: [],
      comments: [],
      routines: [],
      mailingListSize: 0,
      adProviders: [],
      tiktokEnabled: false,
      postingMode: "cuso",
      postsByHandPaused: false,
      measurement: [],
      connectChannelUrl: "https://app.sokosumi.com/social",
      organizationSlug: null,
      projectName: "CMO",
      roomId: "room-1",
      brandVisual: null,
      brandMedia: null,
      projectLogo: null,
      presenterSet: false,
      chatPictures: false,
      upgrade: null,
      strategyShort: null,
      hiredAt: null,
    };

    // 1. Even though an older strategy exists, turnId keeps waiting until that turn finishes.
    h.getCmoOverview.mockResolvedValue(baseOverview);
    h.sokoBotTurnFindFirst
      .mockResolvedValueOnce({
        id: "turn-strat-2",
        status: "RUNNING",
        createdAt: new Date(),
        finishedAt: null,
        steps: [],
      })
      .mockResolvedValueOnce({
        id: "turn-strat-2",
        status: "COMPLETED",
        createdAt: new Date(),
        finishedAt: new Date(),
        steps: [],
      });

    const waitedTurn = await waitForCmoMcpTarget({
      caller: activeCaller(),
      projectId: PROJECT_ID,
      target: "strategy",
      turnId: "turn-strat-2",
      timeoutSeconds: 2,
      pollIntervalMs: 10,
    });
    expect(waitedTurn.reached).toBe(true);
    expect(waitedTurn.timedOut).toBe(false);
    expect(h.sokoBotTurnFindFirst).toHaveBeenCalledTimes(2);
    expect(waitedTurn.detail).toMatchObject({
      turnId: "turn-strat-2",
      turnStatus: "done",
      failed: false,
    });

    // 2. When strategy work fails (even without turnId and with no strategy), terminate immediately with recovery hint.
    h.getCmoOverview.mockResolvedValueOnce({
      ...baseOverview,
      strategy: null,
      work: {
        kind: "strategy" as const,
        change: false,
        status: "failed" as const,
        sectionsSaved: 0,
        sectionsTotal: 0,
        steps: [],
      },
    });
    const failedStrategy = await waitForCmoMcpTarget({
      caller: activeCaller(),
      projectId: PROJECT_ID,
      target: "strategy",
      timeoutSeconds: 2,
      pollIntervalMs: 10,
    });
    expect(failedStrategy.reached).toBe(true);
    expect(failedStrategy.timedOut).toBe(false);
    expect(failedStrategy.detail).toMatchObject({
      failed: true,
      workStatus: "failed",
    });
    expect(failedStrategy.nextAction).toContain("cuso_strategy_request");

    // 3. With explicit turnId, evaluate failed strictly from that turn's status
    // so an unrelated newer failed strategy turn in overview.work never poisons
    // an earlier completed turnId.
    h.getCmoOverview.mockResolvedValueOnce({
      ...baseOverview,
      work: {
        kind: "strategy" as const,
        change: false,
        status: "failed" as const,
        sectionsSaved: 0,
        sectionsTotal: 0,
        steps: [],
      },
    });
    h.sokoBotTurnFindFirst.mockResolvedValueOnce({
      id: "turn-strat-completed",
      status: "COMPLETED",
      createdAt: new Date(),
      finishedAt: new Date(),
      steps: [],
    });
    const completedDespiteNewerFailure = await waitForCmoMcpTarget({
      caller: activeCaller(),
      projectId: PROJECT_ID,
      target: "strategy",
      turnId: "turn-strat-completed",
      timeoutSeconds: 2,
      pollIntervalMs: 10,
    });
    expect(completedDespiteNewerFailure.reached).toBe(true);
    expect(completedDespiteNewerFailure.detail).toMatchObject({
      turnId: "turn-strat-completed",
      turnStatus: "done",
      failed: false,
    });
  });

  it("embeds socialPostId + revision in calendar/upNext, TikTok hint in drafts, and exposes reports section", () => {
    const plan = marketingStrategyPlanSchema.parse({
      month: "2026-12",
      summary: "Grow inbound demos for Acme across X and SEO.",
      goals: ["Ship weekly product demos"],
      pillars: [
        {
          name: "Product demos",
          share: 100,
          why: "Show real speed gains",
          channels: ["x", "seo"],
        },
      ],
      channels: [{ channel: "x", cadence: "3 posts/week" }],
      funnel: [
        {
          stage: "awareness",
          goal: "Founders discover Acme",
          cusoDoes: "Publishes product demo threads",
          owner: "cuso",
          metric: "100 visits",
          plays: [],
        },
      ],
      calendar: [
        {
          id: POST_ID,
          date: "2026-12-02",
          channel: "x",
          format: "thread",
          pillar: "Product demos",
          title: "Launch thread",
          brief: "Show 10-second onboarding",
          status: "scheduled",
        },
        {
          id: "blog-week-1",
          date: "2026-12-03",
          channel: "seo",
          format: "article",
          pillar: "Product demos",
          title: "Launch blog post",
          brief: "Deep dive on speed",
          status: "draft",
        },
      ],
    });
    const report = cmoReportUpdateInputSchema.parse({
      kind: "weekly",
      headline: "Shipped 6 posts",
      summary: "Six posts shipped cleanly across connected channels.",
    });

    const overview: CmoOverview = {
      cuso: {
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        sokoBotId: BOT_ID,
        businessName: "acme.io",
        websiteUrl: "https://acme.io/",
        createdAt: new Date("2026-11-28T08:00:00.000Z"),
        brandBrain: null,
        brandBrainConfirmedAt: new Date("2026-11-29T08:00:00.000Z"),
        brandBrainUpdatedAt: new Date("2026-11-29T08:00:00.000Z"),
      },
      onboardingStep: "done",
      botStatus: "IDLE",
      timeZone: "UTC",
      emailAsks: { available: false, enabled: false, recoveryEmails: true },
      videoSettings: {
        music: true,
        broll: true,
        defaultPresenter: null,
        defaultVoice: null,
      },
      learning: "done",
      activity: null,
      work: null,
      brandBrain: null,
      strategy: plan,
      approvedStrategy: plan,
      strategyVersions: [],
      commercials: [],
      postMetrics: {},
      viewerCanApprove: true,
      subscriptionActive: true,
      billing: {
        tier: "growth",
        interval: "month",
        status: "active",
        availableCredits: 10_000,
        periodEnd: null,
        cancelAtPeriodEnd: false,
        pendingTier: null,
        hasTesterCredits: false,
        viewerCanManage: true,
        maySkipSubscription: false,
      },
      production: {
        state: "ready",
        ready: 2,
        total: 2,
        written: 2,
        pictured: 1,
        needPictures: 1,
        finishedAt: "2026-12-01T08:00:00.000Z",
        pillars: null,
        level: "active",
        beyondPlan: [],
        parkedForChannel: [],
        upcomingForHorizon: [],
        horizonDays: 7,
        horizonUntil: "2026-12-08",
        withoutPicture: [],
        unreadyFrom: null,
        retryAt: null,
        writerFailed: false,
        floor: null,
      },
      channels: [],
      drafts: [
        {
          id: POST_ID,
          provider: "tiktok",
          text: "TikTok demo",
          status: "NEEDS_APPROVAL",
          revision: 3,
          scheduledAt: null,
          publishedUrl: null,
          media: [],
          heldForReview: false,
        },
      ],
      upNext: [
        {
          id: POST_ID,
          date: "2026-12-02",
          channel: "x",
          title: "Launch thread",
          status: "scheduled",
        },
      ],
      posts: { SCHEDULED: 1 },
      postRevisions: { [POST_ID]: 3 },
      media: [],
      updates: [
        {
          ...report,
          id: "upd-1",
          at: "2026-12-01T08:00:00.000Z",
          turnId: "turn-1",
          posts: [],
          media: [],
        },
      ],
      comments: [
        {
          id: "cmt-1",
          network: "x",
          status: "owner",
          author: `@lead\u0000\uD800 ${"A".repeat(150)}`,
          text: `Do you offer annual pricing?\u0000\uD800 ${"B".repeat(320)}`,
          reply: null,
          note: "Owner pricing question",
          handledAt: "2026-12-01T07:00:00.000Z",
          postUrl: "https://x.com/acme/status/1",
          commentUrl: null,
          replyUrl: null,
          postText: null,
        },
      ],
      routines: [
        {
          key: "daily",
          name: "Daily check",
          when: "09:00",
          description: "Checks posts and comments",
          nextRunAt: new Date("2026-12-02T09:00:00.000Z"),
          timezone: "UTC",
        },
      ],
      mailingListSize: 420,
      adProviders: [],
      tiktokEnabled: true,
      postingMode: "cuso",
      postsByHandPaused: false,
      measurement: [],
      connectChannelUrl: "https://app.sokosumi.com/social",
      organizationSlug: null,
      projectName: "CMO",
      roomId: "room-1",
      brandVisual: null,
      brandMedia: null,
      projectLogo: null,
      presenterSet: false,
      chatPictures: false,
      upgrade: null,
      strategyShort: null,
      hiredAt: null,
    };

    const calendar = formatCmoMcpStatus(overview, "calendar");
    expect(calendar.calendar).toEqual([
      expect.objectContaining({
        id: POST_ID,
        socialPostId: POST_ID,
        revision: 3,
      }),
      expect.objectContaining({
        id: "blog-week-1",
        socialPostId: null,
        revision: null,
      }),
    ]);
    expect(calendar.upNext).toEqual([
      expect.objectContaining({
        id: POST_ID,
        socialPostId: POST_ID,
        revision: 3,
      }),
    ]);

    const drafts = formatCmoMcpStatus(overview, "drafts");
    expect(drafts.drafts).toEqual([
      expect.objectContaining({
        id: POST_ID,
        requiresTikTokSettings: true,
        tikTokCreatorHint: expect.stringContaining("cuso_tiktok_creator_read"),
      }),
    ]);

    const reports = formatCmoMcpStatus(overview, "reports");
    expect(reports).toMatchObject({
      projectId: PROJECT_ID,
      mailingListSize: 420,
      untrustedExternalContent: true,
      safetyNotice: expect.stringContaining("untrusted"),
      updates: [
        expect.objectContaining({ id: "upd-1", headline: "Shipped 6 posts" }),
      ],
      routines: [
        expect.objectContaining({
          key: "daily",
          nextRunAt: "2026-12-02T09:00:00.000Z",
        }),
      ],
    });
    expect(Array.isArray(reports.comments)).toBe(true);
    const firstComment = Array.isArray(reports.comments)
      ? reports.comments[0]
      : undefined;
    expect(firstComment).toMatchObject({
      id: "cmt-1",
      status: "owner",
    });
    const author =
      typeof firstComment?.author === "string" ? firstComment.author : "";
    const text =
      typeof firstComment?.text === "string" ? firstComment.text : "";
    expect(author).toContain("@lead");
    expect(author).not.toContain("\u0000");
    expect(author.isWellFormed()).toBe(true);
    expect(author.length).toBeLessThanOrEqual(123);
    expect(text).toContain("Do you offer annual pricing?");
    expect(text).not.toContain("\u0000");
    expect(text.isWellFormed()).toBe(true);
    expect(text.length).toBeLessThanOrEqual(283);

    const emptyReports = formatCmoMcpStatus(
      { ...overview, comments: [] },
      "reports",
    );
    expect(emptyReports).not.toHaveProperty("untrustedExternalContent");
    expect(emptyReports).not.toHaveProperty("safetyNotice");
  });

  it("reconciles and resolves Studio Drive delivery when waiting for target='media_job'", async () => {
    const jobId = "55555555-5555-4555-8555-555555555555";
    const assetId = "44444444-4444-4444-8444-444444444444";
    h.requireCuso.mockResolvedValue({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      sokoBotId: BOT_ID,
      businessName: "Acme",
    });
    h.workspaceFindUnique.mockResolvedValue({ organizationId: null });
    h.reconcileProjectJobs.mockResolvedValue(undefined);
    h.getJob
      .mockResolvedValueOnce({
        id: jobId,
        status: "RUNNING",
        kind: "GENERATE",
        model: "fal-flux",
        assetId: null,
        credits: null,
        error: null,
        failureReason: null,
      })
      .mockResolvedValueOnce({
        id: jobId,
        status: "SUCCEEDED",
        kind: "GENERATE",
        model: "fal-flux",
        assetId,
        credits: 4,
        error: null,
        failureReason: null,
      });
    h.ensureStudioAssetDriveFile.mockResolvedValue({
      id: "drive-file-1",
      name: "hero.png",
      pathname: "drive/u/hero.png",
      mimeType: "image/png",
      size: 2048,
    });
    h.publicDriveUrl.mockResolvedValue("https://blob.example/drive/u/hero.png");

    const result = await waitForCmoMcpTarget({
      caller: activeCaller(),
      projectId: PROJECT_ID,
      target: "media_job",
      jobId,
      timeoutSeconds: 2,
      pollIntervalMs: 10,
    });

    expect(result.reached).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(result.target).toBe("media_job");
    expect(result.detail).toMatchObject({
      jobId,
      status: "SUCCEEDED",
      assetId,
      credits: 4,
      delivery: {
        driveFileId: "drive-file-1",
        fileUrl: "https://blob.example/drive/u/hero.png",
        kind: "image",
      },
    });
  });
});
