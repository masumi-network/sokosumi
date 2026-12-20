import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  persistHumanMentions: vi.fn(),
  emitMessages: vi.fn(),
  humanMentions: vi.fn(),
  update: vi.fn(),
  find: vi.fn(),
  workspace: vi.fn(),
  bot: vi.fn(),
  message: vi.fn(),
  event: vi.fn(),
  publish: vi.fn(),
  invalidate: vi.fn(),
  taskPublish: vi.fn(),
  taskNotify: vi.fn(),
  archiveRead: vi.fn(),
  calendar: vi.fn(),
  mentions: vi.fn(),
  dispatch: vi.fn(),
  messageUpdate: vi.fn(),
  mentionsUpdate: vi.fn(),
  roomUpdate: vi.fn(),
  transaction: vi.fn(),
}));
vi.mock("@/helpers/chat-human-mentions", () => ({
  persistChatHumanMentions: mocks.persistHumanMentions,
  emitChatMessageNotifications: mocks.emitMessages,
}));
vi.mock("@/helpers/calendar-invalidation", () => ({
  deliverCalendarInvalidationsNow: mocks.calendar,
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    chatRoomUserMention: { findMany: mocks.humanMentions },
    sokoBotEffectOutbox: {
      updateMany: mocks.update,
      findUniqueOrThrow: mocks.find,
    },
    workspace: { findFirst: mocks.workspace },
    sokoBot: { findFirst: mocks.bot },
    chatRoomMessage: {
      findFirst: mocks.message,
      update: mocks.messageUpdate,
      updateMany: mocks.messageUpdate,
    },
    chatRoom: { update: mocks.roomUpdate },
    taskEvent: { findFirst: mocks.event },
    chatRoomMention: {
      findMany: mocks.mentions,
      updateMany: mocks.mentionsUpdate,
    },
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
vi.mock("@/lib/ably/publish", () => ({
  publishTaskEventData: mocks.taskPublish,
}));
vi.mock("@/helpers/task-notifications", () => ({
  notifyTaskStatusEvent: mocks.taskNotify,
  markTaskArchivedRead: mocks.archiveRead,
}));
vi.mock("@/services/chat-room-coworker-dispatch.service", () => ({
  dispatchChatRoomMention: mocks.dispatch,
}));

import prisma from "@/lib/db/prisma";
import { expectCoreLog, expectCoreLogWhys } from "@/test/core-log";
import { deliverSokoBotEffect } from "./soko-bot-effect-outbox.service";

function effect(overrides = {}) {
  return {
    purpose: "CHAT_MESSAGE",
    status: "PENDING",
    attempts: 1,
    createdAt: new Date(),
    payload: {
      content: "Hello",
      messageId: "message",
      roomId: "room",
      userIds: ["owner"],
      coworkerIds: [],
      botIds: ["bot"],
    },
    receipt: {
      status: "COMPLETED",
      turn: {
        sokoBot: { userId: "owner" },
        contextSnapshot: {
          packet: { trigger: { askedBy: { kind: "OWNER" } } },
        },
        workspaceId: "workspace",
        requestedByUserId: "owner",
        sokoBotId: "bot",
      },
    },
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
function message(overrides = {}) {
  return {
    id: "message",
    content: "Hello",
    senderSokoBot: { name: "Bot", archivedAt: null },
    room: {
      id: "room",
      name: "Room",
      kind: "direct",
      organizationId: null,
      archivedAt: null,
      userMembers: [{ userId: "owner" }],
      coworkerMembers: [],
      sokoBotMembers: [{ sokoBotId: "bot" }],
    },
    ...overrides,
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.humanMentions.mockResolvedValue([]);
  mocks.transaction.mockImplementation(async (callback) => callback(prisma));
  mocks.update.mockResolvedValue({ count: 1 });
  mocks.find.mockResolvedValue(effect());
  mocks.workspace.mockResolvedValue({ id: "workspace" });
  mocks.bot.mockResolvedValue(botRow());
  mocks.message.mockResolvedValue(message());
  mocks.mentions.mockResolvedValue([]);
});
describe("committed effect outbox", () => {
  it.each(["PENDING", "PERSISTED"])(
    "withdraws a %s legacy guest message before publication",
    async (status) => {
      const record = effect();
      mocks.find.mockResolvedValue({
        ...record,
        status,
        receipt: {
          ...record.receipt,
          turn: {
            ...record.receipt.turn,
            askedByUserId: "guest",
            sokoBot: { userId: "owner" },
            contextSnapshot: {
              packet: { trigger: { askedBy: { kind: "TEAMMATE" } } },
            },
          },
        },
      });
      expect(await deliverSokoBotEffect("effect")).toBe(false);
      expect(mocks.messageUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { content: "", deletedAt: expect.any(Date) },
        }),
      );
      expect(mocks.publish).not.toHaveBeenCalled();
      expect(mocks.emitMessages).not.toHaveBeenCalled();
    },
  );
  it.each(["channel", "direct"])(
    "delivers opted-in messages from a %s tool effect with three humans",
    async (kind) => {
      const record = effect();
      const userIds = ["owner", "reader", "third"];
      mocks.find.mockResolvedValue({
        ...record,
        payload: { ...record.payload, userIds },
      });
      const current = message();
      current.room.kind = kind;
      current.room.userMembers = userIds.map((userId) => ({ userId }));
      mocks.message.mockResolvedValue(current);

      expect(await deliverSokoBotEffect("effect")).toBe(true);
      expect(mocks.emitMessages).toHaveBeenCalledWith({
        messageId: "message",
        mentionedUserIds: [],
        throwOnError: true,
      });
    },
  );
  it("publishes existing message with strict notifications only after claiming", async () => {
    expect(await deliverSokoBotEffect("effect")).toBe(true);
    expect(mocks.publish).toHaveBeenCalledWith("message", "create", {
      throwOnError: true,
    });
    expect(mocks.emitMessages).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: "message", throwOnError: true }),
    );
    expect(mocks.update.mock.calls.at(-1)?.[0].data.status).toBe("PUBLISHED");
  });
  it("retains mentioned owner for Direct channels not covered by the mention", async () => {
    const record = effect();
    mocks.find.mockResolvedValue({
      ...record,
      payload: { ...record.payload, userIds: ["owner", "reader"] },
    });
    const current = message();
    current.room.userMembers.push({ userId: "reader" });
    mocks.message.mockResolvedValue(current);
    mocks.humanMentions.mockResolvedValue([{ userId: "owner" }]);
    expect(await deliverSokoBotEffect("effect")).toBe(true);
    expect(mocks.emitMessages).toHaveBeenCalledWith({
      messageId: "message",
      mentionedUserIds: ["owner"],
      throwOnError: true,
    });
  });

  it("does not publish after losing its lease during authority checks", async () => {
    mocks.update
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    expect(await deliverSokoBotEffect("effect")).toBe(false);
    expect(mocks.publish).not.toHaveBeenCalled();
  });
  it.each(["workspace", "bot"] as const)(
    "suppresses revoked %s authority",
    async (key) => {
      mocks[key].mockResolvedValue(null);
      expect(await deliverSokoBotEffect("effect")).toBe(false);
      expect(mocks.publish).not.toHaveBeenCalled();
      expect(mocks.update.mock.calls.at(-1)?.[0].data).toMatchObject({
        status: "SUPPRESSED",
        reason: "AUTHORITY_REVOKED",
      });
    },
  );
  it("asks for the turn's bot as the turn's member at both checks", async () => {
    expect(await deliverSokoBotEffect("effect")).toBe(true);
    expect(mocks.bot).toHaveBeenCalledTimes(2);
    for (const [args] of mocks.bot.mock.calls) {
      expect(args.where).toEqual({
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
      });
    }
  });
  it("publishes a shared bot's effect for its member", async () => {
    mocks.bot.mockResolvedValue(botRow({ userId: null }));
    expect(await deliverSokoBotEffect("effect")).toBe(true);
    expect(mocks.publish).toHaveBeenCalled();
  });
  it.each([
    ["another user's personal bot", botRow({ userId: "someone-else" })],
    ["an archived bot", botRow({ archivedAt: new Date() })],
    [
      "a shared bot outside an Organization workspace",
      botRow({ userId: null, workspace: { organizationId: null } }),
    ],
  ])("suppresses the effect for %s", async (_label, bot) => {
    mocks.bot.mockResolvedValue(bot);
    expect(await deliverSokoBotEffect("effect")).toBe(false);
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.update.mock.calls.at(-1)?.[0].data).toMatchObject({
      reason: "AUTHORITY_REVOKED",
    });
  });
  it("revokes a shared bot's effect between the two checks", async () => {
    mocks.bot
      .mockResolvedValueOnce(botRow({ userId: null }))
      .mockResolvedValueOnce(null);
    expect(await deliverSokoBotEffect("effect")).toBe(false);
    expect(mocks.publish).not.toHaveBeenCalled();
  });
  it("suppresses changed audience rather than redirecting", async () => {
    const current = message();
    current.room.userMembers.push({ userId: "new-reader" });
    mocks.message.mockResolvedValue(current);
    expect(await deliverSokoBotEffect("effect")).toBe(false);
    expect(mocks.emitMessages).not.toHaveBeenCalled();
    expect(mocks.persistHumanMentions).not.toHaveBeenCalled();
    expect(mocks.update.mock.calls.at(-1)?.[0].data.reason).toBe(
      "AUDIENCE_CHANGED",
    );
  });
  it("publishes into a shared bot's own room after members changed, without @all", async () => {
    mocks.bot.mockResolvedValue(botRow({ userId: null, sharedRoomId: "room" }));
    const current = message();
    current.room.userMembers.push({ userId: "new-reader" });
    mocks.message.mockResolvedValue(current);
    expect(await deliverSokoBotEffect("effect")).toBe(true);
    expect(mocks.publish).toHaveBeenCalled();
    expect(mocks.persistHumanMentions).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({ expandAll: false }),
    );
  });
  it("keeps the audience check for a shared bot in another room", async () => {
    mocks.bot.mockResolvedValue(
      botRow({ userId: null, sharedRoomId: "other-room" }),
    );
    const current = message();
    current.room.userMembers.push({ userId: "new-reader" });
    mocks.message.mockResolvedValue(current);
    expect(await deliverSokoBotEffect("effect")).toBe(false);
    expect(mocks.update.mock.calls.at(-1)?.[0].data.reason).toBe(
      "AUDIENCE_CHANGED",
    );
  });
  it("finds the message only in a room that still takes assistant posts", async () => {
    expect(await deliverSokoBotEffect("effect")).toBe(true);
    expect(mocks.message.mock.calls[0]?.[0]?.where.room).toEqual({
      archivedAt: null,
      OR: [
        { sharedSokoBot: { is: null } },
        { sharedSokoBot: { is: { archivedAt: null, deletedAt: null } } },
      ],
    });
  });
  it("keeps @all for a personal bot's message", async () => {
    expect(await deliverSokoBotEffect("effect")).toBe(true);
    expect(mocks.persistHumanMentions).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({ expandAll: true }),
    );
  });
  it.each([
    ["publish", "realtime"],
    ["invalidate", "readers"],
    ["emitMessages", "notifications"],
  ] as const)(
    "retains obligation when %s fails, names the %s step and retries same message",
    async (key, step) => {
      expectCoreLogWhys(
        "error",
        "A committed Soko Bot effect was not published",
        [`The ${step} step threw`],
      );
      mocks[key].mockRejectedValueOnce(new Error("offline"));
      expect(await deliverSokoBotEffect("effect")).toBe(false);
      expect(mocks.update.mock.calls.at(-1)?.[0].data).toMatchObject({
        lastErrorCategory: `EFFECT_PUBLICATION_FAILED:${step}`,
        leaseToken: null,
      });
      expect(await deliverSokoBotEffect("effect")).toBe(true);
      expect(mocks.publish).toHaveBeenLastCalledWith("message", "create", {
        throwOnError: true,
      });
    },
  );
  it("dead letters exhausted publication without exposing error contents", async () => {
    expectCoreLog("error", "A committed Soko Bot effect was not published");
    mocks.find.mockResolvedValue(
      effect({ createdAt: new Date(Date.now() - 90_000_000) }),
    );
    mocks.publish.mockRejectedValue(new Error("private provider response"));
    await deliverSokoBotEffect("effect");
    expect(mocks.update.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: "DEAD_LETTER",
      reason: "RETRY_EXHAUSTED",
    });
    expect(JSON.stringify(mocks.update.mock.calls)).not.toContain(
      "private provider response",
    );
  });
  it("hands an archived task's reader cleanup and calendar effects to main helpers", async () => {
    const record = effect({
      purpose: "TASK_EVENT",
      payload: { taskId: "task", eventId: "event" },
    });
    mocks.find.mockResolvedValue({
      ...record,
      receipt: { ...record.receipt, capability: "archive_task" },
    });
    const task = {
      id: "task",
      ownerId: "owner",
      assigneeUserId: null,
      archivedAt: new Date(),
    };
    mocks.event.mockResolvedValue({
      id: "event",
      taskId: "task",
      status: null,
      task,
    });
    expect(await deliverSokoBotEffect("effect")).toBe(true);
    expect(mocks.calendar).toHaveBeenCalledWith("workspace");
    expect(mocks.archiveRead).toHaveBeenCalledWith(task);
    expect(mocks.taskNotify).not.toHaveBeenCalled();
  });

  it("retries task notification failures using the same committed event", async () => {
    expectCoreLog("error", "A committed Soko Bot effect was not published");
    mocks.find.mockResolvedValue(
      effect({
        purpose: "TASK_EVENT",
        payload: { taskId: "task", eventId: "event" },
      }),
    );
    mocks.event.mockResolvedValue({
      id: "event",
      taskId: "task",
      status: "COMPLETED",
      task: { ownerId: "owner" },
    });
    mocks.taskNotify.mockRejectedValueOnce(new Error("offline"));
    expect(await deliverSokoBotEffect("effect")).toBe(false);
    expect(await deliverSokoBotEffect("effect")).toBe(true);
    expect(mocks.taskNotify).toHaveBeenLastCalledWith(
      "task",
      "event",
      "COMPLETED",
      null,
      { throwOnError: true },
    );
  });

  /** The live update reaches the Task's Owner; a Task without one has nobody. */
  it.each([
    ["its Owner", "asker"],
    ["nobody when it has no Owner", null],
  ])("publishes a Soko Bot Task event to %s", async (_who, ownerId) => {
    mocks.taskPublish.mockClear();
    mocks.find.mockResolvedValue(
      effect({
        purpose: "TASK_EVENT",
        payload: { taskId: "task", eventId: "event" },
      }),
    );
    mocks.event.mockResolvedValue({
      id: "event",
      taskId: "task",
      status: null,
      task: { ownerId, creatorUserId: null },
    });

    expect(await deliverSokoBotEffect("effect")).toBe(true);

    expect(mocks.taskPublish.mock.calls.map(([input]) => input.userId)).toEqual(
      ownerId ? [ownerId] : [],
    );
  });
});
