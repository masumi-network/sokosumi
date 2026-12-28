import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  persistHumanMentions: vi.fn(),
  emitMessageNotifications: vi.fn(),
  humanMentions: vi.fn(),
  claim: vi.fn(),
  find: vi.fn(),
  findOwned: vi.fn(),
  update: vi.fn(),
  upsertDelivery: vi.fn(),
  turn: vi.fn(),
  bot: vi.fn(),
  workspace: vi.fn(),
  room: vi.fn(),
  message: vi.fn(),
  roomUpdate: vi.fn(),
  publish: vi.fn(),
  invalidate: vi.fn(),
  persistChat: vi.fn(),
  failUndelivered: vi.fn(),
  storedContent: vi.fn(),
  nudge: vi.fn(),
  messageFind: vi.fn(),
  taskEvent: vi.fn(),
  seoAnalysis: vi.fn(),
  seoObservation: vi.fn(),
  transaction: vi.fn(),
  findMany: vi.fn(),
  findUnique: vi.fn(),
  effects: vi.fn(),
  deliverEffect: vi.fn(),
  mentionUpdate: vi.fn(),
  mentionFind: vi.fn(),
  messageClose: vi.fn(),
  snapshots: vi.fn(),
  emailThread: vi.fn(),
  sendReply: vi.fn(),
}));
vi.mock("./cuso-email-reply.service", () => ({
  cusoEmailThreadForTurn: mocks.emailThread,
  sendCusoEmailReply: mocks.sendReply,
}));
vi.mock("@/services/chat-result-preview.service", () => ({
  collectTurnResultSnapshots: mocks.snapshots,
}));
vi.mock("@/helpers/chat-human-mentions", () => ({
  persistChatHumanMentions: mocks.persistHumanMentions,
  emitChatMessageNotifications: mocks.emitMessageNotifications,
}));
vi.mock("@/helpers/calendar-invalidation", () => ({
  deliverCalendarInvalidationsNow: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    $queryRaw: vi.fn(async () => [{ updatedAt: new Date() }]),
    chatRoomUserMention: { findMany: mocks.humanMentions },
    sokoBotDelivery: {
      updateMany: mocks.claim,
      findUniqueOrThrow: mocks.find,
      findUnique: mocks.findUnique,
      findMany: mocks.findMany,
      findFirst: mocks.findOwned,
      update: mocks.update,
      upsert: mocks.upsertDelivery,
    },
    sokoBotEffectOutbox: { findMany: mocks.effects },
    sokoBotTurn: { findUniqueOrThrow: mocks.turn, findUnique: mocks.turn },
    sokoBot: { findFirst: mocks.bot },
    workspace: { findFirst: mocks.workspace },
    taskEvent: { findFirst: mocks.taskEvent },
    projectSeoAnalysis: { findFirst: mocks.seoAnalysis },
    projectSeoObservation: { findFirst: mocks.seoObservation },
    chatRoom: { findFirst: mocks.room, update: mocks.roomUpdate },
    chatRoomMessage: {
      upsert: mocks.message,
      findFirst: mocks.messageFind,
      findUniqueOrThrow: mocks.storedContent,
      updateMany: mocks.messageClose,
    },
    chatRoomMention: {
      updateMany: mocks.mentionUpdate,
      findUnique: mocks.mentionFind,
    },
    sokoBotNudge: { updateMany: mocks.nudge },
  },
}));
vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: mocks.transaction,
}));
vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtimeById: mocks.publish,
}));
vi.mock("@/helpers/chat-room-message-created-effects", () => ({
  invalidateChatRoomMessageReaders: mocks.invalidate,
}));
vi.mock("./soko-bot-effect-outbox.service", () => ({
  deliverSokoBotEffect: mocks.deliverEffect,
}));
vi.mock("./soko-bot-chat.service", () => ({
  persistSokoBotChatTurn: mocks.persistChat,
  failUndeliveredSokoBotChatReply: mocks.failUndelivered,
}));

import prisma from "@/lib/db/prisma";
import { guestContextPacket } from "@/lib/soko-bot/context-packet";
import { expectCoreLog } from "@/test/core-log";
import {
  deliverSokoBotDelivery,
  deliverSokoBotTurnOutbox,
  enqueueSokoBotDelivery,
  syncSokoBotDeliveries,
} from "./soko-bot-delivery.service";

function turn(
  overrides: { askedByUserId?: string; [key: string]: unknown } = {},
) {
  return {
    id: "turn",
    sokoBot: { userId: "owner" },
    contextSnapshot: {
      packet: overrides.askedByUserId
        ? guestContextPacket({})
        : { trigger: { askedBy: { kind: "OWNER" } } },
    },
    clientTurnId: "client-turn",
    source: "SCHEDULE",
    status: "COMPLETED",
    sokoBotId: "bot",
    requestedByUserId: "owner",
    workspaceId: "workspace",
    destinationRoomId: "room",
    destinationAudience: {
      userIds: ["owner"],
      coworkerIds: [],
      botIds: ["bot"],
    },
    finalAnswer: "Saved result",
    chatResponseMessageId: null,
    chatMentionId: null,
    chainDepth: 0,
    ...overrides,
  };
}
function botRow(overrides = {}) {
  return {
    id: "bot",
    userId: "owner",
    archivedAt: null,
    workspace: { organizationId: "org" },
    ...overrides,
  };
}
function delivery(overrides = {}) {
  return {
    id: "delivery",
    turnId: "turn",
    roomId: "room",
    status: "PENDING",
    messageId: null,
    purpose: "FINAL",
    destinationId: "room",
    attempts: 1,
    createdAt: new Date(),
    turn: turn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.humanMentions.mockResolvedValue([]);
  mocks.snapshots.mockResolvedValue([]);
  mocks.storedContent.mockResolvedValue({ content: "Saved result" });
  mocks.transaction.mockImplementation(async (callback) => callback(prisma));
  mocks.claim.mockResolvedValue({ count: 1 });
  mocks.find.mockResolvedValue(delivery());
  mocks.findOwned.mockImplementation(async ({ where }) =>
    where.status === "PUBLISHED" ? null : delivery(),
  );
  mocks.turn.mockResolvedValue(turn());
  mocks.bot.mockResolvedValue(botRow());
  mocks.workspace.mockResolvedValue({ id: "workspace" });
  mocks.room.mockResolvedValue({
    id: "room",
    userMembers: [{ userId: "owner" }],
    coworkerMembers: [],
    sokoBotMembers: [{ sokoBotId: "bot" }],
  });
  mocks.message.mockResolvedValue({ id: "message" });
  mocks.update.mockResolvedValue(
    delivery({ status: "PERSISTED", messageId: "message" }),
  );
  mocks.messageFind.mockResolvedValue({ id: "placeholder" });
});

describe("durable delivery", () => {
  it("notifies the room for a final bot reply without mentions", async () => {
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.emitMessageNotifications).toHaveBeenCalledWith({
      messageId: "message",
      mentionedUserIds: [],
      throwOnError: true,
    });
  });

  it.each([true, false])(
    "adds a verified SEO result to a follower message only for a readable audit (%s)",
    async (isSeo) => {
      const summaryTurn = turn({
        source: "EVENT",
        clientTurnId: "task-interest:status:e1",
      });
      mocks.find.mockResolvedValue(delivery({ turn: summaryTurn }));
      mocks.taskEvent.mockResolvedValue({ taskId: "task/1" });
      mocks.seoAnalysis.mockResolvedValue(
        isSeo ? { id: "private-audit-id", status: "completed" } : null,
      );
      mocks.seoObservation.mockResolvedValue(isSeo ? { id: "report" } : null);
      await deliverSokoBotDelivery("delivery");
      const content = mocks.message.mock.calls[0]?.[0]?.create?.content;
      expect(content).toBe(
        isSeo
          ? "Saved result\n\n[Open SEO results](/tasks/task%2F1/result)"
          : "Saved result",
      );
      expect(mocks.taskEvent.mock.calls[0]?.[0]?.where?.task).toMatchObject({
        workspaceId: "workspace",
        archivedAt: null,
        OR: [
          { visibility: "PUBLIC" },
          { visibility: "PRIVATE", ownerId: "owner" },
        ],
      });
    },
  );

  it("pushes a followed Task's completion summary like a Direct the owner never turned off", async () => {
    const summaryTurn = turn({
      source: "EVENT",
      clientTurnId: "task-interest:status:e1",
    });
    mocks.find.mockResolvedValue(delivery({ turn: summaryTurn }));
    mocks.update.mockResolvedValue(
      delivery({
        status: "PERSISTED",
        messageId: "message",
        turn: summaryTurn,
      }),
    );
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.emitMessageNotifications).toHaveBeenCalledWith({
      messageId: "message",
      mentionedUserIds: [],
      osBannerDefaultOn: true,
      throwOnError: true,
    });
  });

  it("kicks committed turn delivery and effects without waiting for cron", async () => {
    mocks.findMany.mockResolvedValue([
      { id: "delivery" },
      { id: "delivery-2" },
    ]);
    mocks.effects.mockResolvedValue([{ id: "effect" }]);
    await deliverSokoBotTurnOutbox("turn");
    expect(mocks.publish).toHaveBeenCalledWith("message", "create", {
      throwOnError: true,
    });
    expect(mocks.claim).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "delivery-2" }),
      }),
    );
    expect(mocks.deliverEffect).toHaveBeenCalledWith("effect");
    expect(mocks.effects).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          receipt: { turnId: "turn" },
          status: { in: ["PENDING", "PERSISTED"] },
        },
      }),
    );
  });

  it("drains multiple batches while the sync budget remains", async () => {
    mocks.findMany
      .mockResolvedValueOnce(
        Array.from({ length: 20 }, (_, index) => ({ id: `delivery-${index}` })),
      )
      .mockResolvedValueOnce([{ id: "delivery-20" }]);
    expect(
      await syncSokoBotDeliveries({
        shouldContinue: () => true,
        abortSignal: new AbortController().signal,
      }),
    ).toBe(21);
    expect(mocks.findMany).toHaveBeenCalledTimes(2);
  });

  it("enqueues in the caller's transaction with an immutable destination", async () => {
    await enqueueSokoBotDelivery(prisma, "turn");
    expect(mocks.bot).not.toHaveBeenCalled();
    expect(mocks.upsertDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          turnId_destinationKind_destinationId_purpose: {
            turnId: "turn",
            destinationKind: "CHAT_ROOM",
            destinationId: "room",
            purpose: "FINAL",
          },
        },
        create: expect.objectContaining({ roomId: "room", status: "PENDING" }),
        update: {},
      }),
    );
  });

  it.each([
    [{ destinationRoomId: null }, "NO_DESTINATION"],
    [{ finalAnswer: "" }, "SILENT"],
    [{ status: "CANCELLED" }, "CANCELLED"],
  ])(
    "records suppression instead of losing an obligation: %s",
    async (overrides, reason) => {
      mocks.turn.mockResolvedValue(turn(overrides));
      await enqueueSokoBotDelivery(prisma, "turn");
      expect(mocks.upsertDelivery).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ status: "SUPPRESSED", reason }),
        }),
      );
      expect(mocks.room).not.toHaveBeenCalled();
      expect(mocks.nudge).toHaveBeenCalledWith({
        where: { pendingTurnId: "turn" },
        data: { pendingTurnId: null, nextCheckAt: expect.any(Date) },
      });
      expect(mocks.nudge.mock.calls[0]?.[0].data).not.toHaveProperty(
        "lastDeliveredAt",
      );
    },
  );

  it("suppresses a completed scheduled turn with NO_NEW_INFO and releases pending nudges without touching chat turns", async () => {
    mocks.turn.mockResolvedValue(
      turn({
        source: "SCHEDULE",
        status: "COMPLETED",
        finalAnswer: "Keine neuen Marketingänderungen seit dem letzten Check.",
      }),
    );
    await enqueueSokoBotDelivery(prisma, "turn", {
      suppressReason: "NO_NEW_INFO",
    });
    expect(mocks.upsertDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "SUPPRESSED",
          reason: "NO_NEW_INFO",
        }),
      }),
    );
    expect(mocks.nudge).toHaveBeenCalledWith({
      where: { pendingTurnId: "turn" },
      data: { pendingTurnId: null, nextCheckAt: expect.any(Date) },
    });

    // Chat replies are never suppressed by NO_NEW_INFO.
    mocks.upsertDelivery.mockClear();
    mocks.turn.mockResolvedValue(
      turn({
        source: "CHAT",
        chatResponseMessageId: "msg-1",
        status: "COMPLETED",
        finalAnswer: "Still waiting on their reply.",
      }),
    );
    await enqueueSokoBotDelivery(prisma, "turn", {
      suppressReason: "NO_NEW_INFO",
    });
    expect(mocks.upsertDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ status: "PENDING", reason: null }),
      }),
    );
  });

  it("delivers a background run that failed, so the owner hears it stopped", async () => {
    mocks.turn.mockResolvedValue(
      turn({
        source: "CHAT",
        status: "FAILED",
        finalAnswer: null,
        parentTurnId: "parent",
        backgroundTitle: "Gmail CRM",
      }),
    );
    await enqueueSokoBotDelivery(prisma, "turn");
    expect(mocks.upsertDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ status: "PENDING", reason: null }),
      }),
    );
  });

  it("delivers safe copy when a background run fails with a provider error", async () => {
    mocks.find.mockResolvedValue(
      delivery({
        turn: turn({
          status: "FAILED",
          finalAnswer: null,
          parentTurnId: "parent",
          backgroundTitle: "Gmail CRM",
          errorKind: "GatewayInternalServerError",
          errorDetail: "Raw provider diagnostic",
        }),
      }),
    );

    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.message).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          content:
            'Background run "Gmail CRM" failed before it could report. Something went wrong on our side. Try again. If it keeps happening, contact support.',
          metadata: expect.objectContaining({
            soko_bot: expect.objectContaining({
              background_failure_kind: "unknown",
            }),
          }),
        }),
      }),
    );
  });

  it("keeps a stopped background run quiet: whoever stopped it already said so", async () => {
    mocks.turn.mockResolvedValue(
      turn({
        source: "CHAT",
        status: "CANCELLED",
        finalAnswer: null,
        parentTurnId: "parent",
        backgroundTitle: "Agent frameworks",
      }),
    );
    await enqueueSokoBotDelivery(prisma, "turn");
    expect(mocks.upsertDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "SUPPRESSED",
          reason: "CANCELLED",
        }),
      }),
    );
  });

  it("keeps a Cuso's month production run out of the chat: the progress card tells it", async () => {
    mocks.turn.mockResolvedValue(
      turn({
        source: "EVENT",
        status: "COMPLETED",
        finalAnswer:
          "Updated social post (28×).\n\nThe production run timed out twice.",
        parentTurnId: "parent",
        backgroundTitle: "Make nmkr.io's month",
        clientTurnId: "cmo:production:bot:1795249520088:1:0",
      }),
    );
    await enqueueSokoBotDelivery(prisma, "turn");
    expect(mocks.upsertDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "SUPPRESSED",
          reason: "CMO_PRODUCTION",
        }),
      }),
    );
  });

  it("suppresses a silent completed background EVENT turn so Nothing to add never posts to chat", async () => {
    mocks.turn.mockResolvedValue(
      turn({
        source: "EVENT",
        status: "COMPLETED",
        finalAnswer: "Nothing to add.",
        parentTurnId: "parent-chat-1",
        backgroundTitle: "Background follow-up",
        clientTurnId: "watch:turn-1",
      }),
    );
    await enqueueSokoBotDelivery(prisma, "turn");
    expect(mocks.upsertDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "SUPPRESSED",
          reason: "SILENT",
        }),
      }),
    );
  });

  it("keeps every round of a Cuso's strategy out of the chat: Core says once when it is ready", async () => {
    for (const clientTurnId of [
      "cmo:strategy:bot:1795249520088",
      "cmo:strategy:bot:finish:1795249520088:1",
      "cmo:strategy:bot:patch:1795249520088",
    ]) {
      mocks.upsertDelivery.mockClear();
      mocks.turn.mockResolvedValue(
        turn({
          source: "EVENT",
          finalAnswer:
            "The strategy starts with the December 1 Game Off deadline.",
          clientTurnId,
        }),
      );
      await enqueueSokoBotDelivery(prisma, "turn");
      expect(mocks.upsertDelivery).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            status: "SUPPRESSED",
            reason: "CMO_STRATEGY",
          }),
        }),
      );
    }
  });

  it("suppresses a Cuso's onboarding research turn once the Brand Brain is saved, and always in the background", async () => {
    const completeBrandBrain = {
      summary: "Acme sells rockets.",
      voice: { tone: "Direct.", do: [], dont: [], examples: [] },
      audience: ["Founders"],
      products: ["Rockets"],
      competitors: [],
      channels: [],
    };
    mocks.bot.mockResolvedValue(
      botRow({ project: { brandBrain: { body: completeBrandBrain } } }),
    );
    for (const overrides of [
      { clientTurnId: "cmo:onboarding:bot" },
      { clientTurnId: "cmo:onboarding:bot:1795249520088" },
      {
        clientTurnId: "cmo:onboarding:bot:1795249520088",
        parentTurnId: "parent",
      },
    ]) {
      mocks.upsertDelivery.mockClear();
      mocks.turn.mockResolvedValue(
        turn({
          source: "EVENT",
          finalAnswer:
            "NFT minting tools and launch support for creators, developers, and companies.",
          ...overrides,
        }),
      );
      await enqueueSokoBotDelivery(prisma, "turn");
      expect(mocks.upsertDelivery).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            status: "SUPPRESSED",
            reason: "CMO_ONBOARDING",
          }),
        }),
      );
    }

    // Background onboarding turns stay suppressed without querying Brand Brain.
    mocks.bot.mockClear();
    mocks.upsertDelivery.mockClear();
    mocks.bot.mockResolvedValue(botRow({ project: { brandBrain: null } }));
    mocks.turn.mockResolvedValue(
      turn({
        source: "EVENT",
        clientTurnId: "cmo:onboarding:bot:bg",
        parentTurnId: "parent",
      }),
    );
    await enqueueSokoBotDelivery(prisma, "turn");
    expect(mocks.bot).not.toHaveBeenCalled();
    expect(mocks.upsertDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "SUPPRESSED",
          reason: "CMO_ONBOARDING",
        }),
      }),
    );
  });

  it("delivers a foreground onboarding turn that stopped without a Brand Brain to ask a clarifying question", async () => {
    for (const brandBrain of [
      null,
      { body: { profile: { company: { answer: "Partial section only." } } } },
    ]) {
      mocks.upsertDelivery.mockClear();
      mocks.bot.mockResolvedValue(botRow({ project: { brandBrain } }));
      mocks.turn.mockResolvedValue(
        turn({
          source: "EVENT",
          status: "COMPLETED",
          clientTurnId: "cmo:onboarding:bot:1795249520088",
          finalAnswer:
            "Your site needs a login. What does your product do and who buys it?",
        }),
      );
      await enqueueSokoBotDelivery(prisma, "turn");
      expect(mocks.upsertDelivery).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            status: "PENDING",
            reason: null,
          }),
        }),
      );
    }

    // Failed or silent foreground onboarding turns without a Brand Brain still stay suppressed.
    for (const [overrides, expectedReason] of [
      [{ status: "FAILED", finalAnswer: null }, "FAILED"],
      [{ status: "COMPLETED", finalAnswer: "" }, "SILENT"],
    ] as const) {
      mocks.upsertDelivery.mockClear();
      mocks.bot.mockResolvedValue(botRow({ project: { brandBrain: null } }));
      mocks.turn.mockResolvedValue(
        turn({
          source: "EVENT",
          clientTurnId: "cmo:onboarding:bot:1795249520088",
          ...overrides,
        }),
      );
      await enqueueSokoBotDelivery(prisma, "turn");
      expect(mocks.upsertDelivery).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            status: "SUPPRESSED",
            reason: expectedReason,
          }),
        }),
      );
    }
  });

  it("creates one stable keyed message and records PERSISTED before transport", async () => {
    mocks.publish.mockImplementation(async () => {
      expect(mocks.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: "PERSISTED", messageId: "message" },
        }),
      );
    });
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.message).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          roomId_clientMessageId: {
            roomId: "room",
            clientMessageId: "soko-bot:turn:final",
          },
        },
        update: {},
      }),
    );
    expect(mocks.publish).toHaveBeenCalledWith("message", "create", {
      throwOnError: true,
    });
  });

  it("posts a background run's report as a new message in the chat it came from", async () => {
    mocks.find.mockResolvedValue(
      delivery({
        turn: turn({
          source: "CHAT",
          parentTurnId: "parent",
          backgroundTitle: "Gmail CRM",
          finalAnswer: "412 contacts in the CRM table.",
        }),
      }),
    );
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.persistChat).not.toHaveBeenCalled();
    expect(mocks.message).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          content: "412 contacts in the CRM table.",
          metadata: {
            soko_bot: {
              turn_id: "turn",
              source: "CHAT",
              background_run_title: "Gmail CRM",
            },
          },
        }),
      }),
    );
    expect(mocks.publish).toHaveBeenCalledWith("message", "create", {
      throwOnError: true,
    });
  });

  it("attaches the cards of what a background run made to its report", async () => {
    const card = { id: "preview", reference: { kind: "file", id: "file" } };
    mocks.snapshots.mockResolvedValue([card]);
    mocks.find.mockResolvedValue(
      delivery({
        turn: turn({
          source: "CHAT",
          parentTurnId: "parent",
          backgroundTitle: "Site",
        }),
      }),
    );
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.message).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          metadata: expect.objectContaining({
            result_preview_snapshots: [card],
          }),
        }),
      }),
    );
  });

  it("tags an unprompted message with the schedule that started it", async () => {
    mocks.find.mockResolvedValue(
      delivery({
        turn: turn({
          source: "SCHEDULE",
          scheduleRun: {
            schedule: { name: "Daily stand-up", systemKey: "standup" },
          },
        }),
      }),
    );
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.message).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          metadata: {
            soko_bot: {
              turn_id: "turn",
              source: "SCHEDULE",
              schedule_name: "Daily stand-up",
              schedule_key: "standup",
            },
          },
        }),
      }),
    );
  });

  it("retries publication after a crash without touching persisted content", async () => {
    mocks.find.mockResolvedValue(
      delivery({ status: "PERSISTED", messageId: "message" }),
    );
    await deliverSokoBotDelivery("delivery");
    expect(mocks.message).not.toHaveBeenCalled();
    expect(mocks.persistChat).not.toHaveBeenCalled();
    expect(mocks.publish).toHaveBeenCalledWith("message", "create", {
      throwOnError: true,
    });
  });

  it("a competing or stale worker cannot persist or publish", async () => {
    mocks.claim
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    expect(await deliverSokoBotDelivery("delivery")).toBe(false);
    expect(mocks.message).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("does not publish if its lease expires after message persistence", async () => {
    mocks.claim
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    expect(await deliverSokoBotDelivery("delivery")).toBe(false);
    expect(mocks.message).toHaveBeenCalledOnce();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("revocation suppresses a delivery without selecting a replacement room", async () => {
    mocks.room.mockResolvedValue(null);
    await deliverSokoBotDelivery("delivery");
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "SUPPRESSED",
          reason: "DESTINATION_REVOKED",
        }),
      }),
    );
    expect(mocks.room).toHaveBeenCalledOnce();
    expect(mocks.message).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("suppresses newly shared rooms even when bot and owner remain members", async () => {
    mocks.room.mockResolvedValue({
      id: "room",
      userMembers: [{ userId: "owner" }, { userId: "new-reader" }],
      coworkerMembers: [],
      sokoBotMembers: [{ sokoBotId: "bot" }],
    });
    await deliverSokoBotDelivery("delivery");
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SUPPRESSED" }),
      }),
    );
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("closes a chat reply's Thinking placeholder when the room changed mid-turn", async () => {
    mocks.find.mockResolvedValue(
      delivery({
        turn: turn({
          source: "CHAT",
          chatResponseMessageId: "placeholder",
          chatMentionId: "mention",
        }),
      }),
    );
    mocks.room.mockResolvedValue({
      id: "room",
      userMembers: [{ userId: "owner" }, { userId: "new-reader" }],
      coworkerMembers: [],
      sokoBotMembers: [{ sokoBotId: "bot" }],
    });
    mocks.messageClose.mockResolvedValue({ count: 1 });
    mocks.mentionFind.mockResolvedValue({ messageId: "asked" });
    await deliverSokoBotDelivery("delivery");
    expect(mocks.persistChat).not.toHaveBeenCalled();
    expect(mocks.mentionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "mention",
          responseMessageId: "placeholder",
          status: { in: ["pending", "sent", "responded"] },
        },
        data: expect.objectContaining({ status: "failed" }),
      }),
    );
    expect(mocks.messageClose).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "placeholder", deletedAt: null }),
      }),
    );
    expect(mocks.publish).toHaveBeenCalledWith("placeholder", "delete");
    expect(mocks.publish).toHaveBeenCalledWith("asked", "mention_status");
  });

  it("delivers a reply to a teammate in their own direct chat with the bot", async () => {
    mocks.find.mockResolvedValue(
      delivery({
        turn: turn({
          source: "CHAT",
          askedByUserId: "teammate",
          chatResponseMessageId: "placeholder",
          chatMentionId: "mention",
          destinationAudience: {
            userIds: ["teammate"],
            coworkerIds: [],
            botIds: ["bot"],
          },
        }),
      }),
    );
    mocks.room.mockResolvedValue({
      id: "room",
      userMembers: [{ userId: "teammate" }],
      coworkerMembers: [],
      sokoBotMembers: [{ sokoBotId: "bot" }],
    });
    await deliverSokoBotDelivery("delivery");
    expect(mocks.room).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userMembers: { some: { userId: "teammate" } },
        }),
      }),
    );
    expect(mocks.persistChat).toHaveBeenCalledWith("turn", expect.anything());
    expect(mocks.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SUPPRESSED" }),
      }),
    );
  });

  it("asks for the turn's bot as the turn's member, in the turn's workspace", async () => {
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.bot).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "bot",
          workspaceId: "workspace",
          deletedAt: null,
          workspace: {
            id: "workspace",
            OR: [
              { userId: "owner" },
              { organization: { members: { some: { userId: "owner" } } } },
            ],
          },
        },
      }),
    );
  });

  it("delivers a shared bot's own turn to its shared room, naming the member", async () => {
    mocks.bot.mockResolvedValue(botRow({ userId: null, sharedRoomId: "room" }));
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.publish).toHaveBeenCalled();
    const roomWhere = mocks.room.mock.calls[0]?.[0]?.where;
    expect(roomWhere).not.toHaveProperty("kind");
    expect(mocks.message).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ content: "@owner Saved result" }),
      }),
    );
  });

  it("never pings the owner from a Cuso's room: his reports stay quiet", async () => {
    mocks.bot.mockResolvedValue(botRow({ userId: null, sharedRoomId: "room" }));
    mocks.find.mockResolvedValue(
      delivery({
        turn: turn({ source: "EVENT", versionId: CMO_SOKO_BOT_VERSION_IDS[0] }),
      }),
    );
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.message).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ content: "Saved result" }),
      }),
    );
  });

  it("keeps a personal bot's own turn in its direct room, unmentioned", async () => {
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.room.mock.calls[0]?.[0]?.where).toMatchObject({
      kind: "direct",
    });
    expect(mocks.message).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ content: "Saved result" }),
      }),
    );
  });

  it("delivers to a shared room whose members changed, mentioning only a present member", async () => {
    mocks.bot.mockResolvedValue(botRow({ userId: null, sharedRoomId: "room" }));
    mocks.room.mockResolvedValue({
      id: "room",
      userMembers: [{ userId: "owner" }, { userId: "new-member" }],
      coworkerMembers: [],
      sokoBotMembers: [{ sokoBotId: "bot" }],
    });
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.message).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ content: "@owner Saved result" }),
      }),
    );
  });

  it("still delivers a shared bot's own turn after its member left the room, unmentioned", async () => {
    mocks.bot.mockResolvedValue(botRow({ userId: null, sharedRoomId: "room" }));
    mocks.room.mockResolvedValue({
      id: "room",
      userMembers: [{ userId: "someone-else" }],
      coworkerMembers: [],
      sokoBotMembers: [{ sokoBotId: "bot" }],
    });
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.room.mock.calls[0]?.[0]?.where).not.toHaveProperty(
      "userMembers",
    );
    expect(mocks.message).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ content: "Saved result" }),
      }),
    );
  });

  it("never expands @all in a shared bot's output", async () => {
    mocks.bot.mockResolvedValue(botRow({ userId: null, sharedRoomId: "room" }));
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.persistHumanMentions).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({ expandAll: false }),
    );
  });

  it("keeps output out of an archived shared Soko Bot's room", async () => {
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.room.mock.calls[0]?.[0]?.where).toMatchObject({
      archivedAt: null,
      OR: [
        { sharedSokoBot: { is: null } },
        { sharedSokoBot: { is: { archivedAt: null, deletedAt: null } } },
      ],
    });
  });

  it("keeps @all and the recipient check for a personal bot's output", async () => {
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.room.mock.calls[0]?.[0]?.where).toMatchObject({
      userMembers: { some: { userId: "owner" } },
    });
    expect(mocks.persistHumanMentions).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({ expandAll: true }),
    );
  });

  it.each([
    ["has no shared room", null],
    ["targets a room that is not its shared room", "other-room"],
  ])("suppresses a shared bot's own turn that %s", async (_label, room) => {
    mocks.bot.mockResolvedValue(botRow({ userId: null, sharedRoomId: room }));
    expect(await deliverSokoBotDelivery("delivery")).toBe(false);
    expect(mocks.room).not.toHaveBeenCalled();
    expect(mocks.message).not.toHaveBeenCalled();
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ reason: "DESTINATION_REVOKED" }),
      }),
    );
  });

  it("does not mention anyone in a shared bot's chat reply", async () => {
    mocks.bot.mockResolvedValue(botRow({ userId: null, sharedRoomId: "own" }));
    const chatTurn = turn({
      source: "CHAT",
      chatResponseMessageId: "placeholder",
      chatMentionId: "mention",
    });
    mocks.find.mockResolvedValue(delivery({ turn: chatTurn }));
    expect(await deliverSokoBotDelivery("delivery")).toBe(true);
    expect(mocks.persistChat).toHaveBeenCalled();
    expect(mocks.message).not.toHaveBeenCalled();
  });

  it.each([
    ["another user's personal bot", botRow({ userId: "someone-else" })],
    ["an archived bot", botRow({ archivedAt: new Date() })],
    [
      "a shared bot outside an Organization workspace",
      botRow({ userId: null, workspace: { organizationId: null } }),
    ],
    ["a bot the member no longer reaches", null],
  ])("suppresses delivery for %s", async (_label, bot) => {
    mocks.bot.mockResolvedValue(bot);
    expect(await deliverSokoBotDelivery("delivery")).toBe(false);
    expect(mocks.message).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("revoked workspace membership suppresses even with the chat roster intact", async () => {
    mocks.workspace.mockResolvedValue(null);
    await deliverSokoBotDelivery("delivery");
    expect(mocks.persistHumanMentions).not.toHaveBeenCalled();
    expect(mocks.emitMessageNotifications).not.toHaveBeenCalled();
    expect(mocks.message).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SUPPRESSED" }),
      }),
    );
  });

  it("transport failure retains PERSISTED and schedules bounded retry", async () => {
    mocks.publish.mockRejectedValue(new Error("offline"));
    mocks.findOwned.mockResolvedValue(
      delivery({ status: "PERSISTED", messageId: "message" }),
    );
    await deliverSokoBotDelivery("delivery");
    const retry = mocks.claim.mock.calls.at(-1)?.[0];
    expect(retry.data.lastErrorCategory).toBe("TRANSPORT_FAILED");
    expect(retry.data).not.toHaveProperty("status");
    expect(retry.data.nextAttemptAt.getTime()).toBeGreaterThan(
      Date.now() + 59_000,
    );
    expect(retry.where.leaseToken).toEqual(expect.any(String));
  });

  it("dead-letters after 24 hours without rerunning inference", async () => {
    mocks.publish.mockRejectedValue(new Error("offline"));
    mocks.findOwned.mockResolvedValue(
      delivery({ createdAt: new Date(Date.now() - 25 * 60 * 60_000) }),
    );
    await deliverSokoBotDelivery("delivery");
    expect(mocks.claim.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: "DEAD_LETTER",
      reason: "RETRY_EXHAUSTED",
    });
    expect(mocks.failUndelivered).not.toHaveBeenCalled();
  });

  it("turns a chat reply into the failed card when its delivery gives up", async () => {
    const chatTurn = turn({
      source: "CHAT",
      parentTurnId: null,
      status: "FAILED",
      chatResponseMessageId: "placeholder",
      chatMentionId: "mention",
    });
    mocks.persistChat.mockRejectedValue(new Error("write failed"));
    mocks.messageFind.mockResolvedValue({ id: "placeholder" });
    mocks.find.mockResolvedValue(delivery({ turn: chatTurn }));
    mocks.findOwned.mockResolvedValue(
      delivery({
        turn: chatTurn,
        createdAt: new Date(Date.now() - 25 * 60 * 60_000),
      }),
    );
    mocks.failUndelivered.mockResolvedValue("placeholder");
    mocks.publish.mockResolvedValue(undefined);
    mocks.invalidate.mockResolvedValue(undefined);
    mocks.mentionFind.mockResolvedValue({ messageId: "source" });

    expect(await deliverSokoBotDelivery("delivery")).toBe(false);

    expect(mocks.claim.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: "DEAD_LETTER",
    });
    expect(mocks.failUndelivered).toHaveBeenCalledWith("turn", prisma);
    expect(mocks.publish).toHaveBeenCalledWith("placeholder", "update", {
      throwOnError: true,
    });
    expect(mocks.mentionFind).toHaveBeenCalledWith({
      where: { id: "mention" },
      select: { messageId: true },
    });
    expect(mocks.publish).toHaveBeenCalledWith("source", "mention_status", {
      throwOnError: true,
    });
    expect(mocks.invalidate).toHaveBeenCalledWith({
      roomId: "room",
      throwOnError: true,
    });
  });

  it("still gives up when announcing the failed card throws", async () => {
    const chatTurn = turn({
      source: "CHAT",
      parentTurnId: null,
      status: "FAILED",
      chatResponseMessageId: "placeholder",
      chatMentionId: "mention",
    });
    mocks.persistChat.mockRejectedValue(new Error("write failed"));
    mocks.messageFind.mockResolvedValue({ id: "placeholder" });
    mocks.find.mockResolvedValue(delivery({ turn: chatTurn }));
    mocks.findOwned.mockResolvedValue(
      delivery({
        turn: chatTurn,
        createdAt: new Date(Date.now() - 25 * 60 * 60_000),
      }),
    );
    mocks.failUndelivered.mockResolvedValue("placeholder");
    mocks.publish.mockRejectedValue(new Error("offline"));
    expectCoreLog("warn", "Could not announce a failed Soko Bot reply");

    expect(await deliverSokoBotDelivery("delivery")).toBe(false);
    expect(mocks.invalidate).not.toHaveBeenCalled();
  });

  it("leaves a chat reply alone while its delivery still retries", async () => {
    const chatTurn = turn({
      source: "CHAT",
      parentTurnId: null,
      status: "FAILED",
      chatResponseMessageId: "placeholder",
      chatMentionId: "mention",
    });
    mocks.persistChat.mockRejectedValue(new Error("write failed"));
    mocks.messageFind.mockResolvedValue({ id: "placeholder" });
    mocks.find.mockResolvedValue(delivery({ turn: chatTurn }));
    mocks.findOwned.mockResolvedValue(delivery({ turn: chatTurn }));

    await deliverSokoBotDelivery("delivery");

    expect(mocks.failUndelivered).not.toHaveBeenCalled();
  });
});

describe("Cuso's email reply (ADR 0093)", () => {
  const THREAD = "019b0a6e-1d2c-7f00-8000-000000000001";
  const emailTurn = () =>
    turn({
      source: "CHAT",
      chatResponseMessageId: "placeholder",
      chatMentionId: "mention",
    });

  it("queues the email reply when an emailed chat turn's answer is published", async () => {
    const chatTurn = emailTurn();
    mocks.find.mockResolvedValue(delivery({ turn: chatTurn }));
    mocks.update.mockResolvedValue(
      delivery({ status: "PERSISTED", messageId: "message", turn: chatTurn }),
    );
    mocks.emailThread.mockResolvedValue(THREAD);
    mocks.upsertDelivery.mockResolvedValue({ id: "email-delivery" });
    mocks.claim.mockResolvedValueOnce({ count: 1 }).mockResolvedValue({
      count: 1,
    });
    mocks.findUnique.mockImplementation(async ({ where }) =>
      where.id === "email-delivery" ? { destinationKind: "EMAIL" } : null,
    );

    expect(await deliverSokoBotDelivery("delivery")).toBe(true);

    expect(mocks.emailThread).toHaveBeenCalledWith(prisma, chatTurn);
    expect(mocks.upsertDelivery).toHaveBeenCalledWith({
      where: {
        turnId_destinationKind_destinationId_purpose: {
          turnId: "turn",
          destinationKind: "EMAIL",
          destinationId: THREAD,
          purpose: "FINAL",
        },
      },
      create: {
        turnId: "turn",
        destinationKind: "EMAIL",
        destinationId: THREAD,
        roomId: "room",
        messageId: "message",
      },
      update: {},
      select: { id: true },
    });
    // Sent right away rather than on the next sync.
    expect(mocks.claim).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "email-delivery" }),
      }),
    );
  });

  it("queues no email for an answer that stayed silent", async () => {
    mocks.update.mockResolvedValue(
      delivery({
        status: "PERSISTED",
        messageId: "message",
        reason: "SILENT",
        turn: emailTurn(),
      }),
    );
    mocks.emailThread.mockResolvedValue(THREAD);

    await deliverSokoBotDelivery("delivery");

    expect(mocks.upsertDelivery).not.toHaveBeenCalled();
  });

  it("sends an email row through the reply sender and publishes it", async () => {
    mocks.findUnique.mockResolvedValue({ destinationKind: "EMAIL" });
    mocks.find.mockResolvedValue(
      delivery({
        id: "email-delivery",
        destinationKind: "EMAIL",
        destinationId: THREAD,
        messageId: "message",
        turn: emailTurn(),
      }),
    );
    mocks.sendReply.mockResolvedValue({ status: "sent" });

    expect(await deliverSokoBotDelivery("email-delivery")).toBe(true);

    expect(mocks.sendReply).toHaveBeenCalledWith({
      deliveryId: "email-delivery",
      threadId: THREAD,
      answerMessageId: "message",
      turn: expect.objectContaining({ chatMentionId: "mention" }),
    });
    expect(mocks.claim.mock.calls.at(-1)?.[0]).toMatchObject({
      where: {
        id: "email-delivery",
        leaseToken: expect.any(String),
        leaseUntil: { gt: expect.any(Date) },
      },
      data: { status: "PUBLISHED", leaseToken: null },
    });
    expect(mocks.message).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("ends an email row the sender declined, with its reason", async () => {
    mocks.findUnique.mockResolvedValue({ destinationKind: "EMAIL" });
    mocks.find.mockResolvedValue(
      delivery({
        destinationKind: "EMAIL",
        destinationId: THREAD,
        messageId: "message",
        turn: emailTurn(),
      }),
    );
    mocks.sendReply.mockResolvedValue({
      status: "suppressed",
      reason: "REPLY_CAP",
    });

    expect(await deliverSokoBotDelivery("delivery")).toBe(false);
    expect(mocks.claim.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: "SUPPRESSED",
      reason: "REPLY_CAP",
    });
  });

  it("retries an email Resend refused as a transport failure", async () => {
    mocks.findUnique.mockResolvedValue({ destinationKind: "EMAIL" });
    mocks.find.mockResolvedValue(
      delivery({
        destinationKind: "EMAIL",
        destinationId: THREAD,
        messageId: "message",
        turn: emailTurn(),
      }),
    );
    mocks.findOwned.mockResolvedValue(
      delivery({ destinationKind: "EMAIL", destinationId: THREAD }),
    );
    mocks.sendReply.mockRejectedValue(new Error("Resend is down"));

    expect(await deliverSokoBotDelivery("delivery")).toBe(false);
    expectCoreLog("warn", "Could not send Cuso's email reply");
    const retry = mocks.claim.mock.calls.at(-1)?.[0];
    expect(retry.data.lastErrorCategory).toBe("TRANSPORT_FAILED");
    expect(retry.data).not.toHaveProperty("status");
    expect(mocks.nudge).not.toHaveBeenCalled();
  });
});
