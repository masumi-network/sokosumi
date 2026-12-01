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
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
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
    workspace: { findUniqueOrThrow: h.workspaceFindUniqueOrThrow },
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

import { dispatchChatRoomMention } from "@/services/chat-room-coworker-dispatch.service";
import { ownerChatApproves } from "@/services/cmo-apply-changes.service";
import { CmoConflictError } from "@/services/cmo-cuso.service";
import { editCmoDraft } from "@/services/cmo-drafts.service";
import { pauseCmoCalendarEntry } from "@/services/cmo-strategy.service";

import type { CmoMcpCaller } from "./auth";
import { waitForCmoMcpTarget } from "./status";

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
        errorMessage: null,
        responseMessageId: null,
        responseMessage: null,
      })
      .mockResolvedValueOnce({
        id: "mention-1",
        messageId: "msg-1",
        status: "sent",
        errorMessage: null,
        responseMessageId: null,
        responseMessage: null,
      })
      .mockResolvedValueOnce({
        id: "mention-1",
        messageId: "msg-1",
        status: "responded",
        errorMessage: null,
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
});
